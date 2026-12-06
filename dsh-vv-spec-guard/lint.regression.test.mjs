// Regression-prevention gates (overlay <vv-quality-gates>): v2 by package date, scenario guards
// and scenario-carry, the lifecycle matrix, persisted-state declarations, regression-of, closeout
// scenario runs against the baseline, declared coverage gaps, and the lint gate of spec_guard_approve.
// Run after `pnpm run build`: node lint.regression.test.mjs
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lintPlan, lintSpec, parseCoverageGaps, parseQualityGates, parseScenarioGuards } from './lib/lint.js'
import { packageDateOf } from './lib/index.js'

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
const msg = (verdict, rule, kind = 'errors') => verdict[kind].filter((finding) => finding.rule === rule).map((finding) => finding.message).join(' | ')

// ── parsers ───────────────────────────────────────────────────────────────────
const OVERLAY = `<repo-runtime>
<vv-quality-gates>
<v2-since>2026-12-07</v2-since>
<scenario-dirs>.agents/e2e/scenarios</scenario-dirs>
<lifecycle-surfaces>
**/src/frontend/entities/session/**
**/src/frontend/plugins/{actor-route-guard,auth-router}.ts
</lifecycle-surfaces>
</vv-quality-gates>
</repo-runtime>`
const GATES = parseQualityGates(OVERLAY)
check('gates: v2-since, dirs, surfaces parsed; variants and APIs default', GATES.v2Since === '2026-12-07' && GATES.scenarioDirs[0] === '.agents/e2e/scenarios' && GATES.lifecycleSurfaces.length === 2 && GATES.lifecycleVariants.includes('deep-link') && GATES.persistedStateApis.includes('localStorage'), GATES)
check('gates: glob alternation {a,b} survives (globs split on whitespace only)', GATES.lifecycleSurfaces[1] === '**/src/frontend/plugins/{actor-route-guard,auth-router}.ts', GATES.lifecycleSurfaces)
check('gates: no section → undefined', parseQualityGates('<repo-runtime></repo-runtime>') === undefined)
check('gates: malformed v2-since dropped', parseQualityGates('<vv-quality-gates><v2-since>soon</v2-since></vv-quality-gates>').v2Since === undefined)

const SCN = (body) => `# E2E scenario\n\n<scenario-guards>\n${body}\n</scenario-guards>\n\n## Steps\n1. x\n`
const guarded = parseScenarioGuards('./.agents/e2e/scenarios/reload.md', SCN('<paths>\n**/entities/session/**\n</paths>\n<critical>yes</critical>\n<lifecycle>reload, deep-link</lifecycle>\n<regression-of>2026-12-05-p2</regression-of>'))
check('scenario guards parsed (path normalized)', guarded.path === '.agents/e2e/scenarios/reload.md' && guarded.guarded && guarded.critical && guarded.guards[0] === '**/entities/session/**' && guarded.lifecycle.join() === 'reload,deep-link' && guarded.regressionOf[0] === '2026-12-05-p2', guarded)
check('scenario without a header → unguarded entry', parseScenarioGuards('a.md', '# plain').guarded === false)
const gapParse = parseCoverageGaps('<coverage-gaps><GAP-001><evidence>reviews/e2e-run.md</evidence><reason>r</reason><accepted-by>op</accepted-by></GAP-001><gap>x</gap></coverage-gaps>')
check('coverage gaps: missing quote and non-GAP child reported', gapParse.problems.some((p) => p.includes('<quote>')) && gapParse.problems.some((p) => p.includes('<gap>')), gapParse)

