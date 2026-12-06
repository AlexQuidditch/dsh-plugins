// GRACE structural audit + baseline ratchet. Run: node lint.graceaudit.test.mjs
//
// Each rule asserts one promise from .agents/shared/grace-markup-spec.md. The corpus audit
// found every one of these violated somewhere, so the tests pin the DETECTION, and the
// ratchet tests pin that existing debt does not fail while a new violation does.
import { auditGraceFile, applyGraceBaseline, graceBaselineFromAudits, serializeGraceBaseline, parseGraceBaseline, isLegacyGraceDialect, normalizeLegacyGraceHeader, parseGrace } from './lib/grace.js'

let pass = 0
let fail = 0
const check = (name, condition) => {
  if (condition) {
    pass += 1
    console.log('OK  ', name)
  } else {
    fail += 1
    console.log('FAIL', name)
  }
}
const rules = (result) => result.findings.map((finding) => finding.rule)

/* -------------------------------------------------------------------------- */
/* unpaired-marker                                                            */
/* -------------------------------------------------------------------------- */

const unmatchedContract = [
  '// START_MODULE_CONTRACT',
  '//   PURPOSE: demo',
  '// END_MODULE_CONTRACT',
  '// START_CONTRACT: alpha',
  '//   COMPLEXITY_SCORE: 4',
  '// END_CONTRACT: alpha',
  '// START_CONTRACT: beta',
  '//   COMPLEXITY_SCORE: 4',
].join('\n')
const unmatchedResult = auditGraceFile('m.ts', unmatchedContract)
check('unpaired START_CONTRACT detected', rules(unmatchedResult).includes('unpaired-marker'))
check('unpaired finding names the symbol', unmatchedResult.findings.some((finding) => finding.symbol === 'beta'))
check('unpaired finding is an error', unmatchedResult.findings.filter((f) => f.rule === 'unpaired-marker').every((f) => f.severity === 'error'))

const orphanEnd = [
  '// START_MODULE_CONTRACT',
  '//   PURPOSE: demo',
  '// END_MODULE_CONTRACT',
  '// END_FUNCTION_ghost',
].join('\n')
check('orphan END_FUNCTION detected', auditGraceFile('m.ts', orphanEnd).findings.some((finding) => finding.rule === 'unpaired-marker' && finding.symbol === 'ghost'))

const paired = [
  '// START_MODULE_CONTRACT',
  '//   PURPOSE: demo',
  '// END_MODULE_CONTRACT',
  '// START_CONTRACT: alpha',
  '//   COMPLEXITY_SCORE: 4',
  '// END_CONTRACT: alpha',
  '// START_FUNCTION_alpha',
  '// END_FUNCTION_alpha',
  '// START_BLOCK_A',
  '// END_BLOCK_A',
].join('\n')
check('paired markers produce no unpaired finding', !rules(auditGraceFile('m.ts', paired)).includes('unpaired-marker'))

/* -------------------------------------------------------------------------- */
/* module-map drift / missing                                                 */
/* -------------------------------------------------------------------------- */

const mapDrift = [
  '// START_MODULE_CONTRACT',
  '//   PURPOSE: demo',
  '// END_MODULE_CONTRACT',
  '// START_MODULE_MAP',
  '//   FUNC [5] [gone] => removedSymbol',
  '//   FUNC [5] [kept] => keptSymbol',
  '// END_MODULE_MAP',
  'export function keptSymbol() {}',
].join('\n')
const driftResult = auditGraceFile('m.ts', mapDrift, ['keptSymbol'])
check('module-map-drift for a vanished symbol', driftResult.findings.some((finding) => finding.rule === 'module-map-drift' && finding.symbol === 'removedSymbol'))
check('no drift for a live symbol', !driftResult.findings.some((finding) => finding.symbol === 'keptSymbol'))

// A map legitimately lists non-exported internal symbols: they must NOT be drift.
const internalListed = mapDrift.replace('removedSymbol', 'keptSymbol').replace('export function keptSymbol', 'function internalHelper() {}\nexport function keptSymbol')
check('internal (non-exported) mapped name is not drift', !auditGraceFile('m.ts', internalListed, ['keptSymbol']).findings.some((f) => f.rule === 'module-map-drift'))

const noMap = [
  '// START_MODULE_CONTRACT',
  '//   PURPOSE: demo',
  '// END_MODULE_CONTRACT',
  'export function a() {}',
].join('\n')
check('module-map-missing when exports exist but no map', rules(auditGraceFile('m.ts', noMap, ['a'])).includes('module-map-missing'))

