// Regression-prevention gates (overlay <vv-quality-gates>): v2 by package date, scenario guards
// and scenario-carry, the lifecycle matrix, persisted-state declarations, regression-of, closeout
// scenario runs against the baseline, declared coverage gaps, and the lint gate of spec_guard_approve.
// Run after `pnpm run build`: node lint.regression.test.mjs
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lintPlan, lintSpec, parseCoverageGaps, parseQualityGates, parseScenarioGuards } from './lib/lint.js'
import { packageDateOf, parseReceiptsJsonl } from './lib/index.js'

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

// ── §L latest run wins ────────────────────────────────────────────────────────
const RECEIPT_PLAN = '<plan package="p"><status>applied</status><T-001><title>t</title>'
  + '<verification><command>pnpm test</command></verification></T-001></plan>'
const runs = (...receipts) => lintPlan(RECEIPT_PLAN, { receipts: receipts.map((receipt) => ({ command: 'pnpm test', ...receipt })) })
const receiptErrors = (verdict) => verdict.errors.map((error) => error.rule).filter((rule) => rule.startsWith('receipt-')).join(',')
check('receipts: red then green → clean', receiptErrors(runs({ exit_code: 1 }, { exit_code: 0 })) === '')
const regressed = runs({ exit_code: 0 }, { exit_code: 1 })
check('receipts: green then red → receipt-failed', receiptErrors(regressed) === 'receipt-failed' && msg(regressed, 'receipt-failed').includes('latest run'))
check('receipts: a red baseline after a green run is ignored', receiptErrors(runs({ exit_code: 0 }, { exit_code: 1, baseline: true })) === '')
check('receipts: a red mutation run after a green run is ignored', receiptErrors(runs({ exit_code: 0 }, { exit_code: 1, kind: 'mutation' })) === '')
check('receipts: a mutation run that stayed green does not hide a red run', receiptErrors(runs({ exit_code: 1 }, { exit_code: 0, kind: 'mutation' })) === 'receipt-failed')
check('receipts: a green baseline alone → receipt-missing', receiptErrors(runs({ exit_code: 0, baseline: true })) === 'receipt-missing')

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
const LC_ALL = (scenario) => `<lifecycle>${GATES.lifecycleVariants.map((variant) => `<LC-${variant}>${variant === 'token-expiry' ? '<excluded>no tokens in this flow</excluded><accepted-by>op</accepted-by><revisit>when the flow gains tokens</revisit>' : `<covered-by>${scenario}</covered-by>`}</LC-${variant}>`).join('')}</lifecycle>`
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

// ── gate: lifecycle exclusions need a proof or an accepted risk ───────────────
const LC_EXCL = (entry) => v2spec(pathsXml(SESSION) + `<lifecycle>${GATES.lifecycleVariants.map((variant) => `<LC-${variant}>${variant === 'token-expiry' ? entry : '<covered-by>.agents/e2e/scenarios/reload.md</covered-by>'}</LC-${variant}>`).join('')}</lifecycle>`)
const bare = lintSpec(LC_EXCL('<excluded>no tokens in this flow</excluded>'), sopts())
check('exclusion by argument only → lifecycle-exclusion-unproven', msg(bare, 'lifecycle-exclusion-unproven').includes('<LC-token-expiry>'), bare.errors)
check('exclusion with <proof> → clean', !has(lintSpec(LC_EXCL('<excluded>x</excluded><proof>packages/x/src/session.test.ts</proof>'), sopts()), 'lifecycle-exclusion-unproven'))
check('exclusion with <accepted-by> and <revisit> → clean', !has(lintSpec(LC_EXCL('<excluded>x</excluded><accepted-by>op 2026-12-06</accepted-by><revisit>when tokens rotate</revisit>'), sopts()), 'lifecycle-exclusion-unproven'))
check('<accepted-by> without <revisit> → still unproven', has(lintSpec(LC_EXCL('<excluded>x</excluded><accepted-by>op</accepted-by>'), sopts()), 'lifecycle-exclusion-unproven'))
const PROOF_SPEC = LC_EXCL('<excluded>x</excluded><proof>packages/x/src/session.test.ts::expired token</proof>').replace('<status>draft</status>', '<status>approved</status>')
check('proof test the plan never runs → lifecycle-proof-unplanned', msg(lintPlan(plan(task('T-001', SESSION, '.agents/e2e/scenarios/reload.md')), popts({ specText: PROOF_SPEC })), 'lifecycle-proof-unplanned').includes('session.test.ts'))
const proofTask = `<T-002><title>t</title><file>packages/x/src/session.ts</file><acceptance><AC-001>c</AC-001></acceptance><verification><command>bun test packages/x/src/session.test.ts</command></verification></T-002>`
check('proof test in a plan command → clean', !has(lintPlan(plan(task('T-001', SESSION, '.agents/e2e/scenarios/reload.md') + proofTask), popts({ specText: PROOF_SPEC })), 'lifecycle-proof-unplanned'))

