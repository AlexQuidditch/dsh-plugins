#!/usr/bin/env node
// Mechanics of vv-execute: verification receipts, target-file snapshots and the pre-commit scan.
// No dependencies. Exit codes: 0 ok, 1 stop (or the exit code of the command that ran), 2 bad usage.
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const USAGE = `Usage: node vv.mjs <command> [options]

run      --spec DIR --task T-NNN [--ac AC-NNN] [--baseline | --mutation --note TEXT] [-- COMMAND]
         Run COMMAND, or every <verification><command> of the task, from the project root and
         append one receipt per command.
run      --spec DIR --overlay [--task T-NNN]
         Run ./scripts/verify-overlay.sh with the plan's profile and append its receipt.
actor    --spec DIR --task T-NNN --ac AC-NNN --scenario FILE --actor NAME --verdict PASS|FAIL|BLOCKED
         --evidence REPORT.md --runner ID --console-errors N --unexpected-http N --observed JSON
         [--kind probe] [--baseline | --replay] [--noise-accepted WHY]
         Append the receipt of a scenario run.
snapshot --spec DIR --task T-NNN -- FILES     Remember the target files before dispatch.
changed  --spec DIR --task T-NNN              Compare them now. Exit 1 when nothing changed.
stage    [-C REPO] -- FILES                   Stage exactly FILES and scan the staged diff.
                                              Exit 1 on a match or on foreign files in the index.`