/* -------------------------------------------------------------------------- */
/* complexity                                                                 */
/* -------------------------------------------------------------------------- */

const highScoreNoBlocks = [
  '// START_MODULE_CONTRACT',
  '//   PURPOSE: demo',
  '// END_MODULE_CONTRACT',
  '// START_CONTRACT: heavy',
  '//   COMPLEXITY_SCORE: 9',
  '// END_CONTRACT: heavy',
  '// START_FUNCTION_heavy',
  '// END_FUNCTION_heavy',
].join('\n')
check('complexity-blocks when score>7 and no blocks', rules(auditGraceFile('m.ts', highScoreNoBlocks)).includes('complexity-blocks'))
const highScoreWithBlocks = `${highScoreNoBlocks}\n// START_BLOCK_A\n// END_BLOCK_A`
check('no complexity-blocks once blocks exist', !rules(auditGraceFile('m.ts', highScoreWithBlocks)).includes('complexity-blocks'))

// The spec ties blocks to THE FUNCTION body ("put the function body into blocks"). A block
// elsewhere in the same file must not satisfy a high-score function, and both marker
// spellings (`START_BLOCK_<NAME>` / `START_BLOCK: <desc>`) count as segmentation.
const scopedHigh = [
  '// START_MODULE_CONTRACT:',
  '//   PURPOSE: demo',
  '// END_MODULE_CONTRACT',
  '// START_FUNCTION_heavy',
  '// START_CONTRACT: heavy',
  '//   COMPLEXITY_SCORE: 9',
  '// END_CONTRACT: heavy',
  'export function heavy() {',
  '  return 1',
  '}',
  '// END_FUNCTION_heavy',
  '// START_BLOCK_ELSEWHERE',
  '// END_BLOCK_ELSEWHERE',
].join('\n')
check('a block elsewhere in the file does not satisfy the function-scoped block rule', rules(auditGraceFile('m.ts', scopedHigh)).includes('complexity-blocks'))

const scopedHighWithBlock = scopedHigh.replace('  return 1', '  // START_BLOCK_BODY\n  const value = 1\n  // END_BLOCK_BODY\n  return value')
check('a block inside the function body satisfies the block rule', !rules(auditGraceFile('m.ts', scopedHighWithBlock)).includes('complexity-blocks'))

const scopedHighWithColonBlock = scopedHigh.replace('  return 1', '  // START_BLOCK: body segmentation\n  const value = 1\n  // END_BLOCK: body segmentation\n  return value')
check('the colon block spelling also satisfies the block rule', !rules(auditGraceFile('m.ts', scopedHighWithColonBlock)).includes('complexity-blocks'))

const noScore = [
  '// START_MODULE_CONTRACT',
  '//   PURPOSE: demo',
  '// END_MODULE_CONTRACT',
  '// START_CONTRACT: quiet',
  '//   PURPOSE: no score here',
  '// END_CONTRACT: quiet',
  '// START_FUNCTION_quiet',
  '// END_FUNCTION_quiet',
].join('\n')
check('complexity-missing when a function contract omits the score', rules(auditGraceFile('m.ts', noScore)).includes('complexity-missing'))

// A non-function (class) contract does not need COMPLEXITY_SCORE.
const classContract = [
  '// START_MODULE_CONTRACT',
  '//   PURPOSE: demo',
  '// END_MODULE_CONTRACT',
  '// START_CONTRACT: Svc',
  '//   PURPOSE: a class',
  '// END_CONTRACT: Svc',
  'export class Svc {}',
].join('\n')
check('class contract does not require COMPLEXITY_SCORE', !rules(auditGraceFile('m.ts', classContract)).includes('complexity-missing'))

/* -------------------------------------------------------------------------- */
/* use-case shape                                                             */
/* -------------------------------------------------------------------------- */

const goodCases = [
  '// START_MODULE_CONTRACT',
  '//   PURPOSE: demo',
  '// END_MODULE_CONTRACT',
  '// START_USE_CASES',
  '//   - list: Teacher -> OpenList -> SeeStudents',
  '// END_USE_CASES',
].join('\n')
check('AAG use case is accepted', !rules(auditGraceFile('m.ts', goodCases)).includes('use-case-shape'))

