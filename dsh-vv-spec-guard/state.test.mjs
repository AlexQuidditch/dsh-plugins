// spec_guard_state: vv pipeline state derived from package artifacts (state.ts) and the host tool.
// Run after `pnpm run build`: node state.test.mjs
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { computePackageState, renderVvState } from './lib/state.js'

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
const sha = (text) => createHash('sha256').update(text).digest('hex')

const SPEC = '<spec><status>approved</status><tier><level>3</level><rationale>r</rationale><signals>s</signals></tier><verify-profile>migration</verify-profile><program>.vvoc/programs/p/program.xml</program><package-id>P-2</package-id><goal>g</goal><amendments><AMD-001><trigger>t</trigger></AMD-001></amendments></spec>'
const task = (id, scenario) => `<${id}><title>t</title><verification><command>c-${id}</command>${scenario ? `<scenario>${scenario}</scenario>` : ''}</verification></${id}>`
const PLAN = `<plan><status>approved</status><meta><verify_overlay_profile>migration</verify_overlay_profile></meta><tasks><wave-1>${task('T-001')}${task('T-002')}</wave-1><wave-2>${task('T-003', './.agents/e2e/scenarios/a.md')}${task('T-004', '.agents/e2e/scenarios/b.md')}</wave-2></tasks></plan>`
const ADDENDUM = '<impact-addendum><ADD-001><status>resolved</status></ADD-001><ADD-002><status>pending</status></ADD-002></impact-addendum>'
const receipts = [
  { task_id: 'T-001', command: 'c-T-001', exit_code: 1, ts: '2026-12-05T10:00:00Z' },
  { task_id: 'T-001', command: 'c-T-001 fixed', exit_code: 0, ts: '2026-12-05T10:05:00Z' },
  { task_id: 'T-002', command: 'c-T-002', exit_code: 0, ts: '2026-12-05T10:10:00Z' },
  { task_id: 'T-002', command: 'lint', exit_code: 2, ts: '2026-12-05T10:11:00Z' },
  { task_id: 'T-003', kind: 'e2e', scenario: '.agents/e2e/scenarios/a.md', exit_code: 0, ts: '2026-12-05T11:00:00Z' },
]
const state = computePackageState({
  id: '2026-12-05-x', path: '.vvoc/specs/2026-12-05-x/', specText: SPEC, planText: PLAN,
  specSha256: sha(SPEC), planSha256: sha(PLAN), approved: { spec: sha(SPEC), plan: 'f'.repeat(64) },
  receipts, addendumText: ADDENDUM, programNodeStatus: 'executing',
})
check('statuses and digest freshness', state.specStatus === 'approved' && state.specApproval === 'approved' && state.planApproval === 'stale', state)
check('tier, profile, amendments, program', state.tier === '3' && state.verifyProfile === 'migration' && state.amendments === 1 && state.program.includes('P-2 (node executing)'), state)
const byId = Object.fromEntries(state.tasks.map((t) => [t.id, t.state]))
check('a failure cleared by a later pass → verified', byId['T-001'] === 'verified', byId)
check('a later failure → failing', byId['T-002'] === 'failing', byId)
check('no receipts → pending', byId['T-004'] === 'pending', byId)
check('current wave is the first with an unverified task', state.currentWave === 'wave-1', state.currentWave)
check('open addenda list non-terminal only', JSON.stringify(state.openAddenda) === JSON.stringify(['ADD-002 (pending)']), state.openAddenda)
check('scenario states (./ normalized)', JSON.stringify(state.scenarios) === JSON.stringify([{ path: '.agents/e2e/scenarios/a.md', state: 'passed' }, { path: '.agents/e2e/scenarios/b.md', state: 'not-run' }]), state.scenarios)
check('last receipt time', state.receipts.count === 5 && state.receipts.last === '2026-12-05T11:00:00Z')
const unapproved = computePackageState({ id: 'y', path: 'y/', specText: SPEC, receipts: [] })
check('approved spec without a digest → unverified; no plan → missing', unapproved.specApproval === 'unverified' && unapproved.planStatus === 'missing' && unapproved.planApproval === 'none' && unapproved.currentWave === 'none', unapproved)
check('legacy <tier>formal</tier> is reported as is', computePackageState({ id: 'z', path: 'z/', specText: '<spec><status>approved</status><tier>formal</tier></spec>', receipts: [] }).tier === 'formal')