// ── v2 by package date ────────────────────────────────────────────────────────
const LEGACY = '<spec><status>approved</status><tier>formal</tier><goal>g</goal></spec>'
const opts = (date, extra = {}) => ({ qualityGates: GATES, packageDate: date, ...extra })
const oldPkg = lintSpec(LEGACY, opts('2026-12-05'))
check('pre-cutoff approved legacy-form spec → warnings only', !has(oldPkg, 'spec-tier') && has(oldPkg, 'spec-tier', 'warnings') && has(oldPkg, 'spec-requirements', 'warnings'), oldPkg)
const newPkg = lintSpec(LEGACY, opts('2026-12-07'))
check('package dated on v2-since: legacy form is NOT grandfathered → errors', has(newPkg, 'spec-tier') && has(newPkg, 'spec-requirements') && msg(newPkg, 'spec-tier').includes('not grandfathered'), newPkg.errors)
check('firstApproval: a pre-cutoff legacy-form spec is linted strictly', has(lintSpec(LEGACY, opts('2026-12-05', { firstApproval: true })), 'spec-tier'))
check('firstApproval works without overlay gates too', has(lintSpec(LEGACY, { firstApproval: true }), 'spec-requirements'))
check('no overlay gates → date ignored (warnings)', !has(lintSpec(LEGACY, { packageDate: '2027-01-01' }), 'spec-tier'))
check('new root-attribute (legacy generation) spec → spec-v2-required', has(lintSpec('<spec status="approved" package="p"><goals><goal>g</goal></goals></spec>', opts('2026-12-08')), 'spec-v2-required'))

// ── lifecycle matrix ──────────────────────────────────────────────────────────
const SESSION = 'packages/domains/edu/src/frontend/entities/session/session.model.ts'
const HEAD = '<tier><level>3</level><rationale>r</rationale><signals>s</signals></tier><verify-profile>domain-feature</verify-profile>'
const REQ = (surface = '') => `<requirements><REQ-001><statement>s</statement>${surface}<proof>command</proof><no-actor-because>x</no-actor-because><acceptance>a</acceptance></REQ-001></requirements>`
const pathsXml = (...list) => `<paths>${list.map((path, i) => `<P-00${i + 1}><path>${path}</path><role>modify</role></P-00${i + 1}>`).join('')}</paths>`
const v2spec = (body, status = 'draft') => `<spec><status>${status}</status>${HEAD}<goal>g</goal>${REQ()}${body}</spec>`
const LC_ALL = (scenario) => `<lifecycle>${GATES.lifecycleVariants.map((variant) => `<LC-${variant}>${variant === 'token-expiry' ? '<excluded>no tokens in this flow</excluded>' : `<covered-by>${scenario}</covered-by>`}</LC-${variant}>`).join('')}</lifecycle>`
const INDEX = [
  { path: '.agents/e2e/scenarios/reload.md', guarded: true, guards: ['**/entities/session/**'], critical: true, regressionOf: ['2026-12-05-p2'], lifecycle: ['reload', 'deep-link', 'new-tab', 'relogin', 'history'] },
  { path: '.agents/e2e/scenarios/plain.md', guarded: false, guards: [], critical: false, regressionOf: [], lifecycle: [] },
  { path: '.agents/e2e/scenarios/billing.md', guarded: true, guards: ['**/billing/**'], critical: false, regressionOf: [], lifecycle: [] },
]
const sopts = (extra = {}) => ({ ...opts('2026-12-08'), scenarioIndex: INDEX, ...extra })
const noMatrix = lintSpec(v2spec(pathsXml(SESSION)), sopts())
check('surface path, no <lifecycle> → lifecycle-matrix error naming the trigger', has(noMatrix, 'lifecycle-matrix') && msg(noMatrix, 'lifecycle-matrix').includes('session.model.ts'), noMatrix.errors)
check('full matrix (covered + excluded) → clean', !has(lintSpec(v2spec(pathsXml(SESSION) + LC_ALL('.agents/e2e/scenarios/reload.md')), sopts()), 'lifecycle-matrix'))
const partial = lintSpec(v2spec(pathsXml(SESSION) + '<lifecycle><LC-reload><covered-by>.agents/e2e/scenarios/reload.md</covered-by></LC-reload></lifecycle>'), sopts())
check('unanswered variants each reported', msg(partial, 'lifecycle-matrix').includes('<LC-deep-link>') && msg(partial, 'lifecycle-matrix').includes('<LC-token-expiry>') && !msg(partial, 'lifecycle-matrix').includes('<LC-reload>'), partial.errors)
const notYet = lintSpec(v2spec(pathsXml(SESSION) + LC_ALL('.agents/e2e/scenarios/nope.md')), sopts())
check('covered-by names a scenario not written yet → warning (vv-plan writes it), not an error', msg(notYet, 'lifecycle-matrix', 'warnings').includes('nope.md') && !has(notYet, 'lifecycle-matrix'), notYet)
check('scenario that does not declare the variant → warning', has(lintSpec(v2spec(pathsXml(SESSION) + LC_ALL('.agents/e2e/scenarios/billing.md')), sopts()), 'lifecycle-matrix', 'warnings'))
check('REQ <surface>routing</surface> triggers the matrix without a surface path', has(lintSpec(`<spec><status>draft</status>${HEAD}<goal>g</goal>${REQ('<surface>routing</surface>')}</spec>`, sopts()), 'lifecycle-matrix'))
check('no trigger and no section → silent', !has(lintSpec(v2spec(pathsXml('packages/x/src/a.ts')), sopts()), 'lifecycle-matrix'))
check('bad <lifecycle> child → error', has(lintSpec(v2spec(pathsXml(SESSION) + '<lifecycle><reload>x</reload></lifecycle>'), sopts()), 'lifecycle-matrix'))
const legacyApproved = lintSpec(`<spec><status>approved</status><tier>formal</tier><goal>g</goal>${pathsXml(SESSION)}</spec>`, { ...opts('2026-12-05'), scenarioIndex: INDEX })
check('grandfathered legacy approved spec → lifecycle-matrix warning only', has(legacyApproved, 'lifecycle-matrix', 'warnings') && !has(legacyApproved, 'lifecycle-matrix'), legacyApproved)