const badCases = [
  '// START_MODULE_CONTRACT',
  '//   PURPOSE: demo',
  '// END_MODULE_CONTRACT',
  '// START_USE_CASES',
  '//   - list: opens the list and shows students',
  '// END_USE_CASES',
].join('\n')
check('non-AAG use case is flagged', rules(auditGraceFile('m.ts', badCases)).includes('use-case-shape'))
check('non-AAG use case is exempt in tests', !rules(auditGraceFile('src/__tests__/x.test.ts', badCases)).includes('use-case-shape'))

/* -------------------------------------------------------------------------- */
/* multi-rule invariant                                                       */
/* -------------------------------------------------------------------------- */

const bundled = [
  '// START_MODULE_CONTRACT',
  '//   PURPOSE: demo',
  '// END_MODULE_CONTRACT',
  '// START_INVARIANTS',
  `//   - ${'First guarantee holds. '.repeat(6)}Second guarantee holds. ${'Third guarantee holds. '.repeat(6)}Fourth guarantee holds. ${'Padding to exceed the threshold. '.repeat(4)}`,
  '// END_INVARIANTS',
].join('\n')
check('bundled multi-sentence invariant flagged', rules(auditGraceFile('m.ts', bundled)).includes('invariant-multi-rule'))
const singleRule = [
  '// START_MODULE_CONTRACT',
  '//   PURPOSE: demo',
  '// END_MODULE_CONTRACT',
  '// START_INVARIANTS',
  '//   - This module NEVER imports from domains/*.',
  '// END_INVARIANTS',
].join('\n')
check('single-sentence invariant not flagged', !rules(auditGraceFile('m.ts', singleRule)).includes('invariant-multi-rule'))

/* -------------------------------------------------------------------------- */
/* baseline ratchet                                                           */
/* -------------------------------------------------------------------------- */

const result = auditGraceFile('src/m.ts', unmatchedContract)
const empty = { files: {} }
const first = applyGraceBaseline(result, empty, 'src/m.ts')
check('without a baseline every finding is a regression', first.regressions.length === result.findings.length)
check('a regression is never auto-accepted', first.baseline.files['src/m.ts'] === undefined)

// Accepting today's debt is a separate, explicit act.
const accepted = graceBaselineFromAudits([result])
check('accept mode records the keys', (accepted.files['src/m.ts'] ?? []).length === result.findings.length)

const second = applyGraceBaseline(result, accepted, 'src/m.ts')
check('with the baseline nothing is a regression', second.regressions.length === 0)
check('existing debt is reported as accepted', second.accepted.length === result.findings.length)

// A NEW violation in a baselined file must still fail.
const worse = auditGraceFile('src/m.ts', `${unmatchedContract}\n// START_BLOCK_Z`)
const third = applyGraceBaseline(worse, accepted, 'src/m.ts')
check('a new violation in a baselined file is a regression', third.regressions.length === 1 && third.regressions[0].symbol === 'Z')

// Fixing debt prunes the baseline (ratchet only tightens).
const fixedResult = auditGraceFile('src/m.ts', paired)
const fourth = applyGraceBaseline(fixedResult, accepted, 'src/m.ts')
check('fixed file drops out of the baseline', fourth.baseline.files['src/m.ts'] === undefined)

// Serialization is deterministic and round-trips.
const serialA = serializeGraceBaseline({ files: { 'b.ts': ['z', 'a'], 'a.ts': ['m'] } })
const serialB = serializeGraceBaseline({ files: { 'a.ts': ['m'], 'b.ts': ['a', 'z'] } })
check('baseline serialization is key/order stable', serialA === serialB)
check('baseline round-trips', parseGraceBaseline(serialA).files['b.ts'].join(',') === 'a,z')
check('malformed baseline degrades to empty', Object.keys(parseGraceBaseline('not json').files).length === 0)

// A file without GRACE produces no findings at all.
check('file without GRACE has no findings', auditGraceFile('plain.ts', 'export const x = 1').findings.length === 0)

/* -------------------------------------------------------------------------- */
/* legacy dialect: detect + normalize-on-touch                                */
/* -------------------------------------------------------------------------- */

