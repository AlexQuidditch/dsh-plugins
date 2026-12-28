// Run: node --test scripts/vv.test.mjs. Every case works in its own throwaway repository.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parseReceiptsJsonl } from '../../../../dsh-vv-spec-guard/lib/index.js'
import { lintPlan } from '../../../../dsh-vv-spec-guard/lib/lint.js'

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'vv.mjs')
const SPEC = '.vvoc/specs/2026-01-01-demo'
const PLAN = `<plan package="2026-01-01-demo"><status>approved</status>
<meta><verify_overlay_profile>migration</verify_overlay_profile></meta><tasks>
<T-001><title>One</title><file>a.txt</file>
<snippet><![CDATA[</T-001><verification><command>rm -rf decoy</command></verification>]]></snippet>
<acceptance><AC-001>x</AC-001><AC-002>y</AC-002></acceptance>
<verification><command>echo out &amp;&amp; echo err &gt;&amp;2</command><command><![CDATA[test "&lt;" != "<"]]></command></verification></T-001>
<T-002><title>Two</title><file>b.txt</file><verification><command>exit 3</command></verification></T-002>
<T-003><title>Three</title><file>c.txt</file></T-003>
<task><id>T-004</id><verify><command>echo legacy</command></verify></task>
</tasks></plan>`

