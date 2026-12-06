// Spec schema v2: persisted tier, REQ-NNN requirements, Tier 3 sections, final-census inputs,
// and plan requirement-coverage. Run after `pnpm run build`: node lint.specv2.test.mjs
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
const rules = (verdict, kind = 'errors') => verdict[kind].map((finding) => finding.rule)
const has = (verdict, rule, kind = 'errors') => rules(verdict, kind).includes(rule)

const tier = (level) => `<tier><level>${level}</level><rationale>why</rationale></tier>`
const req = (id, statement = 's', acceptance = 'a') => `<${id}><statement>${statement}</statement><acceptance>${acceptance}</acceptance></${id}>`
const spec = (body, status = 'draft') => `<spec><status>${status}</status><goal>g</goal>${body}</spec>`
const GOOD_REQS = `<requirements>${req('REQ-001')}${req('REQ-002')}</requirements>`

// ── tier + requirements ────────────────────────────────────────────────────────
const ok = lintSpec(spec(`${tier(2)}${GOOD_REQS}`))
check('complete tier-2 draft: no v2 errors', !['spec-tier', 'spec-requirements', 'completeness'].some((rule) => has(ok, rule)), ok.errors)

check('draft without tier → spec-tier error', has(lintSpec(spec(GOOD_REQS)), 'spec-tier'))
check('draft without requirements → spec-requirements error', has(lintSpec(spec(tier(2))), 'spec-requirements'))
check('draft without goal → completeness error', has(lintSpec(`<spec><status>draft</status>${tier(2)}${GOOD_REQS}</spec>`), 'completeness'))
check('tier level outside 1-3 → spec-tier error', has(lintSpec(spec(`<tier><level>4</level><rationale>r</rationale></tier>${GOOD_REQS}`)), 'spec-tier'))
check('tier without rationale → spec-tier error', has(lintSpec(spec(`<tier><level>2</level></tier>${GOOD_REQS}`)), 'spec-tier'))

const noAcceptance = lintSpec(spec(`${tier(2)}<requirements>${req('REQ-001', 's', '')}</requirements>`))
check('requirement without acceptance → error', noAcceptance.errors.some((e) => e.rule === 'spec-requirements' && e.message.includes('REQ-001')), noAcceptance.errors)
const renameId = lintSpec(spec(`${tier(2)}<requirements><R-001><statement>s</statement><acceptance>a</acceptance></R-001></requirements>`))
check('R-NNN requirement id → error with the REQ hint', renameId.errors.some((e) => e.rule === 'spec-requirements' && e.message.includes('REQ-NNN')), renameId.errors)

// Grandfathering: approved pre-v2 spec (no tier, no requirements) → warnings, not errors.
const legacyApproved = lintSpec(spec('', 'approved'))
check('pre-v2 approved spec: tier/requirements are warnings', has(legacyApproved, 'spec-tier', 'warnings') && has(legacyApproved, 'spec-requirements', 'warnings') && !has(legacyApproved, 'spec-tier') && !has(legacyApproved, 'spec-requirements'), legacyApproved)
// ...but an approved spec that opted into v2 (has <tier>) is held to it.
check('approved spec with <tier> but no requirements → error', has(lintSpec(spec(tier(2), 'approved')), 'spec-requirements'))
// Pre-v2 tier name form (<tier>formal</tier>, the shape of the approved foundation specs) does
// not opt the spec into v2: findings stay warnings, and the level maps from the name.
const namedFormal = lintSpec(spec('<tier>formal</tier>', 'approved'))
check('approved spec with <tier>formal</tier>: no v2 errors', namedFormal.errors.length === 0, namedFormal.errors)
check('approved spec with <tier>formal</tier>: spec-tier + tier-formal-sections warnings', has(namedFormal, 'spec-tier', 'warnings') && has(namedFormal, 'tier-formal-sections', 'warnings'), namedFormal.warnings)
check('draft spec with <tier>standard</tier> → spec-tier error', has(lintSpec(spec(`<tier>standard</tier>${GOOD_REQS}`)), 'spec-tier'))
const namedSketch = lintSpec(spec(`<tier>sketch</tier>${GOOD_REQS}<paths><P-001><path>src/a.ts</path><role>delete</role></P-001></paths>`))
check('draft <tier>sketch</tier> maps to level 1 → tier-sketch-shared-surface', has(namedSketch, 'tier-sketch-shared-surface'), namedSketch.errors)
// Legacy attribute generation is untouched.
check('legacy attribute spec: no v2 findings', !rules(lintSpec('<spec status="draft" package="p"></spec>'), 'errors').concat(rules(lintSpec('<spec status="draft" package="p"></spec>'), 'warnings')).some((rule) => rule.startsWith('spec-')))