const legacyVue = [
  '<!--',
  '/**',
  ' * MODULE_CONTRACT:',
  ' * PURPOSE: legacy component.',
  ' * SCOPE: counts media.',
  ' * MODULE_MAP:',
  ' * COMPONENT [counter] => ContentAssetCounter',
  ' * KEY_USE_CASES:',
  ' * - ContentAssetCounter: User -> View -> Count',
  ' */',
  '-->',
  '<script setup lang="ts">',
  'const x = 1',
  '</script>',
].join('\n')
check('legacy dialect detected', isLegacyGraceDialect(legacyVue))
check('canonical dialect is not flagged legacy', !isLegacyGraceDialect('// START_MODULE_CONTRACT\n// END_MODULE_CONTRACT'))

const normalized = normalizeLegacyGraceHeader(legacyVue)
check('normalizer reports a change', normalized.changed)
check('normalizer adds START_/END_ markers', normalized.text.includes('START_MODULE_CONTRACT') && normalized.text.includes('END_MODULE_CONTRACT'))
check('normalizer adds a map close', normalized.text.includes('START_MODULE_MAP') && normalized.text.includes('END_MODULE_MAP'))
check('normalizer keeps the script untouched', normalized.text.includes('const x = 1') && normalized.text.endsWith('</script>'))
check('normalizer does not swallow KEY_USE_CASES into the map', /END_MODULE_MAP[\s\S]*KEY_USE_CASES:/.test(normalized.text))
check('normalizer preserves content', parseGrace(normalized.text).purpose === 'legacy component.')
check('normalizer is idempotent', normalizeLegacyGraceHeader(normalized.text).changed === false)
check('normalizer leaves canonical files alone', normalizeLegacyGraceHeader(paired).changed === false)

// The write guard: a rewrite may ENRICH the parsed set (a trailing map entry brought back into
// its section) but must never DROP content. This is the condition that decides whether a real
// source file is written, so both directions are pinned.
const enrichable = [
  '/**',
  ' * MODULE_CONTRACT:',
  ' * PURPOSE: enrichable component.',
  ' * MODULE_MAP:',
  ' * COMPONENT [c] => Widget',
  ' * COMPUTED [n] => count',
  ' */',
].join('\n')
const enriched = normalizeLegacyGraceHeader(enrichable)
const beforeSet = parseGrace(enrichable).moduleMap
const afterSet = parseGrace(enriched.text).moduleMap
check('normalizer preserves every mapped name', beforeSet.every((name) => afterSet.includes(name)))
check('normalizer never drops invariants', parseGrace(enriched.text).invariants.length >= parseGrace(enrichable).invariants.length)
check('normalizer keeps purpose intact', parseGrace(enriched.text).purpose === 'enrichable component.')


/* -------------------------------------------------------------------------- */
/* declarations vs prose mentions (the false-positive regression)            */
/* -------------------------------------------------------------------------- */

// A CHANGE_SUMMARY routinely NAMES a marker token in running prose. The old detector
// searched the whole text, so this file — whose real block is perfectly paired — reported
// ARCHIVE_GUARD as an unpaired START_BLOCK. That is the false positive this rule now pins.
const proseMention = [
  '// START_MODULE_CONTRACT:',
  '//   PURPOSE: demo',
  '// END_MODULE_CONTRACT',
  '// START_CHANGE_SUMMARY:',
  '//   LAST_CHANGE: [v2.6.0 — the archiveNode START_BLOCK_ARCHIVE_GUARD third arm was narrowed]',
  '// END_CHANGE_SUMMARY',
  'export function demo() {',
  '  // START_BLOCK_ARCHIVE_GUARD: [one probe, three arms]',
  '  const guard = 1',
  '  // END_BLOCK_ARCHIVE_GUARD',
  '}',
].join('\n')
const proseResult = auditGraceFile('m.ts', proseMention)
check('a prose START mention is not a declaration', !rules(proseResult).includes('unpaired-marker'))

const endMention = proseMention.replace('the archiveNode START_BLOCK_ARCHIVE_GUARD third arm', 'the removed END_BLOCK_GHOST arm')
check('a prose END mention is not an orphan close', !auditGraceFile('m.ts', endMention).findings.some((f) => f.rule === 'unpaired-marker' && f.symbol === 'GHOST'))

// Mid-line prose with prose AFTER the token is a mention even in a comment line.
const trailingProse = proseMention.replace('  // START_BLOCK_ARCHIVE_GUARD: [one probe, three arms]', '  // START_BLOCK_ARCHIVE_GUARD is described in prose here')
const trailingProseResult = auditGraceFile('m.ts', trailingProse)
check('a marker followed by prose is a mention', !trailingProseResult.findings.some((f) => f.rule === 'unpaired-marker' && f.symbol === 'ARCHIVE_GUARD' && f.key.endsWith('|open')))
check('the real END of that name is then an orphan close', trailingProseResult.findings.some((f) => f.rule === 'unpaired-marker' && f.symbol === 'ARCHIVE_GUARD' && f.key.endsWith('|close')))

