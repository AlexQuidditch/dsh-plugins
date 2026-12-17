// bin/mcp.mjs: the stdio MCP bridge serves the same tools as the dsh host, rooted at SPEC_GUARD_CWD.
// Run after `pnpm run build`: node mcp.test.mjs
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let pass = 0
let fail = 0
const check = (name, cond, detail) => {
  if (cond) { pass++; console.log('OK  ', name) } else { fail++; console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail)) }
}
const repo = mkdtempSync(join(tmpdir(), 'mcp-'))
try {
  mkdirSync(join(repo, '.vvoc/specs/2026-12-07-a'), { recursive: true })
  writeFileSync(join(repo, '.vvoc/specs/2026-12-07-a/spec.xml'), '<spec><status>draft</status><goal>g</goal></spec>')
  const requests = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'spec_guard_lint', arguments: { path: '.vvoc/specs/2026-12-07-a/spec.xml' } } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'spec_guard_approve', arguments: { path: '.vvoc/specs/2026-12-07-a/spec.xml' } } },
    { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'nope', arguments: {} } },
    { jsonrpc: '2.0', id: 6, method: 'resources/list' },
    'not json',
  ]
  const run = spawnSync(process.execPath, [new URL('./bin/mcp.mjs', import.meta.url).pathname], {
    input: requests.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n',
    env: { ...process.env, SPEC_GUARD_CWD: repo, SPEC_GUARD_HOME: join(repo, '.home') },
    encoding: 'utf8',
  })
  const lines = run.stdout.split('\n').filter((l) => l !== '')
  const parsed = lines.map((l) => JSON.parse(l))
  const byId = new Map(parsed.map((m) => [m.id, m]))
  check('stdout carries only JSON-RPC lines (one per request with an id, plus the parse error)', parsed.length === 7 && parsed.every((m) => m.jsonrpc === '2.0'), lines)
  check('initialize: server info and tools capability', byId.get(1)?.result?.serverInfo?.name === 'spec-guard' && byId.get(1).result.capabilities.tools !== undefined)
  const names = byId.get(2)?.result?.tools?.map((t) => t.name) ?? []
  check('tools/list: the host tools with input schemas', ['spec_guard_lint', 'spec_guard_approve', 'spec_guard_census', 'spec_guard_state', 'spec_guard_metrics'].every((n) => names.includes(n)) && byId.get(2).result.tools.every((t) => t.inputSchema?.type === 'object'), names)
  const lint = byId.get(3)?.result
  check('tools/call lint runs against SPEC_GUARD_CWD', lint?.isError === false && lint.content[0].text.includes('2026-12-07-a/spec.xml'), lint)
  check('tools/call approve refuses a draft (typed refusal, nothing written)', /status must be approved/.test(byId.get(4)?.result?.content?.[0]?.text ?? ''), byId.get(4))
  check('unknown tool → invalid params error', byId.get(5)?.error?.code === -32602)
  check('unknown method → method not found', byId.get(6)?.error?.code === -32601)
  check('malformed line → parse error with id null', byId.get(null)?.error?.code === -32700)
  check('logs go to stderr', run.stderr.includes('[spec-guard-mcp]') && run.status === 0, run.stderr)
} finally {
  rmSync(repo, { recursive: true, force: true })
}
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