// ── persisted state ───────────────────────────────────────────────────────────
const LCOK = LC_ALL('.agents/e2e/scenarios/reload.md')
const ps = (body) => lintSpec(v2spec(pathsXml(SESSION) + LCOK + body), sopts({ persistedStateFiles: [SESSION] }))
check('storage-touching paths, no <persisted-state> → error naming the file', msg(ps(''), 'persisted-state').includes('session.model.ts'))
const fmt = ps('<persisted-state><PS-001><key>selected-actor</key><store>localStorage</store><format-change>yes</format-change></PS-001></persisted-state>')
check('format change without <compat> and <covered-by> → both reported', msg(fmt, 'persisted-state').includes('<compat>') && msg(fmt, 'persisted-state').includes('previous format'), fmt.errors)
check('format change with compat + existing scenario → clean', !has(ps('<persisted-state><PS-001><key>selected-actor</key><store>localStorage</store><format-change>yes</format-change><compat>read the bare actor value too</compat><covered-by>.agents/e2e/scenarios/reload.md</covered-by></PS-001></persisted-state>'), 'persisted-state'))
check('format-change no → needs nothing more', !has(ps('<persisted-state><PS-001><key>k</key><store>sessionStorage</store><format-change>no</format-change></PS-001></persisted-state>'), 'persisted-state'))
check('<unchanged> reason accepted', !has(ps('<persisted-state><unchanged>only reads the key</unchanged></persisted-state>'), 'persisted-state'))
check('format-change maybe → error', msg(ps('<persisted-state><PS-001><key>k</key><store>s</store><format-change>maybe</format-change></PS-001></persisted-state>'), 'persisted-state').includes('yes or no'))
check('no storage files and no section → silent', !has(lintSpec(v2spec(pathsXml(SESSION) + LCOK), sopts({ persistedStateFiles: [] })), 'persisted-state'))

// ── regression-of ─────────────────────────────────────────────────────────────
check('regression-of without a lesson → regression-lesson-missing', has(lintSpec(v2spec('<regression-of>2026-12-05-p2</regression-of>'), sopts()), 'regression-lesson-missing'))
check('regression-of with a lesson ref → clean', !has(lintSpec(v2spec('<regression-of>2026-12-05-p2</regression-of><lessons><dep-lesson-x/></lessons>'), sopts()), 'regression-lesson-missing'))

