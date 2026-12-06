// Scenario pinning (scenario-stale-approval, scenario-unpinned) and actor-run freshness
// (actor-run-stale): the engine rules with host-shaped data, then the real host path —
// spec_guard_approve pins scenarios in a throwaway git repo and spec_guard_lint reads git.
// Run after `pnpm run build`: node lint.scenariopin.test.mjs
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lintPlan, planScenarioPaths, planTaskFiles } from './lib/lint.js'

let pass = 0
let fail = 0
const check = (name, cond, detail) => {
  if (cond) {
    pass++
    console.log('OK  ', name)
  } else {
    fail++
    console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail))
  }
}
const has = (verdict, rule, kind = 'errors') => verdict[kind].some((finding) => finding.rule === rule)

const SCENARIO = '.agents/e2e/scenarios/student-sees-grade.md'
const TIER = '<tier><level>2</level><rationale>r</rationale><signals>none</signals></tier><verify-profile>domain-feature</verify-profile>'
const ACTORS = '<actors><ACT-STUDENT><kind>STUDENT</kind><product>pilot-school</product><account>demo-student</account><observes>o</observes></ACT-STUDENT></actors>'
const SPEC = `<spec><status>approved</status><goal>g</goal>${TIER}${ACTORS}<requirements><REQ-001><statement>s</statement><observed-by><dep-ACT-STUDENT/></observed-by><proof>e2e</proof><acceptance>a</acceptance></REQ-001></requirements></spec>`
const plan = (status = 'approved') => `<plan><status>${status}</status><meta><verify_overlay_profile>domain-feature</verify_overlay_profile></meta><tasks><wave-1>`
  + `<T-001><title>code</title><file>src/a.ts, src/b.ts</file><acceptance><AC-001>c</AC-001></acceptance><verification><command>true</command></verification></T-001>`
  + `<T-002><title>run</title><file>src/c.ts</file><acceptance><AC-002>c</AC-002></acceptance><verification><scenario>./${SCENARIO}</scenario><actor>ACT-STUDENT</actor></verification></T-002>`
  + `</wave-1></tasks><requirement-coverage><REQ-001><covered-by><dep-T-001/><dep-T-002/></covered-by></REQ-001></requirement-coverage></plan>`

// ── host helpers ──────────────────────────────────────────────────────────────
check('planScenarioPaths normalizes ./ and dedupes', JSON.stringify(planScenarioPaths(plan())) === JSON.stringify([SCENARIO]), planScenarioPaths(plan()))
const files = planTaskFiles(plan())
check('planTaskFiles splits comma lists', JSON.stringify(files.get('T-001')) === JSON.stringify(['src/a.ts', 'src/b.ts']), [...files])

// ── scenario pins (engine) ────────────────────────────────────────────────────
const pin = (approvedSha256, currentSha256) => [{ path: SCENARIO, ...(approvedSha256 ? { approvedSha256 } : {}), ...(currentSha256 ? { currentSha256 } : {}) }]
const lintPins = (pins, status = 'approved') => lintPlan(plan(status), { specText: SPEC, scenarioPins: pins })
check('pinned and unchanged → clean', !has(lintPins(pin('aa', 'aa')), 'scenario-stale-approval') && !has(lintPins(pin('aa', 'aa')), 'scenario-unpinned'))
check('pinned and edited → scenario-stale-approval', lintPins(pin('aa', 'bb')).errors.some((e) => e.rule === 'scenario-stale-approval' && e.message.includes('changed')))
check('pinned and deleted → scenario-stale-approval', lintPins(pin('aa', undefined)).errors.some((e) => e.rule === 'scenario-stale-approval' && e.message.includes('missing')))
check('never pinned (pre-pinning approval) → warning only', !has(lintPins(pin(undefined, 'aa')), 'scenario-unpinned') && has(lintPins(pin(undefined, 'aa')), 'scenario-unpinned', 'warnings'))
const mixed = lintPlan(plan().replace('</verification></T-002>', '<scenario>.agents/e2e/scenarios/other.md</scenario></verification></T-002>'), { specText: SPEC, scenarioPins: [...pin('aa', 'aa'), { path: '.agents/e2e/scenarios/other.md', currentSha256: 'cc' }] })
check('one pinned, one not → scenario-unpinned error', mixed.errors.some((e) => e.rule === 'scenario-unpinned' && e.message.includes('other.md')), mixed.errors)
check('draft plan → pins not checked', !has(lintPins(pin('aa', 'bb'), 'draft'), 'scenario-stale-approval'))
check('applied plan → pins not checked (clearance consumed)', !has(lintPins(pin('aa', 'bb'), 'applied'), 'scenario-stale-approval'))
check('no host pin data → silent', !has(lintPlan(plan(), { specText: SPEC }), 'scenario-unpinned', 'warnings'))