const PROFILES = ['baseline', 'domain-feature', 'platform-extension', 'migration', 'app-assembly']
const GUARD_LINES = [
  ['shell_pipe_to_interpreter', /\b(?:curl|wget)\b.*\|\s*(?:sudo\s+(?:-\S+\s+)*)?(?:\S*\/)?(?:(?:ba|z|da|k)?sh|python\d*|node|perl|ruby)\b|\b(?:ba|z|da|k)?sh\s+(?:-c\s+)?["']?[<$]\(\s*(?:curl|wget)\b/],
  ['secrets_pattern_match', /AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['permission_change', /\b(?:chmod|chown)\b/],
]
const GUARD_PATHS = [
  ['ci_workflow_edit', (path) => /(?:^|\/)\.github\/workflows\//.test(path) || basename(path) === '.gitlab-ci.yml'],
  ['dotenv_edit', (path) => /(?:^|\/)\.env|\.env$/.test(path)],
  ['lockfile_change', (path) => ['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'Gemfile.lock'].includes(basename(path))],
]

class UsageError extends Error {}
const fail = (message) => { throw new UsageError(message) }
const sha256 = (data) => createHash('sha256').update(data).digest('hex')

function git(cwd, args) {
  const result = spawnSync('git', ['-c', 'core.quotepath=off', ...args], { cwd, encoding: 'utf8', maxBuffer: 1 << 30 })
  if (result.error) throw result.error
  if (result.status !== 0) fail(`git ${args[0]} failed in ${cwd}: ${result.stderr.trim()}`)
  return result.stdout
}

const decodeXml = (value) => value
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, raw) => raw.replace(/&/g, '&amp;'))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
  .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(Number.parseInt(code, 16)))
  .replace(/&amp;/g, '&')

/** Snippets are code and may contain anything that looks like a tag, so they never take part in lookups. */
const withoutSnippets = (xml) => xml.replace(/<snippet>[\s\S]*?<\/snippet>/g, '<snippet></snippet>').replace(/<!--[\s\S]*?-->/g, '')

function openSpec(dir) {
  if (!dir) fail('--spec DIR is required')
  const spec = resolve(dir)
  if (!existsSync(join(spec, 'plan.xml'))) fail(`no plan.xml in ${spec}`)
  return { spec, root: git(spec, ['rev-parse', '--show-toplevel']).trim(), plan: withoutSnippets(readFileSync(join(spec, 'plan.xml'), 'utf8')) }
}

function readTask(plan, id) {
  if (!/^T-\d{3,}$/.test(id ?? '')) fail('--task T-NNN is required')
  const body = plan.match(new RegExp(`<${id}>([\\s\\S]*?)</${id}>`))?.[1]
    ?? plan.match(/<task>[\s\S]*?<\/task>/g)?.find((task) => new RegExp(`<id>\\s*${id}\\s*</id>`).test(task))
  if (body === undefined) fail(`plan.xml has no task ${id}`)
  const checks = [...body.matchAll(/<(verification|verify)>([\s\S]*?)<\/\1>/g)].map((match) => match[2]).join('\n')
  return {
    commands: [...checks.matchAll(/<command>([\s\S]*?)<\/command>/g)].map((match) => decodeXml(match[1]).trim()).filter(Boolean),
    criteria: [...new Set([...body.matchAll(/<(AC-\d+)>/g)].map((match) => match[1]))],
  }
}

function append(spec, receipt) {
  const file = join(spec, 'receipts.jsonl')
  const text = existsSync(file) ? readFileSync(file, 'utf8') : ''
  appendFileSync(file, `${text !== '' && !text.endsWith('\n') ? '\n' : ''}${JSON.stringify(receipt)}\n`)
}

function execute(command, cwd) {
  return new Promise((done, reject) => {
    const child = spawn('bash', ['-c', command], { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    const hash = createHash('sha256')
    let tail = Buffer.alloc(0)
    const take = (sink) => (chunk) => {
      hash.update(chunk)
      tail = Buffer.concat([tail, chunk]).subarray(-4000)
      sink.write(chunk)
    }
    child.stdout.on('data', take(process.stdout))
    child.stderr.on('data', take(process.stderr))
    child.on('error', reject)
    child.on('close', (code, signal) => done({ exit: code ?? 1, signal, digest: hash.digest('hex'), tail: [...tail.toString('utf8')].slice(-500).join('') }))
  })
}

async function run(options, rest) {
  const { spec, root, plan } = openSpec(options.spec)
  if (options.mutation && !options.note) fail('--mutation needs --note: what was broken and which failure is expected')
  if (options.mutation && options.baseline) fail('--mutation and --baseline exclude each other')
  if (options.overlay && rest.length > 0) fail('--overlay takes no COMMAND')
  const task = options.task || !options.overlay ? readTask(plan, options.task) : { commands: [], criteria: [] }
  let commands = task.commands
  if (options.overlay) {
    const profile = plan.match(/<verify_overlay_profile>([^<]*)</)?.[1].trim() || 'baseline'
    if (!PROFILES.includes(profile)) fail(`invalid verify_overlay_profile "${profile}"`)
    commands = [`./scripts/verify-overlay.sh ${profile}`]
  } else if (rest.length > 0) {
    if (rest.length > 1) fail('pass COMMAND as one quoted string')
    commands = [rest[0].trim()]
    if (!task.commands.includes(commands[0])) console.error(`vv: note: this is not a <command> of ${options.task}, so it does not satisfy the plan's receipt gate`)
  }
  if (commands.length === 0) fail(`${options.task} declares no <verification><command>; pass one after --`)
  let status = 0
  for (const command of commands) {
    console.error(`vv: $ ${command}`)
    const head = git(root, ['rev-parse', 'HEAD']).trim()
    const result = await execute(command, root)
    append(spec, {
      ts: new Date().toISOString(), task_id: options.task ?? 'closeout', ac_id: options.ac ?? task.criteria.join(','),
      ...(options.mutation ? { kind: 'mutation' } : {}), command, exit_code: result.exit,
      output_digest: result.digest, output_tail: result.tail, head_oid: head, provenance: 'executor',
      ...(options.baseline ? { baseline: true } : {}), ...(result.signal ? { signal: result.signal } : {}), ...(options.note ? { note: options.note } : {}),
    })
    console.error(`vv: exit ${result.exit}, receipt written`)
    status ||= result.exit
  }
  return status
}

function actor(options) {
  const { spec, root, plan } = openSpec(options.spec)
  readTask(plan, options.task)
  for (const name of ['ac', 'scenario', 'actor', 'verdict', 'evidence', 'runner']) if (!options[name]) fail(`--${name} is required`)
  const kind = options.kind ?? 'e2e'
  if (!['e2e', 'probe'].includes(kind)) fail('--kind is e2e or probe')
  if (!['PASS', 'FAIL', 'BLOCKED'].includes(options.verdict)) fail('--verdict is PASS, FAIL or BLOCKED')
  if (options.baseline && options.replay) fail('--baseline and --replay exclude each other')
  const path = (value) => {
    const local = relative(root, resolve(root, value))
    if (local.startsWith('..') || !existsSync(join(root, local))) fail(`no such file in the project: ${value}`)
    return local
  }
  const count = (name) => {
    if (options[name] === undefined) return undefined
    if (!/^\d+$/.test(options[name])) fail(`--${name} is a number`)
    return Number(options[name])
  }
  const errors = count('console-errors')
  const http = count('unexpected-http')
  let observed
  if (options.observed !== undefined) {
    try { observed = JSON.parse(options.observed) } catch { fail('--observed is a JSON object') }
    if (observed === null || typeof observed !== 'object' || Array.isArray(observed)) fail('--observed is a JSON object')
    observed = Object.fromEntries(Object.entries(observed).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)]))
  }
  if (kind === 'e2e' && options.verdict !== 'BLOCKED' && (errors === undefined || http === undefined)) fail('an e2e run needs --console-errors and --unexpected-http, zeros included')
  if (kind === 'e2e' && options.verdict === 'PASS' && Object.keys(observed ?? {}).length === 0) fail('a passing e2e run needs --observed with the value of every case id')
  if (options.verdict === 'PASS' && (errors > 0 || http > 0) && !options['noise-accepted']) fail('a PASS with non-zero counts needs --noise-accepted: why each one is expected')
  const receipt = {
    ts: new Date().toISOString(), task_id: options.task, ac_id: options.ac, kind, scenario: path(options.scenario), actor: options.actor,
    verdict: `SCENARIO ${options.verdict}`, evidence: path(options.evidence), runner: options.runner,
    console_errors: errors, unexpected_http: http, noise_accepted: options['noise-accepted'], observed,
    head_oid: git(root, ['rev-parse', 'HEAD']).trim(), exit_code: options.verdict === 'PASS' ? 0 : 1, provenance: 'executor',
    ...(options.baseline ? { baseline: true } : {}), ...(options.replay ? { replay: true } : {}),
  }
  append(spec, receipt)
  console.log(JSON.stringify(receipt))
  return 0
}

/** Content, link target or gitlink plus the executable bit; null for a file that does not exist. */
function fingerprint(root, file) {
  const path = join(root, file)
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat === undefined) return null
  if (stat.isDirectory()) fail(`${file} is a directory: name the files`)
  return `${stat.isSymbolicLink() ? `link:${readlinkSync(path)}` : sha256(readFileSync(path))}${stat.mode & 0o111 ? '+x' : ''}`
}

function snapshotFile({ spec, root, plan }, task) {
  readTask(plan, task)
  return join(resolve(root, git(root, ['rev-parse', '--git-path', 'vv-execute']).trim()), basename(spec), `${task}.json`)
}

function snapshot(options, files) {
  const context = openSpec(options.spec)
  const target = snapshotFile(context, options.task)
  if (files.length === 0) fail('name the target files after --')
  const state = Object.fromEntries(files.map((file) => {
    const local = relative(context.root, resolve(context.root, file))
    if (local.startsWith('..')) fail(`${file} is outside ${context.root}`)
    return [local, fingerprint(context.root, local)]
  }))
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, JSON.stringify(state, null, 2))
  for (const [file, hash] of Object.entries(state)) console.log(`${hash === null ? 'absent ' : 'present'} ${file}`)
  return 0
}