/* -------------------------------------------------------------------------- */
/* name-less closes and colon-form dialects                                  */
/* -------------------------------------------------------------------------- */

const namedStartBareEnd = [
  '// START_MODULE_CONTRACT:',
  '//   PURPOSE: demo',
  '// END_MODULE_CONTRACT',
  '// START_FUNCTION_resolvedActor',
  '// START_CONTRACT: resolvedActor',
  '//   PURPOSE: actor',
  '// END_CONTRACT',
  'export function resolvedActor() {}',
  '// END_FUNCTION_resolvedActor',
].join('\n')
check('name-less END_CONTRACT closes the nearest open START_CONTRACT', !rules(auditGraceFile('m.ts', namedStartBareEnd)).includes('unpaired-marker'))

// The symmetric dialect: a name-less START closed by a named END (actor-owner.ts, mastra tools).
const bareStartNamedEnd = [
  '// START_MODULE_CONTRACT:',
  '//   PURPOSE: demo',
  '// END_MODULE_CONTRACT',
  '// START_CONTRACT:',
  '//   PURPOSE: owner',
  '// END_CONTRACT: actorOwner',
  'export function actorOwner() {}',
].join('\n')
check('named END_CONTRACT closes the nearest name-less START_CONTRACT', !rules(auditGraceFile('m.ts', bareStartNamedEnd)).includes('unpaired-marker'))

// A named close must NOT consume an unrelated named open to "balance" the file.
const wrongNamedClose = [
  '// START_MODULE_CONTRACT:',
  '//   PURPOSE: demo',
  '// END_MODULE_CONTRACT',
  '// START_CONTRACT: alpha',
  '// END_CONTRACT: beta',
].join('\n')
const wrongNamedResult = auditGraceFile('m.ts', wrongNamedClose)
check('a wrong named close leaves the real START open', wrongNamedResult.findings.some((f) => f.symbol === 'alpha' && f.key.endsWith('|open')))
check('a wrong named close is itself an orphan close', wrongNamedResult.findings.some((f) => f.symbol === 'beta' && f.key.endsWith('|close')))

// Colon forms used by the .vue SFCs and the dialog suites.
const colonForm = [
  '// START_MODULE_CONTRACT:',
  '//   PURPOSE: demo',
  '// END_MODULE_CONTRACT',
  '// START_BLOCK: WIDGET_STATE',
  'const state = 1',
  '// END_BLOCK: WIDGET_STATE',
  '// START_FUNCTION_openingTag',
  '// START_CONTRACT: openingTag',
  '//   PURPOSE: tag',
  '// END_CONTRACT: openingTag',
  'function openingTag() {}',
  '// END_FUNCTION: openingTag',
].join('\n')
check('colon-form block and function closes pair with their starts', !rules(auditGraceFile('m.ts', colonForm)).includes('unpaired-marker'))

// A description-only colon block is anonymous; two of them pair positionally.
const descriptionBlocks = [
  '// START_MODULE_CONTRACT:',
  '//   PURPOSE: demo',
  '// END_MODULE_CONTRACT',
  '<!-- START_BLOCK: Inactive student blocked state -->',
  '<div />',
  '<!-- END_BLOCK: Inactive student blocked state -->',
].join('\n')
check('description-only colon blocks pair', !rules(auditGraceFile('m.ts', descriptionBlocks)).includes('unpaired-marker'))

// Canonical block markers inside an HTML comment (`<!-- START_X -->`).
const htmlCommentMarkers = [
  '<!-- START_MODULE_CONTRACT:',
  '  PURPOSE: demo',
  'END_MODULE_CONTRACT -->',
  '<!-- START_BLOCK_RENDER_EDITOR_STATE -->',
  '<div />',
  '<!-- END_BLOCK_RENDER_EDITOR_STATE -->',
].join('\n')
check('HTML-comment markers are declarations', !rules(auditGraceFile('m.vue', htmlCommentMarkers)).includes('unpaired-marker'))

/* -------------------------------------------------------------------------- */
/* complexity-missing key carries the declaring context                       */
/* -------------------------------------------------------------------------- */