// ── plan: scenario-carry, scenario-unplanned, lesson guards, regression scenario ─
const task = (id, file, scenario = '') => `<${id}><title>t</title><file>${file}</file><acceptance><AC-001>c</AC-001></acceptance><verification><command>c-${id}</command>${scenario === '' ? '' : `<scenario>${scenario}</scenario>`}</verification></${id}>`
const plan = (tasks, status = 'draft') => `<plan><status>${status}</status><tasks><wave-1>${tasks}</wave-1></tasks></plan>`
const SPEC_PLAIN = v2spec(pathsXml('packages/x/src/a.ts'), 'approved')
const popts = (extra = {}) => ({ specText: SPEC_PLAIN, ...opts('2026-12-08'), scenarioIndex: INDEX, ...extra })
const carry = lintPlan(plan(task('T-001', SESSION)), popts())
check('task touches guarded code, scenario not planned → scenario-carry (critical flagged)', msg(carry, 'scenario-carry').includes('reload.md (critical) via') && !msg(carry, 'scenario-carry').includes('billing.md'), carry.errors)
check('guarded scenario planned → no scenario-carry', !has(lintPlan(plan(task('T-001', SESSION, '.agents/e2e/scenarios/reload.md')), popts()), 'scenario-carry'))
check('spec path (not a task file) also selects the scenario', has(lintPlan(plan(task('T-001', 'packages/x/src/a.ts')), popts({ specText: v2spec(pathsXml(SESSION), 'approved') })), 'scenario-carry'))
const oldCarry = lintPlan(plan(task('T-001', SESSION), 'approved'), { ...popts(), packageDate: '2026-12-01' })
check('grandfathered approved plan → scenario-carry warning only', has(oldCarry, 'scenario-carry', 'warnings') && !has(oldCarry, 'scenario-carry'), oldCarry)
const LC_SPEC = v2spec(pathsXml('packages/x/src/a.ts') + LC_ALL('.agents/e2e/scenarios/plain.md'), 'approved')
check('spec lifecycle scenario missing from the plan → scenario-unplanned', msg(lintPlan(plan(task('T-001', 'packages/x/src/a.ts')), popts({ specText: LC_SPEC })), 'scenario-unplanned').includes('plain.md'))
check('spec lifecycle scenario planned → clean', !has(lintPlan(plan(task('T-001', 'packages/x/src/a.ts', '.agents/e2e/scenarios/plain.md')), popts({ specText: LC_SPEC })), 'scenario-unplanned'))
const LESSONS = [{ slug: 'lesson-reload', path: '.vvoc/lessons/lesson-reload.xml', appliesToPaths: [], exists: true, guardScenarios: ['.agents/e2e/scenarios/plain.md'] }]
const lessonPlan = `<plan><status>draft</status><lessons><dep-lesson-reload/></lessons><tasks><wave-1>${task('T-001', 'packages/x/src/a.ts')}</wave-1></tasks></plan>`
check('referenced lesson with a guard scenario not planned → lesson-guard-unplanned', msg(lintPlan(lessonPlan, popts({ lessonIndex: LESSONS })), 'lesson-guard-unplanned').includes('lesson-reload'))
const REG_SPEC = v2spec('<regression-of>.vvoc/specs/archive/2026-12-05-p2/</regression-of><lessons><dep-lesson-reload/></lessons>', 'approved')
check('regression fix without a regression scenario → regression-scenario-missing', has(lintPlan(plan(task('T-001', 'packages/x/src/a.ts', '.agents/e2e/scenarios/plain.md')), popts({ specText: REG_SPEC })), 'regression-scenario-missing'))
check('plan runs the scenario declaring regression-of → clean', !has(lintPlan(plan(task('T-001', 'packages/x/src/a.ts', '.agents/e2e/scenarios/reload.md')), popts({ specText: REG_SPEC })), 'regression-scenario-missing'))

// ── closeout: scenario runs at HEAD vs baseline, gaps, prose reports ──────────
const BASE = 'b'.repeat(40)
const closePlan = plan(task('T-001', SESSION, '.agents/e2e/scenarios/reload.md') + task('T-002', 'packages/x/src/b.ts', '.agents/e2e/scenarios/plain.md'), 'applied')
const run = (scenario, exit, head = 'h'.repeat(40), extra = {}) => ({ task_id: 'T-001', kind: 'e2e', scenario, exit_code: exit, head_oid: head, ...extra })
const close = (receipts, extra = {}) => lintPlan(closePlan, popts({ receipts, baselineOid: BASE, ...extra }))
const unrun = close([run('.agents/e2e/scenarios/reload.md', 0)])
check('scenario with no receipt at HEAD → scenario-unrun', msg(unrun, 'scenario-unrun').includes('plain.md') && !msg(unrun, 'scenario-unrun').includes('reload.md'), unrun.errors)
check('critical scenario without a baseline run → critical-baseline-missing warning', has(unrun, 'critical-baseline-missing', 'warnings'))
const red = close([run('.agents/e2e/scenarios/reload.md', 1), run('.agents/e2e/scenarios/plain.md', 0)])
check('red at HEAD (no baseline) → scenario-red', msg(red, 'scenario-red').includes('reload.md'), red.errors)
const regression = close([run('.agents/e2e/scenarios/reload.md', 0, BASE), run('.agents/e2e/scenarios/reload.md', 1), run('.agents/e2e/scenarios/plain.md', 0)],
  { coverageGapsText: '<coverage-gaps><GAP-001><scenario>.agents/e2e/scenarios/reload.md</scenario><reason>r</reason><accepted-by>op</accepted-by></GAP-001></coverage-gaps>' })