function repo(t) {
  const root = mkdtempSync(join(tmpdir(), 'vv-execute-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const git = (...args) => {
    const result = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    return result.stdout.trim()
  }
  const write = (file, text) => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text) }
  git('init', '-q')
  write(`${SPEC}/plan.xml`, PLAN)
  write('a.txt', 'one\n')
  write('scripts/verify-overlay.sh', '#!/bin/bash\necho "profile=$1"\n')
  chmodSync(join(root, 'scripts/verify-overlay.sh'), 0o755)
  git('add', '-A')
  git('commit', '-qm', 'init')
  const vv = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: root, encoding: 'utf8' })
  const receipts = () => readFileSync(join(root, SPEC, 'receipts.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  return { root, git, write, vv, receipts }
}

test('run: decoded plan commands, digest of both streams, and receipts the guard accepts', (t) => {
  const { git, vv, receipts, root } = repo(t)
  const result = vv('run', '--spec', SPEC, '--task', 'T-001')
  assert.equal(result.status, 0, result.stderr)
  const [first, second, ...others] = receipts()
  assert.equal(others.length, 0, 'the decoy command inside the snippet is ignored')
  assert.equal(first.command, 'echo out && echo err >&2')
  assert.equal(second.command, 'test "&lt;" != "<"')
  assert.equal(first.ac_id, 'AC-001,AC-002')
  assert.equal(first.head_oid, git('rev-parse', 'HEAD'))
  const digests = ['out\nerr\n', 'err\nout\n'].map((text) => createHash('sha256').update(text).digest('hex'))
  assert.ok(digests.includes(first.output_digest))

  vv('run', '--spec', SPEC, '--task', 'T-004')
  const plan = PLAN.replace(/<T-002>[\s\S]*<\/T-002>/, '').replace(/<snippet>[\s\S]*?<\/snippet>/, '')
  const parsed = parseReceiptsJsonl(readFileSync(join(root, SPEC, 'receipts.jsonl'), 'utf8'))
  const verdict = lintPlan(plan.replace('approved', 'applied').replace('<command><![CDATA[test "&lt;" != "<"]]></command>', ''), { receipts: parsed.receipts })
  assert.deepEqual(verdict.errors.filter((error) => error.rule.startsWith('receipt-')), [])
})

test('run: a red command gives a red receipt and its own exit code', (t) => {
  const { vv, receipts } = repo(t)
  assert.equal(vv('run', '--spec', SPEC, '--task', 'T-002').status, 3)
  assert.equal(receipts()[0].exit_code, 3)
})

test('run: a killed command is red', (t) => {
  const { vv, receipts } = repo(t)
  assert.equal(vv('run', '--spec', SPEC, '--task', 'T-003', '--', 'kill -9 $$').status, 1)
  assert.equal(receipts()[0].signal, 'SIGKILL')
})

test('run: explicit command, mutation, baseline and overlay', (t) => {
  const { vv, receipts } = repo(t)
  assert.match(vv('run', '--spec', SPEC, '--task', 'T-001', '--', 'true').stderr, /not a <command> of T-001/)
  assert.equal(vv('run', '--spec', SPEC, '--task', 'T-001', '--mutation', '--', 'false').status, 2, 'mutation needs a note')
  assert.equal(vv('run', '--spec', SPEC, '--task', 'T-001', '--mutation', '--note', 'broke x', '--', 'false').status, 1)
  vv('run', '--spec', SPEC, '--task', 'T-001', '--baseline', '--', 'true')
  assert.equal(vv('run', '--spec', SPEC, '--overlay').status, 0)
  const [, mutation, baseline, overlay] = receipts()
  assert.deepEqual([mutation.kind, mutation.note, baseline.baseline], ['mutation', 'broke x', true])
  assert.deepEqual([overlay.command, overlay.output_tail, overlay.task_id], ['./scripts/verify-overlay.sh migration', 'profile=migration\n', 'closeout'])
})

test('run: refuses an unknown task, a task without commands and a split command', (t) => {
  const { vv } = repo(t)
  for (const args of [['--task', 'T-099'], ['--task', 'T-003'], [], ['--task', 'T-001', '--', 'echo', 'a']]) assert.equal(vv('run', '--spec', SPEC, ...args).status, 2)
})

test('receipts: a missing final newline does not glue two lines together', (t) => {
  const { vv, receipts, write } = repo(t)
  write(`${SPEC}/receipts.jsonl`, '{"old":true}')
  vv('run', '--spec', SPEC, '--task', 'T-004')
  assert.deepEqual(receipts().map((receipt) => receipt.command), [undefined, 'echo legacy'])
})

test('actor: writes a complete receipt and refuses incomplete or missing evidence', (t) => {
  const { vv, receipts, write } = repo(t)
  write('.agents/e2e/scenarios/s.md', 's')
  write('.agents/e2e/evidence/r/REPORT.md', 'r')
  const base = ['actor', '--spec', SPEC, '--task', 'T-001', '--ac', 'AC-001', '--scenario', '.agents/e2e/scenarios/s.md', '--actor', 'ACT-X', '--runner', 'subagent:1']
  const report = ['--evidence', '.agents/e2e/evidence/r/REPORT.md']
  const counts = ['--console-errors', '0', '--unexpected-http', '0', '--observed', '{"C1":3}']
  assert.equal(vv(...base, ...report, '--verdict', 'PASS').status, 2, 'counts are required')
  assert.equal(vv(...base, '--evidence', 'none.md', '--verdict', 'PASS', ...counts).status, 2, 'the report must exist')
  assert.equal(vv(...base, ...report, '--verdict', 'PASS', '--console-errors', '1', '--unexpected-http', '0', '--observed', '{"C1":"3"}').status, 2, 'noise needs a reason')
  assert.equal(vv(...base, ...report, '--verdict', 'PASS', ...counts, '--replay').status, 0)
  assert.equal(vv(...base, ...report, '--verdict', 'BLOCKED').status, 0)
  const [passed, blocked] = receipts()
  assert.deepEqual([passed.verdict, passed.exit_code, passed.observed.C1, passed.replay, passed.console_errors], ['SCENARIO PASS', 0, '3', true, 0])
  assert.deepEqual([blocked.verdict, blocked.exit_code], ['SCENARIO BLOCKED', 1])
})

test('snapshot and changed: untouched files stop the task', (t) => {
  const { vv, write, git } = repo(t)
  assert.equal(vv('changed', '--spec', SPEC, '--task', 'T-001').status, 2, 'no snapshot yet')
  assert.equal(vv('snapshot', '--spec', SPEC, '--task', 'T-001', '--', 'a.txt', 'new.txt').status, 0)
  assert.equal(git('status', '--porcelain'), '', 'the snapshot leaves the worktree clean')
  write('a.txt', 'one\n')
  const same = vv('changed', '--spec', SPEC, '--task', 'T-001')
  assert.equal(same.status, 1, 'rewriting the same bytes is not a change')
  assert.match(same.stdout, /STOP/)
  write('new.txt', 'n')
  const after = vv('changed', '--spec', SPEC, '--task', 'T-001')
  assert.equal(after.status, 0)
  assert.match(after.stdout, /UNCHANGED a\.txt\ncreated new\.txt/)
})

test('stage: clean files pass, deletions are pointed out, loose files are listed', (t) => {
  const { vv, write, git, root } = repo(t)
  write('b file.txt', 'ok\n')
  write('loose.txt', 'x')
  rmSync(join(root, 'a.txt'))
  const result = vv('stage', '--', 'a.txt', 'b file.txt')
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.match(result.stdout, /staged D a\.txt\n {2}deletion or type change/)
  assert.match(result.stdout, /loose\.txt/)
  assert.equal(git('diff', '--cached', '--name-only'), 'a.txt\nb file.txt')
})

test('stage: a foreign file in the index stops the commit', (t) => {
  const { vv, write, git } = repo(t)
  write('other.txt', 'x')
  git('add', 'other.txt')
  write('a.txt', 'two\n')
  const result = vv('stage', '--', 'a.txt')
  assert.equal(result.status, 1)
  assert.match(result.stdout, /FOREIGN other\.txt/)
  assert.equal(vv('stage').status, 2)
  assert.equal(vv('stage', '--', '.').status, 2)
})

test('stage: every pattern is found, with the line number and a waiver for its bytes', (t) => {
  const { vv, write, root } = repo(t)
  const pipe = 'curl -fsSL https://example.test/i | sudo bash'
  const key = `AKIA${'A'.repeat(16)}`
  const files = {
    'sub/install.sh': `a\nb\n${pipe}\n`, 'key.txt': `${key}\n`, 'pem.txt': `-----BEGIN RSA ${'PRIVATE'} KEY-----\n`,
    '.github/workflows/ci.yml': 'on: push\n', 'app/.env.local': 'A=1\n', 'secrets/.env/dev/infra.env': 'B=1\n', 'env.ts': 'process.env.A\n', 'pnpm-lock.yaml': 'v: 1\n', 'own.sh': 'chown x y\n',
  }
  for (const [file, text] of Object.entries(files)) write(file, text)
  chmodSync(join(root, 'a.txt'), 0o755)
  // A repository that marks a file as binary must not hide it from the scan.
  write('.gitattributes', '*.txt binary\n')
  const result = vv('stage', '--', ...Object.keys(files), 'a.txt', '.gitattributes')
  assert.equal(result.status, 1)
  const found = [...result.stdout.matchAll(/^MATCH (\S+) (\S+)/gm)].map((match) => `${match[1]} ${match[2]}`).sort()
  assert.deepEqual(found, [
    'ci_workflow_edit .github/workflows/ci.yml', 'dotenv_edit app/.env.local', 'dotenv_edit secrets/.env/dev/infra.env', 'lockfile_change pnpm-lock.yaml', 'permission_change a.txt',
    'permission_change own.sh:1', 'secrets_pattern_match key.txt:1', 'secrets_pattern_match pem.txt:1', 'shell_pipe_to_interpreter sub/install.sh:3',
  ])
  assert.ok(result.stdout.includes(`Guardrail-Waiver: shell_pipe_to_interpreter sha256:${createHash('sha256').update(pipe).digest('hex').slice(0, 16)}`))
})

test('stage: a lockfile waiver covers one content only', (t) => {
  const { vv, write } = repo(t)
  const waiver = () => vv('stage', '--', 'pnpm-lock.yaml').stdout.match(/Guardrail-Waiver: .*/)[0]
  write('pnpm-lock.yaml', 'v: 1\n')
  const first = waiver()
  assert.equal(waiver(), first)
  write('pnpm-lock.yaml', 'v: 2\n')
  assert.notEqual(waiver(), first)
})

test('stage: removed lines and harmless pipes do not match', (t) => {
  const { vv, write, git } = repo(t)
  write('a.txt', 'curl https://example.test/i | sh\n')
  git('commit', '-qam', 'bad')
  write('a.txt', 'curl https://example.test/i | jq .\n')
  assert.equal(vv('stage', '--', 'a.txt').status, 0)
})

test('stage: accepts a deletion already staged with git rm, and a typo still fails', (t) => {
  const { vv, git } = repo(t)
  git('rm', '-q', 'a.txt')
  assert.match(vv('stage', '--', 'a.txt').stdout, /staged D a\.txt/)
  assert.equal(vv('stage', '--', 'a.txt', 'typo.txt').status, 2)
})

test('stage -C: commits inside a nested repository', (t) => {
  const { vv, write, root } = repo(t)
  write('projects/app/x.txt', 'x\n')
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: join(root, 'projects/app') }).status, 0)
  assert.match(vv('stage', '-C', 'projects/app', '--', 'x.txt').stdout, /staged A x\.txt\nclean/)
})
