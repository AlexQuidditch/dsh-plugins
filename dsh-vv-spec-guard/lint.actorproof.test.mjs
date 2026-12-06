// Actor proof (E2E-first DoD): requirement-proof, e2e-primary, e2e-scenario-coverage,
// requirement-e2e-evidence. Run after `pnpm run build`: node lint.actorproof.test.mjs
import { lintPlan, lintSpec } from './lib/lint.js'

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

const TIER = '<tier><level>2</level><rationale>r</rationale><signals>none</signals></tier><verify-profile>domain-feature</verify-profile>'
const ACTORS = '<actors><ACT-STUDENT><kind>STUDENT</kind><product>pilot-school</product><account>demo-student</account><observes>o</observes></ACT-STUDENT></actors>'
const req = (id, proof, extra = '') => `<${id}><statement>s</statement>${extra}<proof>${proof}</proof><acceptance>a</acceptance></${id}>`
const seen = (...actors) => `<observed-by>${actors.map((actor) => `<dep-${actor}/>`).join('')}</observed-by>`
const paths = (...list) => `<paths>${list.map((path, index) => `<P-00${index + 1}><path>${path}</path><role>modify</role></P-00${index + 1}>`).join('')}</paths>`
const spec = (reqs, body = '', status = 'draft') => `<spec><status>${status}</status><goal>g</goal>${TIER}${ACTORS}<requirements>${reqs}</requirements>${body}</spec>`

// ── requirement-proof ─────────────────────────────────────────────────────────
check('e2e requirement with a declared actor → fine', !has(lintSpec(spec(req('REQ-001', 'e2e', seen('ACT-STUDENT')))), 'requirement-proof'))
check('missing <proof> → error', has(lintSpec(spec('<REQ-001><statement>s</statement><acceptance>a</acceptance></REQ-001>')), 'requirement-proof'))
check('unknown proof kind → error', lintSpec(spec(req('REQ-001', 'unit'))).errors.some((e) => e.rule === 'requirement-proof' && e.message.includes('unit')))
check('e2e without <observed-by> → error', lintSpec(spec(req('REQ-001', 'e2e'))).errors.some((e) => e.rule === 'requirement-proof' && e.message.includes('observed-by')))
check('probe observed by an undeclared actor → error', lintSpec(spec(req('REQ-001', 'probe', seen('ACT-GHOST')))).errors.some((e) => e.rule === 'requirement-proof' && e.message.includes('ACT-GHOST')))
check('command without <no-actor-because> → error', lintSpec(spec(req('REQ-001', 'command'))).errors.some((e) => e.rule === 'requirement-proof' && e.message.includes('no-actor-because')))
check('command with <no-actor-because> → fine', !has(lintSpec(spec(req('REQ-001', 'command', '<no-actor-because>build isolation has no runtime observer</no-actor-because>'))), 'requirement-proof'))
check('non-ACT child of <actors> → error', has(lintSpec(`<spec><status>draft</status><goal>g</goal>${TIER}<actors><student/></actors><requirements>${req('REQ-001', 'command', '<no-actor-because>x</no-actor-because>')}</requirements></spec>`), 'requirement-proof'))
// <requirements> opts a spec into v2, so an approved spec with REQs is held to proofs; a pre-v2
// spec without requirements has nothing to prove.
check('pre-v2 approved spec without requirements → no requirement-proof', !has(lintSpec('<spec><status>approved</status><goal>g</goal><tier>formal</tier></spec>'), 'requirement-proof'))

// ── e2e-primary ───────────────────────────────────────────────────────────────
const COMMAND_ONLY = req('REQ-001', 'command', '<no-actor-because>x</no-actor-because>')
const runtimeCommandOnly = lintSpec(spec(COMMAND_ONLY, paths('packages/domains/education-platform/src/frontend/pages/a/ui.vue')))
check('runtime source proven only by commands → e2e-primary', has(runtimeCommandOnly, 'e2e-primary'), runtimeCommandOnly.errors)
check('runtime source with an e2e requirement → fine', !has(lintSpec(spec(COMMAND_ONLY + req('REQ-002', 'e2e', seen('ACT-STUDENT')), paths('packages/platform/core/src/rbac.ts'))), 'e2e-primary'))
check('test-only change proven by commands → fine', !has(lintSpec(spec(COMMAND_ONLY, paths('packages/platform/core/src/rbac.test.ts'))), 'e2e-primary'))
check('script/doc change proven by commands → fine', !has(lintSpec(spec(COMMAND_ONLY, paths('scripts/verify-overlay.sh', 'docs/a.md'))), 'e2e-primary'))