// ── tier 1 cannot carry shared-surface or destructive changes ─────────────────
const sketchDelete = lintSpec(spec(`${tier(1)}${GOOD_REQS}<paths><P-001><path>src/a.ts</path><role>delete</role></P-001></paths>`))
check('tier 1 with a delete path → tier-sketch-shared-surface', has(sketchDelete, 'tier-sketch-shared-surface'))
const sketchShared = lintSpec(spec(`${tier(1)}${GOOD_REQS}<paths><P-001><path>pkg/src/contracts/x.ts</path><role>modify</role></P-001></paths>`))
check('tier 1 touching contracts → tier-sketch-shared-surface', has(sketchShared, 'tier-sketch-shared-surface'))
const sketchLocal = lintSpec(spec(`${tier(1)}${GOOD_REQS}<paths><P-001><path>src/a.ts</path><role>modify</role></P-001></paths>`))
check('tier 1 local modify → fine', !has(sketchLocal, 'tier-sketch-shared-surface'))

// ── tier 3 sections ───────────────────────────────────────────────────────────
const FORMAL = '<invariants><INV-001><statement>s</statement><checked-by>property test</checked-by></INV-001></invariants>'
  + '<rollback>revert</rollback>'
  + '<failure-modes><FM-001><failure>f</failure><detection>d</detection><mitigation>m</mitigation></FM-001></failure-modes>'
check('tier 3 complete → no tier-formal-sections', !has(lintSpec(spec(`${tier(3)}${GOOD_REQS}${FORMAL}`)), 'tier-formal-sections'))
const formalEmpty = lintSpec(spec(`${tier(3)}${GOOD_REQS}`))
check('tier 3 without sections → three tier-formal-sections errors', formalEmpty.errors.filter((e) => e.rule === 'tier-formal-sections').length === 3, formalEmpty.errors)
const formalMigration = lintSpec(spec(`${tier(3)}${GOOD_REQS}${FORMAL}<paths><P-001><path>pkg/src/db/migrations/0042.sql</path><role>create</role></P-001></paths>`))
check('tier 3 migration path without <migration> → error', formalMigration.errors.some((e) => e.rule === 'tier-formal-sections' && e.message.includes('<migration>')), formalMigration.errors)
const formalPartialFm = lintSpec(spec(`${tier(3)}${GOOD_REQS}${FORMAL.replace('<detection>d</detection>', '')}`))
check('FM without detection → error', formalPartialFm.errors.some((e) => e.rule === 'tier-formal-sections' && e.message.includes('<detection>')), formalPartialFm.errors)

// ── census-input-mismatch ─────────────────────────────────────────────────────
const impact = (deletedPaths) => `<impact><census><ref>abc</ref><scope-dir>pkg</scope-dir><deleted-symbols>X</deleted-symbols><deleted-paths>${deletedPaths}</deleted-paths></census></impact>`
const paths = '<paths><P-001><path>pkg/src/a.ts</path><role>delete</role></P-001><P-002><path>projects/app/src/b.ts</path><role>delete</role></P-002><P-003><path>pkg/src/c.ts</path><role>modify</role></P-003></paths>'
const census = { submodulePaths: ['projects/app'] }
const matched = lintSpec(spec(`${tier(2)}${GOOD_REQS}${paths}${impact('pkg/src/a.ts')}`), { census })
check('census inputs = delete paths (submodule path exempt) → no mismatch', !has(matched, 'census-input-mismatch') && !has(matched, 'census-input-mismatch', 'warnings'), matched)
const extra = lintSpec(spec(`${tier(2)}${GOOD_REQS}${paths}${impact('pkg/src/a.ts, pkg/src/c.ts')}`), { census })
check('census input the spec does not delete → error', extra.errors.some((e) => e.rule === 'census-input-mismatch' && e.message.includes('pkg/src/c.ts')), extra.errors)
const missing = lintSpec(spec(`${tier(2)}${GOOD_REQS}${paths}${impact('')}`), { census })
check('delete path missing from census inputs → error', missing.errors.some((e) => e.rule === 'census-input-mismatch' && e.message.includes('pkg/src/a.ts')), missing.errors)
const noHost = lintSpec(spec(`${tier(2)}${GOOD_REQS}${paths}${impact('pkg/src/a.ts')}`))
check('no host submodule data → submodule path only warns', !has(noHost, 'census-input-mismatch') && noHost.warnings.some((w) => w.rule === 'census-input-mismatch' && w.message.includes('projects/app/src/b.ts')), noHost)