const twoSameNamedMethods = [
  '// START_MODULE_CONTRACT:',
  '//   PURPOSE: demo',
  '// END_MODULE_CONTRACT',
  'export class AbilityResolver {',
  '  // START_FUNCTION_onModuleInit',
  '  // START_CONTRACT: onModuleInit',
  '  //   PURPOSE: first owner',
  '  // END_CONTRACT: onModuleInit',
  '  onModuleInit() {}',
  '  // END_FUNCTION_onModuleInit',
  '}',
  'export class PlatformOwnerResolver {',
  '  // START_FUNCTION_onModuleInit',
  '  // START_CONTRACT: onModuleInit',
  '  //   PURPOSE: second owner',
  '  // END_CONTRACT: onModuleInit',
  '  onModuleInit() {}',
  '  // END_FUNCTION_onModuleInit',
  '}',
].join('\n')
const sameNameFindings = auditGraceFile('m.ts', twoSameNamedMethods).findings.filter((f) => f.rule === 'complexity-missing')
check('two same-named methods produce two findings', sameNameFindings.length === 2)
check('same-named methods have distinct keys', new Set(sameNameFindings.map((f) => f.key)).size === 2)
check('keys name the owning class', sameNameFindings.some((f) => f.key === 'complexity-missing|AbilityResolver#onModuleInit') && sameNameFindings.some((f) => f.key === 'complexity-missing|PlatformOwnerResolver#onModuleInit'))

// The ratchet must fail when a THIRD same-named method appears: the collapsed key used to
// accept it silently because `complexity-missing|onModuleInit` was already recorded.
const sameNamesBaselined = graceBaselineFromAudits([auditGraceFile('m.ts', twoSameNamedMethods)])
const thirdClass = twoSameNamedMethods.replace('</selected>', '') + [
  'export class ThirdResolver {',
  '  // START_FUNCTION_onModuleInit',
  '  // START_CONTRACT: onModuleInit',
  '  //   PURPOSE: third owner',
  '  // END_CONTRACT: onModuleInit',
  '  onModuleInit() {}',
  '  // END_FUNCTION_onModuleInit',
  '}',
].join('\n')
const thirdResult = applyGraceBaseline(auditGraceFile('m.ts', thirdClass), sameNamesBaselined, 'm.ts')
check('a new same-named method is a regression', thirdResult.regressions.length === 1 && thirdResult.regressions[0].key === 'complexity-missing|ThirdResolver#onModuleInit')

/* -------------------------------------------------------------------------- */
/* baseline format v2                                                         */
/* -------------------------------------------------------------------------- */

check('baseline serialization writes format v2', JSON.parse(serializeGraceBaseline({ version: 2, files: {} })).version === 2)
check('a v1 baseline parses as stale', parseGraceBaseline(JSON.stringify({ version: 1, files: { 'a.ts': ['x'] } })).version === 1)
check('a v2 baseline round-trips its version', parseGraceBaseline(serializeGraceBaseline({ version: 2, files: {} })).version === 2)
const promoted = applyGraceBaseline(result, { version: 1, files: {} }, 'src/m.ts')
check('apply promotes a v1 baseline to v2', promoted.baseline.version === 2)


/* -------------------------------------------------------------------------- */
/* COMPLEXITY_SCORE spellings                                                 */
/* -------------------------------------------------------------------------- */

// Both spellings exist in the corpus: the template writes a bare number, the legacy
// headers wrap it in brackets (`COMPLEXITY_SCORE: [3]`). Reading only the bare number
// made every bracketed score invisible and reported the contract as score-less.
const bracketedScore = [
  '// START_MODULE_CONTRACT:',
  '//   PURPOSE: demo',
  '// END_MODULE_CONTRACT',
  '// START_FUNCTION_bracketed',
  '// START_CONTRACT: bracketed',
  '//   COMPLEXITY_SCORE: [3]',
  '// END_CONTRACT: bracketed',
  'function bracketed() {}',
  '// END_FUNCTION_bracketed',
].join('\n')
check('a bracketed COMPLEXITY_SCORE is recognised', !rules(auditGraceFile('m.ts', bracketedScore)).includes('complexity-missing'))

const bracketedHigh = bracketedScore.replace('COMPLEXITY_SCORE: [3]', 'COMPLEXITY_SCORE: [8]')
check('a bracketed high score still requires blocks', rules(auditGraceFile('m.ts', bracketedHigh)).includes('complexity-blocks'))

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