const xml = renderVvState([state], { capturedAt: '2026-12-05T12:00:00Z', headOid: 'abc' })
check('rendered block carries the package as a unique tag', xml.includes('<package-2026-12-05-x>') && xml.includes('</package-2026-12-05-x>'))
check('rendered failing tasks and open addenda', xml.includes('<failing_tasks>T-002</failing_tasks>') && xml.includes('<open_addenda>ADD-002 (pending)</open_addenda>'))
check('rendered scenarios not passed', xml.includes('not passed: .agents/e2e/scenarios/b.md (not-run)'))
check('no XML attributes in the block', !/<[a-z_-]+ [a-z]+=/.test(xml))
check('empty state renders none in flight', renderVvState([], { capturedAt: 't' }).includes('<packages>none in flight</packages>'))

// ── host tool ─────────────────────────────────────────────────────────────────
const CORDIS = process.env.CORDIS_LIB ?? new URL('./node_modules/@deepseek-ai/cordis', import.meta.url).pathname
const { Context, Service } = await import(`file://${CORDIS}/lib/index.js`)
const plugin = await import(new URL('./lib/index.js', import.meta.url).href)
class StubTools extends Service {
  constructor(ctx) { super(ctx, 'tools'); this.defs = [] }
  register(definition) { this.defs.push(definition); return () => {} }
}
const ctx = new Context()
await ctx.plugin(StubTools)
await ctx.plugin(plugin, {})
const tool = ctx.tools.defs.find((d) => d.name === 'spec_guard_state')
const repo = mkdtempSync(join(tmpdir(), 'state-'))
try {
  const write = (path, text) => { mkdirSync(join(repo, path, '..'), { recursive: true }); writeFileSync(join(repo, path), text) }
  write('.vvoc/specs/2026-12-05-x/spec.xml', SPEC)
  write('.vvoc/specs/2026-12-05-x/plan.xml', PLAN)
  write('.vvoc/specs/2026-12-05-x/approvals.json', JSON.stringify({ approvals: [{ artifact: 'spec.xml', sha256: sha(SPEC) }, { artifact: 'plan.xml', sha256: sha(PLAN) }] }))
  write('.vvoc/specs/2026-12-05-x/receipts.jsonl', receipts.map((r) => JSON.stringify(r)).join('\n'))
  write('.vvoc/specs/2026-12-05-x/impact-addendum.xml', ADDENDUM)
  write('.vvoc/specs/2026-11-01-done/spec.xml', '<spec><status>applied</status></spec>')
  write('.vvoc/specs/2026-11-01-done/plan.xml', '<plan><status>applied</status></plan>')
  mkdirSync(join(repo, '.vvoc/specs/empty-dir'), { recursive: true })
  write('.vvoc/programs/p/program.xml', '<program><packages><P-2><spec>.vvoc/specs/2026-12-05-x/spec.xml</spec><status>executing</status></P-2></packages></program>')
  const exec = { agent: { session: { header: { cwd: repo } } }, signal: new AbortController().signal }
  const all = await tool.execute({}, exec)
  check('tool: in-flight package listed with fresh digests', all.includes('<package-2026-12-05-x>') && all.includes('approved, digest approved, tier 3'), all)
  check('tool: applied package and empty dir skipped', !all.includes('2026-11-01-done') && !all.includes('empty-dir'), all)
  check('tool: program node read from program.xml', all.includes('P-2 (node executing)'), all)
  const one = await tool.execute({ path: '.vvoc/specs/2026-11-01-done/plan.xml' }, exec)
  check('tool: explicit path shows an applied package too', one.includes('<package-2026-11-01-done>'), one)
  check('tool: bad path → message', (await tool.execute({ path: '.vvoc/specs/nope' }, exec)).includes('no spec.xml/plan.xml'))
} finally {
  rmSync(repo, { recursive: true, force: true })
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