check('baseline green, HEAD red → scenario-regression even with a GAP', has(regression, 'scenario-regression') && !has(regression, 'scenario-red'), regression.errors)
const preexisting = close([run('.agents/e2e/scenarios/reload.md', 1, BASE), run('.agents/e2e/scenarios/reload.md', 1), run('.agents/e2e/scenarios/plain.md', 0)],
  { coverageGapsText: '<coverage-gaps><GAP-001><scenario>.agents/e2e/scenarios/reload.md</scenario><reason>fails on main too</reason><accepted-by>op 2026-12-06</accepted-by></GAP-001></coverage-gaps>' })
check('red at baseline and HEAD + accepted GAP → no scenario finding', !has(preexisting, 'scenario-red') && !has(preexisting, 'scenario-regression') && !has(preexisting, 'critical-baseline-missing', 'warnings'), preexisting.errors)
const fixed = close([run('.agents/e2e/scenarios/reload.md', 1), run('.agents/e2e/scenarios/reload.md', 0), { task_id: 'T-002', kind: 'e2e', exit_code: 0 }])
const flagged = close([run('.agents/e2e/scenarios/reload.md', 0, 'c'.repeat(40), { baseline: true }), run('.agents/e2e/scenarios/reload.md', 1), run('.agents/e2e/scenarios/plain.md', 0)], { baselineOid: undefined })
check('baseline: true marks a baseline run whatever its head_oid → scenario-regression', has(flagged, 'scenario-regression') && !has(flagged, 'critical-baseline-missing', 'warnings'), flagged)
check('later pass at HEAD clears red; a task receipt without scenario counts for its scenario', !has(fixed, 'scenario-red') && !has(fixed, 'scenario-unrun'), fixed.errors)
const notClosing = lintPlan(plan(task('T-001', SESSION, '.agents/e2e/scenarios/reload.md'), 'approved'), popts({ receipts: [] }))
check('approved (not closing) plan → no run findings', !has(notClosing, 'scenario-unrun'))

const allGreen = [run('.agents/e2e/scenarios/reload.md', 0), run('.agents/e2e/scenarios/plain.md', 0)]
const gapReview = { path: 'reviews/e2e-run.md', text: '| row | PASS — no hard reload |\n| tests | 12 pass, 0 skipped |\n' }
const gapped = close(allGreen, { reviewTexts: [gapReview] })
check('evidence line "no hard reload" without a GAP → evidence-gap-unrecorded (with file:line)', msg(gapped, 'evidence-gap-unrecorded').includes('reviews/e2e-run.md:1') && !msg(gapped, 'evidence-gap-unrecorded').includes(':2'), gapped.errors)
check('recorded GAP quoting the line → clean', !has(close(allGreen, { reviewTexts: [gapReview], coverageGapsText: '<coverage-gaps><GAP-001><evidence>reviews/e2e-run.md</evidence><quote>no hard reload</quote><reason>r</reason><accepted-by>op</accepted-by></GAP-001></coverage-gaps>' }), 'evidence-gap-unrecorded'))
check('prose e2e report but no actor receipts → e2e-report-unreceipted', has(close([], { reviewTexts: [{ path: 'reviews/e2e-run.md', text: 'all PASS' }] }), 'e2e-report-unreceipted'))
check('malformed GAP → coverage-gap-record', has(close(allGreen, { coverageGapsText: '<coverage-gaps><GAP-001><evidence>reviews/x.md</evidence></GAP-001></coverage-gaps>' }), 'coverage-gap-record'))
const oldClose = lintPlan(closePlan, { ...popts({ receipts: [], reviewTexts: [gapReview] }), packageDate: '2026-12-01' })
check('grandfathered package at close: non-critical unrun and gaps are warnings, critical unrun stays an error', has(oldClose, 'scenario-unrun') && msg(oldClose, 'scenario-unrun').includes('reload.md') && !msg(oldClose, 'scenario-unrun').includes('plain.md') && has(oldClose, 'evidence-gap-unrecorded', 'warnings'), oldClose)