// ── gate: vague actor in scenario steps ───────────────────────────────────────
const vague = parseScenarioGuards('v.md', '# s\n\n## Steps\n7. Cold-load each URL with the acting kind that can see it.\n8. Sign in as any actor and open /x.\n\n## Notes\n- with any account is fine here\n')
check('vague actor phrases found in steps, not in Notes', vague.vagueActor.length === 2 && vague.vagueActor.some((p) => /kind that can see it/.test(p)) && vague.vagueActor.some((p) => /as any actor/.test(p)), vague.vagueActor)
check('concrete actor → no vague phrase', parseScenarioGuards('c.md', '# s\n\n## Steps\n1. As PLATFORM Schools overseer, cold-load /organizations.\n2. Any user who is signed out lands on sign-in.\n').vagueActor.length === 0)
const VINDEX = INDEX.map((entry) => entry.path.endsWith('reload.md') ? { ...entry, vagueActor: ['with the acting kind that can see it'] } : entry.path.endsWith('billing.md') ? { ...entry, vagueActor: ['as any actor'] } : entry)
const vaguePlan = lintPlan(plan(task('T-001', SESSION, '.agents/e2e/scenarios/reload.md') + task('T-002', 'packages/x/src/b.ts', '.agents/e2e/scenarios/billing.md')), popts({ scenarioIndex: VINDEX }))
check('critical planned scenario with a vague actor → scenario-vague-actor error; non-critical → warning', msg(vaguePlan, 'scenario-vague-actor').includes('reload.md') && !msg(vaguePlan, 'scenario-vague-actor').includes('billing.md') && msg(vaguePlan, 'scenario-vague-actor', 'warnings').includes('billing.md'), vaguePlan)