function changed(options) {
  const context = openSpec(options.spec)
  const target = snapshotFile(context, options.task)
  if (!existsSync(target)) fail(`no snapshot for ${options.task}: run snapshot before dispatch`)
  let moved = 0
  for (const [file, before] of Object.entries(JSON.parse(readFileSync(target, 'utf8')))) {
    const now = fingerprint(context.root, file)
    const verdict = before === now ? 'UNCHANGED' : before === null ? 'created' : now === null ? 'deleted' : 'modified'
    if (before !== now) moved += 1
    console.log(`${verdict} ${file}`)
  }
  if (moved === 0) console.log('STOP: no target file changed. The task produced nothing.')
  return moved === 0 ? 1 : 0
}

function stage(options, files) {
  if (files.length === 0) fail('name the task files after --')
  const cwd = resolve(options.repo ?? '.')
  const repo = git(cwd, ['rev-parse', '--show-toplevel']).trim()
  const literal = files.map((file) => relative(repo, resolve(repo, file)) || fail('name files, not the whole repository'))
  // `git add` refuses a path that a previous `git rm` already removed from the worktree and the index.
  const removed = new Set(git(repo, ['diff', '--cached', '--name-only', '-z', '--no-renames', '--diff-filter=D']).split('\0'))
  const pending = literal.filter((file) => !removed.has(file) || lstatSync(join(repo, file), { throwIfNoEntry: false }))
  if (pending.length > 0) git(repo, ['--literal-pathspecs', 'add', '-A', '--', ...pending])
  // -z output: ":<old mode> <new mode> <old oid> <new oid> <status>" NUL "<path>" NUL
  const raw = git(repo, ['diff', '--cached', '--raw', '-z', '--no-renames', '--no-abbrev']).split('\0')
  const entries = []
  for (let index = 0; index + 1 < raw.length; index += 2) entries.push({ meta: raw[index], path: raw[index + 1] })
  if (entries.length === 0) { console.log('STOP: nothing is staged.'); return 1 }

  let stop = false
  const report = (pattern, place, line) => {
    stop = true
    console.log(`MATCH ${pattern} ${place}\n  ${line}\n  Guardrail-Waiver: ${pattern} sha256:${sha256(line).slice(0, 16)}`)
  }
  for (const { meta, path } of entries) {
    const [oldMode, newMode, , , status] = meta.slice(1).split(' ')
    console.log(`staged ${status} ${path}`)
    if (!literal.some((file) => path === file || path.startsWith(`${file}/`))) {
      stop = true
      console.log(`FOREIGN ${path}: not one of this task's files. Unstage it or name it.`)
    }
    if (status === 'D' || status === 'T') console.log(`  deletion or type change: run spec_guard_undeclared_deletion before the commit`)
    const line = `${meta}\t${path}`
    for (const [pattern, matches] of GUARD_PATHS) if (matches(path)) report(pattern, path, line)
    if (status !== 'A' && status !== 'D' && oldMode !== newMode) report('permission_change', path, line)
    let number = 0
    let inHunk = false
    for (const text of git(repo, ['--literal-pathspecs', 'diff', '--cached', '--text', '-U0', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--', path]).split('\n')) {
      const hunk = text.match(/^@@ -\S+ \+(\d+)/)
      if (hunk) { number = Number(hunk[1]); inHunk = true; continue }
      if (!inHunk || !text.startsWith('+')) continue
      const added = text.slice(1)
      for (const [pattern, expression] of GUARD_LINES) if (expression.test(added)) report(pattern, `${path}:${number}`, added)
      number += 1
    }
  }
  const loose = git(repo, ['ls-files', '--others', '--exclude-standard']).split('\n').filter(Boolean)
  if (loose.length > 0) console.log(`untracked, not staged (${loose.length}); add any the task created:\n${loose.slice(0, 20).map((file) => `  ${file}`).join('\n')}`)
  console.log(stop
    ? 'STOP: do not commit. Show the user the exact lines above; after explicit confirmation put each Guardrail-Waiver line in the commit body.'
    : 'clean')
  return stop ? 1 : 0
}

const STRING = { type: 'string' }
const FLAG = { type: 'boolean' }
const COMMANDS = {
  run: [run, { spec: STRING, task: STRING, ac: STRING, note: STRING, overlay: FLAG, baseline: FLAG, mutation: FLAG }],
  actor: [actor, { spec: STRING, task: STRING, ac: STRING, kind: STRING, scenario: STRING, actor: STRING, verdict: STRING, evidence: STRING, runner: STRING,
    'console-errors': STRING, 'unexpected-http': STRING, observed: STRING, 'noise-accepted': STRING, baseline: FLAG, replay: FLAG }],
  snapshot: [snapshot, { spec: STRING, task: STRING }],
  changed: [changed, { spec: STRING, task: STRING }],
  stage: [stage, { repo: { type: 'string', short: 'C' } }],
}

try {
  const [name, ...args] = process.argv.slice(2)
  if (name === undefined || name === '--help' || name === 'help') { console.log(USAGE); process.exit(name === undefined ? 2 : 0) }
  if (!Object.hasOwn(COMMANDS, name)) fail(`unknown command ${name}`)
  const [handler, options] = COMMANDS[name]
  const split = args.indexOf('--')
  const { values } = parseArgs({ args: split < 0 ? args : args.slice(0, split), options, strict: true, allowPositionals: false })
  const rest = split < 0 ? [] : args.slice(split + 1)
  if (rest.length > 0 && (name === 'actor' || name === 'changed')) fail(`${name} takes no arguments after --`)
  process.exitCode = await handler(values, rest)
} catch (error) {
  console.error(`vv: ${error.message}`)
  process.exitCode = 2
}