// ── host: packageDateOf, spec_guard_lint inputs, spec_guard_approve lint gate, metrics ─
check('packageDateOf: nearest dated segment, archive suffix allowed', packageDateOf('/r/.vvoc/specs/archive/2026-12-05-p2-2026-12-06T1301Z/plan.xml') === '2026-12-05' && packageDateOf('/r/x') === undefined)

const CORDIS = process.env.CORDIS_LIB ?? new URL('./node_modules/@deepseek-ai/cordis', import.meta.url).pathname
const { Context, Service } = await import(`file://${CORDIS}/lib/index.js`)
const plugin = await import(new URL('./lib/index.js', import.meta.url).href)
class RealFs extends Service {
  constructor(ctx) { super(ctx, 'fs') }
  async resolve(path, o = {}) {
    const absolute = path.startsWith('/') ? path : join(typeof o.cwd === 'string' ? o.cwd : process.cwd(), path)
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

const repo = mkdtempSync(join(tmpdir(), 'regression-'))
try {
  execFileSync('git', ['-C', repo, 'init', '-q'])
  const write = (path, text) => { mkdirSync(join(repo, path, '..'), { recursive: true }); writeFileSync(join(repo, path), text) }
  write('.dsh/overlays/repo-runtime.md', OVERLAY)
  write(SESSION, 'export const k = localStorage.getItem("selected-actor")\n')
  write('.agents/e2e/scenarios/reload.md', SCN('<paths>\n**/entities/session/**\n</paths>\n<critical>yes</critical>\n<lifecycle>reload, deep-link, new-tab, relogin, history</lifecycle>\n<regression-of>2026-12-05-p2</regression-of>'))
  write('.agents/e2e/scenarios/plain.md', '# plain scenario\n')
  mkdirSync(join(repo, '.vvoc/specs/archive/2026-12-05-p2-2026-12-06T1301Z'), { recursive: true })
  write('.vvoc/specs/archive/2026-12-05-p2-2026-12-06T1301Z/spec.xml', '<spec><status>applied</status><tier>formal</tier></spec>')
  const exec = { agent: { session: { header: { cwd: repo } } }, signal: new AbortController().signal }
  // First approval is strict even for a package dated before v2-since; a re-approval of an already
  // approved legacy package stays grandfathered.
  const oldPkg = '.vvoc/specs/2026-12-06-today'
  write(`${oldPkg}/spec.xml`, LEGACY)
  const firstLegacy = await tool('spec_guard_approve').execute({ path: `${repo}/${oldPkg}/spec.xml` }, exec)
  check('approve: first approval of a legacy-form spec dated before v2-since → REFUSED', firstLegacy.includes('REFUSED') && firstLegacy.includes('[spec-tier]') && firstLegacy.includes('not grandfathered'), firstLegacy)
  const legacySha = execFileSync('shasum', ['-a', '256', join(repo, oldPkg, 'spec.xml')], { encoding: 'utf8' }).split(' ')[0]
  write(`${oldPkg}/approvals.json`, JSON.stringify({ approvals: [{ artifact: 'spec.xml', sha256: legacySha }] }))
  const reapprove = await tool('spec_guard_approve').execute({ path: `${repo}/${oldPkg}/spec.xml` }, exec)
  check('approve: re-approval of an already approved legacy package → grandfathered, recorded', reapprove.includes('digest recorded'), reapprove)

  const pkg = '.vvoc/specs/2026-12-08-fix'
  // A fully clean v2 package: tier 2, one actor-proven requirement, the plan covering it.
  const HOST_SPEC = (body) => `<spec><status>approved</status><tier><level>2</level><rationale>r</rationale><signals>s</signals></tier><verify-profile>domain-feature</verify-profile><goal>g</goal><actors><ACT-USER>a user</ACT-USER></actors><requirements><REQ-001><statement>s</statement><proof>e2e</proof><observed-by><dep-ACT-USER/></observed-by><acceptance>a</acceptance></REQ-001></requirements>${body}</spec>`
  const HOST_PLAN = (tasks) => `<plan><status>approved</status><meta><verify_overlay_profile>domain-feature</verify_overlay_profile></meta><requirement-coverage><REQ-001><covered-by><dep-T-001/></covered-by></REQ-001></requirement-coverage><tasks><wave-1>${tasks}</wave-1></tasks></plan>`
  const approve = (file) => tool('spec_guard_approve').execute({ path: `${repo}/${pkg}/${file}` }, exec)
  const lint = (path = pkg) => tool('spec_guard_lint').execute({ path }, exec)

  write(`${pkg}/spec.xml`, HOST_SPEC(pathsXml(SESSION)))
  const refused = await approve('spec.xml')
  check('approve: spec with lint errors → REFUSED listing lifecycle-matrix and persisted-state', refused.includes('REFUSED') && refused.includes('[lifecycle-matrix]') && refused.includes('[persisted-state]') && refused.includes('approvals.json not modified'), refused)

  const PS_OK = '<persisted-state><PS-001><key>selected-actor</key><store>localStorage</store><format-change>no</format-change></PS-001></persisted-state>'
  write(`${pkg}/spec.xml`, HOST_SPEC(pathsXml(SESSION) + LC_ALL('.agents/e2e/scenarios/reload.md') + PS_OK))
  const approved = await approve('spec.xml')
  check('approve: clean spec → digest recorded', approved.includes('digest recorded'), approved)

  write(`${pkg}/plan.xml`, HOST_PLAN(task('T-001', SESSION, '.agents/e2e/scenarios/plain.md')))
  const planRefused = await approve('plan.xml')
  check('approve: plan missing the guarding and lifecycle scenario → REFUSED (scenario-carry, scenario-unplanned)', planRefused.includes('REFUSED') && planRefused.includes('[scenario-carry]') && planRefused.includes('[scenario-unplanned]'), planRefused)
  const linted = await lint()
  check('lint tool: same findings in package mode', linted.includes('[scenario-carry]'), linted)

  write(`${pkg}/plan.xml`, HOST_PLAN(task('T-001', SESSION, '.agents/e2e/scenarios/reload.md')))
  const planOk = await approve('plan.xml')
  check('approve: plan running the scenario → recorded and the scenario pinned', planOk.includes('plan.xml: digest recorded') && planOk.includes('scenarios pinned: 1'), planOk)

  const noGate = new Context()
  await noGate.plugin(RealFs)
  await noGate.plugin(StubTools)
  await noGate.plugin(plugin, { approveRequiresCleanLint: false })
  write(`${pkg}/spec.xml`, HOST_SPEC(pathsXml(SESSION) + '<amendments><AMD-001><date>d</date><trigger>t</trigger><reason>r</reason><changes>c</changes><spec-before>' + JSON.parse(readFileSync(join(repo, pkg, 'approvals.json'), 'utf8')).approvals.find((entry) => entry.artifact === 'spec.xml').sha256 + '</spec-before><affects>a</affects><re-review>x</re-review></AMD-001></amendments>'))
  const bypass = await noGate.tools.defs.find((d) => d.name === 'spec_guard_approve').execute({ path: `${repo}/${pkg}/spec.xml` }, exec)
  check('approveRequiresCleanLint: false → digest recorded despite lint errors', bypass.includes('digest recorded'), bypass)

  const metrics = await tool('spec_guard_metrics').execute({}, exec)
  check('metrics: escaped regression counted for the archived package', metrics.includes('escaped regressions: 1 in 1 packages') && metrics.includes('ESCAPED REGRESSIONS 1'), metrics)
  check('metrics: scenario index stats', metrics.includes('scenarios: 2, guarded 1 (50%), critical 1, regression scenarios 1'), metrics)
} finally {
  rmSync(repo, { recursive: true, force: true })
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