// ── plan requirement-coverage ─────────────────────────────────────────────────
const specText = spec(`${tier(2)}${GOOD_REQS}`, 'approved')
const task = (id, ac = true) => `<${id}><title>t</title><acceptance>${ac ? '<AC-001>c</AC-001>' : ''}</acceptance></${id}>`
const plan = (tasks, coverage) => `<plan><status>draft</status><tasks><wave-1>${tasks}</wave-1></tasks>${coverage}</plan>`
const covered = lintPlan(plan(task('T-001') + task('T-002'), '<requirement-coverage><REQ-001><covered-by><dep-T-001/></covered-by></REQ-001><REQ-002><covered-by><dep-T-002/></covered-by></REQ-002></requirement-coverage>'), { specText })
check('every REQ covered → no requirement-coverage error', !has(covered, 'requirement-coverage'), covered.errors)
const uncovered = lintPlan(plan(task('T-001'), '<requirement-coverage><REQ-001><covered-by><dep-T-001/></covered-by></REQ-001></requirement-coverage>'), { specText })
check('REQ-002 without entry → error', uncovered.errors.some((e) => e.rule === 'requirement-coverage' && e.message.includes('REQ-002')), uncovered.errors)
const unknownTask = lintPlan(plan(task('T-001'), '<requirement-coverage><REQ-001><covered-by><dep-T-001/></covered-by></REQ-001><REQ-002><covered-by><dep-T-009/></covered-by></REQ-002></requirement-coverage>'), { specText })
check('covering task that does not exist → error', unknownTask.errors.some((e) => e.rule === 'requirement-coverage' && e.message.includes('T-009')), unknownTask.errors)
const noAc = lintPlan(plan(task('T-001') + task('T-002', false), '<requirement-coverage><REQ-001><covered-by><dep-T-001/></covered-by></REQ-001><REQ-002><covered-by><dep-T-002/></covered-by></REQ-002></requirement-coverage>'), { specText })
check('covering task without AC → error', noAc.errors.some((e) => e.rule === 'requirement-coverage' && e.message.includes('T-002')), noAc.errors)
const deferred = lintPlan(plan(task('T-001'), '<requirement-coverage><REQ-001><covered-by><dep-T-001/></covered-by></REQ-001><REQ-002><deferral-target><dep-P-NEXT/></deferral-target></REQ-002></requirement-coverage>'), { specText })
check('program deferral covers a REQ', !has(deferred, 'requirement-coverage'), deferred.errors)
const stranger = lintPlan(plan(task('T-001') + task('T-002'), '<requirement-coverage><REQ-001><covered-by><dep-T-001/></covered-by></REQ-001><REQ-002><covered-by><dep-T-002/></covered-by></REQ-002><REQ-003><covered-by><dep-T-001/></covered-by></REQ-003></requirement-coverage>'), { specText })
check('entry for a REQ the spec lacks → error', stranger.errors.some((e) => e.rule === 'requirement-coverage' && e.message.includes('REQ-003')), stranger.errors)
check('pre-v2 spec (no REQ) → requirement-coverage silent', !has(lintPlan(plan(task('T-001'), ''), { specText: spec('', 'approved') }), 'requirement-coverage'))

// ── seams: consumer contracts, implicit premises, requirement attainment ──────
const NG = '<non-goals><NG-LEGACY>old export stays removed</NG-LEGACY></non-goals>'
const premises = (body) => `<impact><implicit-premises>${body}</implicit-premises></impact>`
const ipKept = lintSpec(spec(`${tier(2)}${GOOD_REQS}${NG}${premises('<IP-001><premise>p</premise><resolved-by>REQ-001</resolved-by></IP-001><IP-002><premise>q</premise><resolved-by>NG-LEGACY</resolved-by></IP-002>')}`))
check('premises resolved by REQ and NG → no implicit-premise-resolution', !has(ipKept, 'implicit-premise-resolution'), ipKept.errors)
const ipOpen = lintSpec(spec(`${tier(2)}${GOOD_REQS}${premises('<IP-001><premise>p</premise><resolved-by></resolved-by></IP-001>')}`))
check('unresolved premise → error', has(ipOpen, 'implicit-premise-resolution'), ipOpen.errors)
const ipBadRef = lintSpec(spec(`${tier(2)}${GOOD_REQS}${premises('<IP-001><premise>p</premise><resolved-by>REQ-009</resolved-by></IP-001>')}`))
check('premise resolved by an unknown id → error', ipBadRef.errors.some((e) => e.rule === 'implicit-premise-resolution' && e.message.includes('REQ-009')), ipBadRef.errors)
const ipText = lintSpec(spec(`${tier(2)}${GOOD_REQS}${premises('<IP-001>free text</IP-001>')}`))
check('unstructured premise in a v2 spec → error', has(ipText, 'implicit-premise-resolution'), ipText.errors)
const ipLegacy = lintSpec(spec(premises('<IP-001>free text</IP-001>'), 'approved'))
check('unstructured premise in a pre-v2 approved spec → warning', has(ipLegacy, 'implicit-premise-resolution', 'warnings') && !has(ipLegacy, 'implicit-premise-resolution'), ipLegacy)