// ── plan: e2e-scenario-coverage + requirement-e2e-evidence ────────────────────
const approved = spec(req('REQ-001', 'e2e', seen('ACT-STUDENT')) + req('REQ-002', 'command', '<no-actor-because>x</no-actor-because>'), '', 'approved')
const task = (id, scenario) => `<${id}><title>t</title><acceptance><AC-001>c</AC-001></acceptance><verification><command>bun test</command>${scenario ? '<scenario>.agents/e2e/scenarios/a.md</scenario><actor>ACT-STUDENT</actor>' : ''}</verification></${id}>`
const coverage = '<requirement-coverage><REQ-001><covered-by><dep-T-001/><dep-T-002/></covered-by></REQ-001><REQ-002><covered-by><dep-T-001/></covered-by></REQ-002></requirement-coverage>'
const plan = (t2Scenario, status = 'draft') => `<plan><status>${status}</status><meta><verify_overlay_profile>domain-feature</verify_overlay_profile></meta><tasks><wave-1>${task('T-001', false)}${task('T-002', t2Scenario)}</wave-1></tasks>${coverage}</plan>`

check('a covering task names a scenario → no e2e-scenario-coverage', !has(lintPlan(plan(true), { specText: approved }), 'e2e-scenario-coverage'))
const noScenario = lintPlan(plan(false), { specText: approved })
check('no covering task names a scenario → error on REQ-001 only', noScenario.errors.some((e) => e.rule === 'e2e-scenario-coverage' && e.message.includes('REQ-001')) && !noScenario.errors.some((e) => e.rule === 'e2e-scenario-coverage' && e.message.includes('REQ-002')), noScenario.errors)

const receipts = (extra) => [{ task_id: 'T-001', command: 'bun test', exit_code: 0 }, { task_id: 'T-002', command: 'bun test', exit_code: 0 }, ...extra]
const lintClose = (extra) => lintPlan(plan(true), { specText: approved, checkReceipts: true, receipts: receipts(extra) })
check('green unit receipts only → requirement-e2e-evidence', lintClose([]).errors.some((e) => e.rule === 'requirement-e2e-evidence' && e.message.includes('REQ-001')), lintClose([]).errors)
check('failed e2e receipt → still unproven', has(lintClose([{ task_id: 'T-002', kind: 'e2e', exit_code: 1 }]), 'requirement-e2e-evidence'))
check('probe receipt does not prove an e2e requirement', has(lintClose([{ task_id: 'T-002', kind: 'probe', exit_code: 0 }]), 'requirement-e2e-evidence'))
check('passing e2e receipt of a covering task → attained', !has(lintClose([{ task_id: 'T-002', kind: 'e2e', exit_code: 0 }]), 'requirement-e2e-evidence'))
check('passing e2e receipt of a non-covering task → unproven', has(lintClose([{ task_id: 'T-009', kind: 'e2e', exit_code: 0 }]), 'requirement-e2e-evidence'))
check('draft plan without receipt check → silent', !has(lintPlan(plan(true), { specText: approved }), 'requirement-e2e-evidence'))

const probeSpec = spec(req('REQ-001', 'probe', seen('ACT-STUDENT')) + req('REQ-002', 'command', '<no-actor-because>x</no-actor-because>'), '', 'approved')
check('e2e receipt satisfies a probe requirement', !has(lintPlan(plan(true), { specText: probeSpec, checkReceipts: true, receipts: receipts([{ task_id: 'T-002', kind: 'e2e', exit_code: 0 }]) }), 'requirement-e2e-evidence'))

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