// ── actor-run freshness (engine) ──────────────────────────────────────────────
const receipts = (head) => [{ task_id: 'T-001', command: 'true', exit_code: 0 }, { task_id: 'T-002', kind: 'e2e', exit_code: 0, ...(head ? { head_oid: head } : {}) }]
const lintFresh = (head, freshness) => lintPlan(plan('applied'), { specText: SPEC, receipts: receipts(head), ...(freshness ? { actorRunFreshness: freshness } : {}) })
const F = (t1, t2) => [{ task_id: 'T-001', last_change_oid: 'c1', fresh_heads: t1 }, { task_id: 'T-002', last_change_oid: 'c2', fresh_heads: t2 }]
check('receipt after every covering change → fresh', !has(lintFresh('h2', F(['h2'], ['h2'])), 'actor-run-stale'))
const stale = lintFresh('h1', F(['h1'], []))
check('receipt before a covering task change → actor-run-stale', stale.errors.some((e) => e.rule === 'actor-run-stale' && e.message.includes('T-002@c2')), stale.errors)
check('stale run is not also reported as missing evidence', !has(stale, 'requirement-e2e-evidence'))
check('receipt without head_oid → actor-run-stale', has(lintFresh(undefined, F(['h2'], ['h2'])), 'actor-run-stale'))
check('task with no committed change does not constrain', !has(lintFresh('h1', [{ task_id: 'T-001', last_change_oid: 'c1', fresh_heads: ['h1'] }, { task_id: 'T-002', fresh_heads: [] }]), 'actor-run-stale'))
check('no host freshness data → only evidence presence checked', !has(lintFresh(undefined), 'actor-run-stale') && !has(lintFresh(undefined), 'requirement-e2e-evidence'))

// ── host: spec_guard_approve + spec_guard_lint in a throwaway git repo ────────
const CORDIS = process.env.CORDIS_LIB ?? new URL('./node_modules/@deepseek-ai/cordis', import.meta.url).pathname
const { Context, Service } = await import(`file://${CORDIS}/lib/index.js`)
const plugin = await import(new URL('./lib/index.js', import.meta.url).href)
class RealFs extends Service {
  constructor(ctx) { super(ctx, 'fs') }
  async resolve(path, opts = {}) {
    const absolute = path.startsWith('/') ? path : join(typeof opts.cwd === 'string' ? opts.cwd : process.cwd(), path)
    return { targetKey: absolute, displayPath: absolute }
  }
  async readText(target) { return readFileSync(String(target.targetKey), 'utf8') }
}
class StubTools extends Service {
  constructor(ctx) { super(ctx, 'tools'); this.defs = [] }
  register(definition) { this.defs.push(definition); return () => {} }
}
const ctx = new Context()
await ctx.plugin(RealFs)
await ctx.plugin(StubTools)
await ctx.plugin(plugin, {})
const tool = (name) => ctx.tools.defs.find((d) => d.name === name)

const repo = mkdtempSync(join(tmpdir(), 'scenariopin-'))
const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim()
try {
  git('init', '-q')
  git('config', 'user.email', 'test@example.invalid')
  git('config', 'user.name', 'test')
  const write = (path, text) => { mkdirSync(join(repo, path, '..'), { recursive: true }); writeFileSync(join(repo, path), text) }
  const pkg = '.vvoc/specs/2026-12-05-pin'
  write(`${pkg}/spec.xml`, SPEC)
  write(`${pkg}/plan.xml`, plan())
  write('src/a.ts', 'a1\n')
  write('src/c.ts', 'c1\n')
  git('add', '-A')
  git('commit', '-qm', 'base')
  const exec = { agent: { session: { header: { cwd: repo } } }, signal: new AbortController().signal }
  const approve = (path) => tool('spec_guard_approve').execute({ path }, exec)
  const lint = (path) => tool('spec_guard_lint').execute({ path }, exec)

  const refused = await approve(`${repo}/${pkg}/plan.xml`)
  check('approve refuses a plan whose scenario is missing', refused.includes('REFUSED') && refused.includes(SCENARIO), refused)

  write(SCENARIO, '# Student sees the grade\n1. Open the journal\n')
  const approved = await approve(`${repo}/${pkg}/plan.xml`)
  check('approve pins the scenario with the plan', approved.includes('scenarios pinned: 1'), approved)
  const sidecar = JSON.parse(readFileSync(join(repo, pkg, 'approvals.json'), 'utf8'))
  check('approvals.json holds scenario:<path>', sidecar.approvals.some((entry) => entry.artifact === `scenario:${SCENARIO}` && /^[0-9a-f]{64}$/.test(entry.sha256)), sidecar)

  const clean = await lint(pkg)
  check('lint after approval → no scenario finding', !clean.includes('[scenario-stale-approval]') && !clean.includes('[scenario-unpinned]'), clean)
  write(SCENARIO, '# Student sees the grade\n1. Open the journal (relaxed)\n')
  const edited = await lint(pkg)
  check('lint after a scenario edit → scenario-stale-approval', edited.includes('[scenario-stale-approval]'), edited)

  // freshness: the actor run at HEAD after the code, then a later code commit makes it stale.
  write(SCENARIO, '# Student sees the grade\n1. Open the journal\n')
  git('add', '-A')
  git('commit', '-qm', 'scenario')
  write('src/a.ts', 'a2\n')
  git('add', '-A')
  git('commit', '-qm', 'code')
  const runHead = git('rev-parse', 'HEAD')
  const applied = plan('applied')
  write(`${pkg}/plan.xml`, applied)
  const receiptLines = (head) => [
    { task_id: 'T-001', command: 'true', exit_code: 0, head_oid: head },
    { task_id: 'T-002', kind: 'e2e', exit_code: 0, head_oid: head, scenario: SCENARIO },
  ].map((line) => JSON.stringify(line)).join('\n')
  write(`${pkg}/receipts.jsonl`, receiptLines(runHead))
  const fresh = await lint(pkg)
  check('actor run after the last code commit → no actor-run-stale', !fresh.includes('[actor-run-stale]') && !fresh.includes('[requirement-e2e-evidence]'), fresh)
  write('src/c.ts', 'c2\n')
  git('add', 'src/c.ts')
  git('commit', '-qm', 'late fix')
  const late = await lint(pkg)
  check('code commit after the actor run → actor-run-stale', late.includes('[actor-run-stale]'), late)
} finally {
  rmSync(repo, { recursive: true, force: true })
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