const design = (ids) => `<design><consumer-contracts>${ids.map((id) => `<${id}><consumer>c</consumer><needs>n</needs><satisfied-by>s</satisfied-by></${id}>`).join('')}</consumer-contracts></design>`
check('CC-NNN consumer contract in a v2 spec → consumer-contract-id error', lintSpec(spec(`${tier(2)}${GOOD_REQS}${design(['CC-001'])}`)).errors.some((e) => e.rule === 'consumer-contract-id' && e.message.includes('CON-NNN')))
check('CON-NNN consumer contract → no id error', !has(lintSpec(spec(`${tier(2)}${GOOD_REQS}${design(['CON-001'])}`)), 'consumer-contract-id'))

const conSpec = spec(`${tier(2)}${GOOD_REQS}${design(['CON-001', 'CON-002'])}`, 'approved')
const cc = (entries) => `<consumer-coverage>${entries}</consumer-coverage>`
const reqCov = '<requirement-coverage><REQ-001><covered-by><dep-T-001/></covered-by></REQ-001><REQ-002><covered-by><dep-T-002/></covered-by></REQ-002></requirement-coverage>'
const conCovered = lintPlan(plan(task('T-001') + task('T-002'), reqCov + cc('<CC-001><scope>a</scope><contract>CON-001</contract><covered-by><dep-T-001/></covered-by></CC-001><CC-002><scope>b</scope><contract>CON-002</contract><covered-by><dep-T-002/></covered-by></CC-002>')), { specText: conSpec })
check('every CON named by a CC entry → no consumer-contract-coverage', !has(conCovered, 'consumer-contract-coverage'), conCovered.errors)
const conMissing = lintPlan(plan(task('T-001') + task('T-002'), reqCov + cc('<CC-001><scope>a</scope><contract>CON-001</contract><covered-by><dep-T-001/></covered-by></CC-001>')), { specText: conSpec })
check('CON-002 not named → error', conMissing.errors.some((e) => e.rule === 'consumer-contract-coverage' && e.message.includes('CON-002')), conMissing.errors)
const conUnknown = lintPlan(plan(task('T-001') + task('T-002'), reqCov + cc('<CC-001><scope>a</scope><contract>CON-001</contract><contract>CON-002</contract><contract>CON-007</contract><covered-by><dep-T-001/></covered-by></CC-001>')), { specText: conSpec })
check('CC entry naming an unknown CON → error', conUnknown.errors.some((e) => e.rule === 'consumer-contract-coverage' && e.message.includes('CON-007')), conUnknown.errors)

const attained = lintPlan(plan(task('T-001') + task('T-002'), reqCov), { specText, checkReceipts: true, receipts: [{ task_id: 'T-001', ac_id: 'AC-001', command: 'x', exit_code: 0 }, { task_id: 'T-002', command: 'y', exit_code: 0 }] })
check('every covering task has an exit-0 receipt → no requirement-attainment', !has(attained, 'requirement-attainment'), attained.errors)
const unproven = lintPlan(plan(task('T-001') + task('T-002'), reqCov), { specText, checkReceipts: true, receipts: [{ task_id: 'T-001', command: 'x', exit_code: 0 }, { task_id: 'T-002', command: 'y', exit_code: 1 }] })
check('covering task with only a failed receipt → error', unproven.errors.some((e) => e.rule === 'requirement-attainment' && e.message.includes('REQ-002') && e.message.includes('T-002')), unproven.errors)
const noReceipt = lintPlan(plan(task('T-001') + task('T-002'), reqCov), { specText, checkReceipts: true, receipts: [{ task_id: 'T-001', command: 'x', exit_code: 0 }] })
check('covering task without receipts → error', noReceipt.errors.some((e) => e.rule === 'requirement-attainment' && e.message.includes('T-002')), noReceipt.errors)
check('draft plan without receipt check → requirement-attainment silent', !has(lintPlan(plan(task('T-001') + task('T-002'), reqCov), { specText }), 'requirement-attainment'))

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