// ── gates at close: regression baseline red, blind replay, run invariants ─────
const R = '.agents/e2e/scenarios/reload.md'
const P = '.agents/e2e/scenarios/plain.md'
const clean = { console_errors: 0, unexpected_http: 0 }
const regClose = (receipts) => lintPlan(closePlan, popts({ specText: REG_SPEC, receipts, baselineOid: BASE }))
const regNoBase = regClose([run(R, 0, undefined, clean), run(P, 0, undefined, clean)])
check('regression scenario without a baseline run → regression-baseline-missing', msg(regNoBase, 'regression-baseline-missing').includes('reload.md'), regNoBase.errors)
const regGreenBase = regClose([run(R, 0, BASE, clean), run(R, 0, undefined, clean), run(P, 0, undefined, clean)])
check('regression scenario green on the baseline → regression-not-reproduced', has(regGreenBase, 'regression-not-reproduced') && !has(regGreenBase, 'regression-baseline-missing'), regGreenBase.errors)
const regRedBase = regClose([run(R, 1, BASE, clean), run(R, 0, undefined, clean), run(P, 0, undefined, clean)])
check('regression scenario red on the baseline, green at HEAD → no regression-baseline finding', !has(regRedBase, 'regression-not-reproduced') && !has(regRedBase, 'regression-baseline-missing'), regRedBase.errors)
check('regression + critical own-claim scenario without a replay → scenario-replay-missing', msg(regRedBase, 'scenario-replay-missing').includes('reload.md') && !msg(regRedBase, 'scenario-replay-missing').includes('plain.md'), regRedBase.errors)
const obs = (values) => ({ ...clean, observed: values })
const replayOk = regClose([run(R, 1, BASE, clean), run(R, 0, undefined, obs({ 'C-7': '/organizations', 'A-1': 'tuple equal' })), run(R, 0, undefined, { ...obs({ 'C-7': '/organizations', 'A-1': 'tuple equal' }), replay: true }), run(P, 0, undefined, clean)])
check('matching blind replay → no replay finding', !has(replayOk, 'scenario-replay-missing') && !has(replayOk, 'scenario-replay-mismatch'), replayOk.errors)
const replayDiff = regClose([run(R, 1, BASE, clean), run(R, 0, undefined, obs({ 'C-7': '/organizations' })), run(R, 0, undefined, { ...obs({ 'C-7': '/dashboard' }), replay: true }), run(P, 0, undefined, clean)])
check('replay observed a different value → scenario-replay-mismatch naming the key', msg(replayDiff, 'scenario-replay-mismatch').includes('C-7: executor "/organizations" vs replay "/dashboard"'), replayDiff.errors)
const replayRed = regClose([run(R, 1, BASE, clean), run(R, 0, undefined, obs({ a: '1' })), run(R, 1, undefined, { ...obs({ a: '1' }), replay: true }), run(P, 0, undefined, clean)])
check('replay red while executor green → scenario-replay-mismatch (verdicts differ)', msg(replayRed, 'scenario-replay-mismatch').includes('verdicts differ'), replayRed.errors)
const replayBlind = regClose([run(R, 1, BASE, clean), run(R, 0, undefined, clean), run(R, 0, undefined, { ...clean, replay: true }), run(P, 0, undefined, clean)])
check('receipts without observed values → scenario-replay-mismatch (nothing to compare)', msg(replayBlind, 'scenario-replay-mismatch').includes('no "observed"'), replayBlind.errors)
check('non-critical own-claim scenario → no replay required', !msg(lintPlan(closePlan, popts({ specText: LC_SPEC, receipts: [run(R, 0, undefined, clean), run(P, 0, undefined, clean)], baselineOid: BASE })), 'scenario-replay-missing').includes('plain.md'))
const noCounts = close([run(R, 0), run(P, 0, undefined, clean), { task_id: 'T-002', kind: 'probe', scenario: P, exit_code: 0 }])
check('e2e run without console/network counts → e2e-receipt-incomplete (probe receipts exempt)', msg(noCounts, 'e2e-receipt-incomplete').includes('reload.md') && !msg(noCounts, 'e2e-receipt-incomplete').includes('plain.md'), noCounts.errors)
const noisy = close([run(R, 0, undefined, { console_errors: 2, unexpected_http: 0 }), run(P, 0, undefined, clean)])
check('passing e2e run with console errors and no noise_accepted → e2e-run-noise', msg(noisy, 'e2e-run-noise').includes('2 console errors'), noisy.errors)
check('noise_accepted explains it → clean', !has(close([run(R, 0, undefined, { console_errors: 2, unexpected_http: 1, noise_accepted: 'favicon 404, pre-existing on main' }), run(P, 0, undefined, clean)]), 'e2e-run-noise'))
check('failing run with errors → no e2e-run-noise (the red verdict already speaks)', !has(close([run(R, 1, undefined, { console_errors: 5, unexpected_http: 0 }), run(P, 0, undefined, clean)]), 'e2e-run-noise'))
const oldNoise = lintPlan(closePlan, { ...popts({ receipts: [run(R, 0), run(P, 0)] }), packageDate: '2026-12-01' })
check('grandfathered package: incomplete receipts are warnings', has(oldNoise, 'e2e-receipt-incomplete', 'warnings') && !has(oldNoise, 'e2e-receipt-incomplete'), oldNoise)

const parsedRun = parseReceiptsJsonl('{"kind":"e2e","scenario":"s.md","exit_code":0,"replay":true,"observed":{"C-7":"/organizations","n":3,"ok":true,"deep":{"x":1}},"console_errors":0,"unexpected_http":2,"noise_accepted":"asserted 403s"}').receipts[0]
check('receipts: replay, observed (flat values as strings), counts and noise_accepted parsed', parsedRun.replay === true && parsedRun.observed['C-7'] === '/organizations' && parsedRun.observed.n === '3' && parsedRun.observed.ok === 'true' && !('deep' in parsedRun.observed) && parsedRun.console_errors === 0 && parsedRun.unexpected_http === 2 && parsedRun.noise_accepted === 'asserted 403s', parsedRun)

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
