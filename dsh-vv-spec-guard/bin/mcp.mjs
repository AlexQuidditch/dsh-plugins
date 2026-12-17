#!/usr/bin/env node
// stdio MCP bridge: serves the spec_guard_* host tools of dsh-vv-spec-guard to any MCP client
// (Claude Code, Cursor, …) from the same lib/ that dsh loads, so lint verdicts and approval
// digests are identical in both hosts. No dependencies beyond the plugin's own cordis.
//
//   claude mcp add spec-guard --scope user -- node <repo>/dsh-vv-spec-guard/bin/mcp.mjs
//
// Repository root: $SPEC_GUARD_CWD, else the client's working directory (process.cwd()).
// Plugin config: $SPEC_GUARD_CONFIG (JSON, the same keys as the dsh config block).
// Protocol: newline-delimited JSON-RPC 2.0 (MCP stdio transport); stdout carries only protocol
// messages, every log line goes to stderr.
import { readFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
const log = (...parts) => process.stderr.write(`[spec-guard-mcp] ${parts.join(' ')}\n`)
// Plugin and cordis logs must never reach stdout.
for (const level of ['log', 'info', 'warn', 'debug']) console[level] = (...parts) => process.stderr.write(`${parts.join(' ')}\n`)
// The plugin writes a boot marker under $DSH_HOME; keep it away from the dsh host's marker.
process.env.DSH_HOME = process.env.SPEC_GUARD_HOME ?? join(tmpdir(), 'spec-guard-mcp')

const here = fileURLToPath(new URL('..', import.meta.url))
const cordisLib = process.env.CORDIS_LIB ?? join(here, 'node_modules/@deepseek-ai/cordis')
const { Context, Service } = await import(`file://${cordisLib}/lib/index.js`)
const plugin = await import(new URL('../lib/index.js', import.meta.url).href)

// The dsh host fs service, two-phase contract (resolve → target, readText(target)), on local disk.
class BridgeFs extends Service {
  constructor(ctx) {
    super(ctx, 'fs')
  }
  async resolve(path, options = {}) {
    const absolute = isAbsolute(path) ? path : join(typeof options.cwd === 'string' ? options.cwd : root(), path)
    return { targetKey: absolute, displayPath: absolute }
  }
  async readText(target) {
    return readFile(String(target.targetKey), 'utf8')
  }
}

class BridgeTools extends Service {
  constructor(ctx) {
    super(ctx, 'tools')
    this.defs = new Map()
  }
  register(definition) {
    this.defs.set(definition.name, definition)
    return () => this.defs.delete(definition.name)
  }
}

const root = () => process.env.SPEC_GUARD_CWD ?? process.cwd()
let config = {}
if (process.env.SPEC_GUARD_CONFIG) {
  try {
    config = JSON.parse(process.env.SPEC_GUARD_CONFIG)
  } catch (error) {
    log('ignoring malformed SPEC_GUARD_CONFIG:', error.message)
  }
}
const ctx = new Context()
await ctx.plugin(BridgeFs)
await ctx.plugin(BridgeTools)
await ctx.plugin(plugin, config)
const tools = () => [...ctx.tools.defs.values()]
log(`${tools().length} tools, repo root ${root()}${root() === homedir() ? ' (home dir — set SPEC_GUARD_CWD or start the client in the repo)' : ''}`)

const PROTOCOL = '2025-06-18'
const pkg = JSON.parse(await readFile(join(here, 'package.json'), 'utf8'))

async function handle(request) {
  const { method, params } = request
  switch (method) {
    case 'initialize':
      return {
        protocolVersion: typeof params?.protocolVersion === 'string' ? params.protocolVersion : PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'spec-guard', version: pkg.version ?? '0.0.0' },
        instructions: 'vv spec-guard host tools (spec_guard_lint, spec_guard_approve, spec_guard_census, …). Paths are relative to the repository root the server runs in. Call spec_guard_approve only after the user approved the artifact in chat.',
      }
    case 'ping':
      return {}
    case 'tools/list':
      return {
        tools: tools().map((definition) => ({
          name: definition.name,
          description: definition.description ?? '',
          inputSchema: definition.parameters ?? { type: 'object', properties: {} },
        })),
      }
    case 'tools/call': {
      const definition = ctx.tools.defs.get(params?.name)
      if (definition === undefined) throw Object.assign(new Error(`unknown tool ${params?.name}`), { code: -32602 })
      const controller = new AbortController()
      const exec = { agent: { session: { header: { cwd: root() } } }, signal: controller.signal }
      try {
        const output = await definition.execute(params?.arguments ?? {}, exec)
        const text = typeof output === 'string' ? output : JSON.stringify(output, null, 2)
        return { content: [{ type: 'text', text }], isError: false }
      } catch (error) {
        return { content: [{ type: 'text', text: `${params.name} failed: ${error instanceof Error ? error.message : String(error)}` }], isError: true }
      }
    }
    default:
      throw Object.assign(new Error(`method not found: ${method}`), { code: -32601 })
  }
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
let pending = 0
let closed = false
const maybeExit = () => {
  if (closed && pending === 0) process.exit(0)
}
lines.on('line', async (line) => {
  if (line.trim() === '') return
  let request
  try {
    request = JSON.parse(line)
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } })
    return
  }
  // Notifications (no id) need no answer: notifications/initialized, notifications/cancelled, …
  if (request.id === undefined || request.id === null) return
  pending += 1
  try {
    send({ jsonrpc: '2.0', id: request.id, result: await handle(request) })
  } catch (error) {
    send({ jsonrpc: '2.0', id: request.id, error: { code: error.code ?? -32603, message: error.message ?? String(error) } })
  } finally {
    pending -= 1
    maybeExit()
  }
})
lines.on('close', () => {
  closed = true
  maybeExit()
})
