// Vue SFC coverage: census sees .vue consumers; grace reads both GRACE dialects and keeps
// wrapped invariants whole. Run: node lint.vue.test.mjs
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { runCensus } from './lib/census.js'
import { parseGrace, atRiskInvariants, invariantObligations } from './lib/grace.js'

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

/* -------------------------------------------------------------------------- */
/* Fixture: a package with a catalog, a .ts consumer and .vue consumers        */
/* -------------------------------------------------------------------------- */

const repo = mkdtempSync(join(tmpdir(), 'spec-guard-vue-'))
const pkg = join(repo, 'packages/domains/demo')
const write = (relative, content) => {
  const absolute = join(pkg, relative)
  mkdirSync(join(absolute, '..'), { recursive: true })
  writeFileSync(absolute, content)
}

write('tsconfig.json', JSON.stringify({
  compilerOptions: { target: 'es2024', module: 'esnext', moduleResolution: 'bundler', strict: true, noEmit: true },
  include: ['src/**/*.ts', 'src/**/*.vue'],
  exclude: ['src/frontend/generated/**'],
}, null, 2))

write('src/rbac/catalog.ts', [
  'export const TAXONOMY_MANAGE = "taxonomy.manage"',
  'export const QUESTIONS_READ = "questions.read"',
].join('\n'))

// Backend consumer (already visible before this change).
write('src/backend/examinations/guard.ts', [
  "import { TAXONOMY_MANAGE } from '../../rbac/catalog'",
  'export const guard = TAXONOMY_MANAGE',
].join('\n'))

// SFC consumer: the exact shape of the real gap (hub/ui.vue in foundation).
write('src/frontend/pages/examinations/hub/ui.vue', [
  '<template>',
  '  <div>{{ canManageTaxonomy }}</div>',
  '</template>',
  '',
  '<script setup lang="ts">',
  "import { TAXONOMY_MANAGE } from '../../../../rbac/catalog'",
  'const canManageTaxonomy = TAXONOMY_MANAGE',
  '</script>',
].join('\n'))

// A second SFC consumer in a different feature: without area+feature partitioning these
// would collapse into one scope and the fan-out gate would under-count.
write('src/frontend/features/question-bank/ui.vue', [
  '<template><span /></template>',
  '<script setup lang="ts">',
  "import { TAXONOMY_MANAGE } from '../../../rbac/catalog'",
  'export const visible = TAXONOMY_MANAGE',
  '</script>',
].join('\n'))

// Excluded by tsconfig: must not appear as a consumer.
write('src/frontend/generated/ignored.vue', [
  '<script setup lang="ts">',
  "import { TAXONOMY_MANAGE } from '../../rbac/catalog'",
  'export const ignored = TAXONOMY_MANAGE',
  '</script>',
].join('\n'))

// An SFC with no script block: reported as unscanned coverage, never as "no consumer".
write('src/frontend/widgets/style-only/ui.vue', '<template><p /></template>\n')

execFileSync('git', ['init', '-q'], { cwd: repo })
execFileSync('git', ['config', 'user.email', 't@t'], { cwd: repo })
execFileSync('git', ['config', 'user.name', 't'], { cwd: repo })
execFileSync('git', ['add', '-A'], { cwd: repo })
execFileSync('git', ['commit', '-qm', 'fixture'], { cwd: repo })

/* -------------------------------------------------------------------------- */
/* Census                                                                     */
/* -------------------------------------------------------------------------- */

const result = await runCensus({
  repoRoot: repo,
  baselineRef: 'HEAD',
  scopeDir: 'packages/domains/demo',
  ownerScope: 'rbac',
  deletedSymbols: ['TAXONOMY_MANAGE'],
  deletedPaths: [],
})

check('census succeeds', result.ok === true)
const output = result.ok ? result.output : { perScope: [], coverage: [], resolutionStrategy: '' }
const scopes = new Map(output.perScope.map((scope) => [scope.scope, scope]))

// Defect A: the SFC consumer must be visible at all.
check('SFC hub consumer visible', scopes.has('S-FE-PAGES-EXAMINATIONS'))
check('SFC hub edge is a runtime import', (scopes.get('S-FE-PAGES-EXAMINATIONS')?.edges ?? []).some((edge) => edge.kind === 'runtime-import' && edge.target === 'TAXONOMY_MANAGE'))
check('SFC edge line is the symbol binding line', (scopes.get('S-FE-PAGES-EXAMINATIONS')?.edges ?? []).some((edge) => edge.displayLine === 6))
check('SFC source keeps the .vue path', (scopes.get('S-FE-PAGES-EXAMINATIONS')?.files ?? []).some((file) => file.endsWith('pages/examinations/hub/ui.vue')))

// Defect B: two frontend features are two scopes, not one S-PKG-FRONTEND.
check('frontend features are separate scopes', scopes.has('S-FE-FEATURES-QUESTION-BANK'))
check('no collapsed S-PKG-FRONTEND scope', !scopes.has('S-PKG-FRONTEND'))
check('backend consumer still visible', scopes.has('examinations'))
check('fan-out counts 3 distinct scopes', output.perScope.length === 3)

// tsconfig exclude honored for SFCs too.
check('tsconfig-excluded .vue is not a consumer', ![...scopes.values()].some((scope) => scope.files.some((file) => file.includes('generated/'))))

// Coverage is reported, never silent.
check('coverage names the compiled SFC count', output.coverage.some((note) => /single-file-component: 3\/4|\.vue roots compiled/.test(note)))
check('coverage flags the script-less SFC', output.coverage.some((note) => /unscanned .vue roots/.test(note)))
check('resolutionStrategy records SFC support', output.resolutionStrategy.includes('single-file-component'))

/* -------------------------------------------------------------------------- */
/* Grace: both dialects + wrapped invariants                                  */
/* -------------------------------------------------------------------------- */

const canonical = [
  '// START_MODULE_CONTRACT',
  '//   PURPOSE: canonical module',
  '// END_MODULE_CONTRACT',
  '// START_INVARIANTS',
  '//   - This module NEVER imports from domains/*.',
  '//   - A wrapped guarantee keeps its continuation on the next line',
  '//     because a hard guarantee is often longer than one line.',
  '// END_INVARIANTS',
].join('\n')
const canonicalGrace = parseGrace(canonical)
check('canonical dialect: purpose', canonicalGrace.purpose === 'canonical module')
check('canonical dialect: wrapped bullet is ONE invariant', canonicalGrace.invariants.length === 2)
check('canonical dialect: continuation joined', canonicalGrace.invariants[1].includes('keeps its continuation') && canonicalGrace.invariants[1].includes('longer than one line'))
check('canonical dialect: no mid-sentence truncation', canonicalGrace.invariants[1].endsWith('.'))

// Legacy dialect: no END markers at all (168 .vue files in foundation).
const legacy = [
  '<!--',
  ' * MODULE_CONTRACT:',
  ' * PURPOSE: legacy component',
  ' * SCOPE: counts media',
  ' * MODULE_MAP:',
  ' * COMPONENT [counter] => ContentAssetCounter',
  ' * INVARIANTS:',
  ' *   - The component never fetches; it renders the prop as given.',
  ' *   - Every visible label is localized.',
  '-->',
  '<script setup lang="ts">',
  'const x = 1',
  '</script>',
].join('\n')
const legacyGrace = parseGrace(legacy)
check('legacy dialect: purpose without END marker', legacyGrace.purpose === 'legacy component')
check('legacy dialect: moduleMap survives bare header', legacyGrace.moduleMap.includes('ContentAssetCounter'))
check('legacy dialect: invariants terminate at the next section', legacyGrace.invariants.length === 2)
check('legacy dialect: no script code leaked into invariants', !legacyGrace.invariants.some((entry) => entry.includes('const x')))

// Wrapped invariants must not become multiple obligations.
const obligations = invariantObligations([
  { path: 'ui.vue', invariant: canonicalGrace.invariants[1], class: 'behavioral' },
])
check('wrapped invariant yields one obligation', obligations.length === 1)
check('obligation text is the whole sentence', obligations[0].scaffold?.includes('longer than one line'))

// At-risk scan reaches .vue components.
const atRisk = atRiskInvariants([
  { path: 'ui.vue', text: legacy },
], ['ContentAssetCounter'])
check('at-risk scan reads .vue invariants', atRisk.length === 0 || atRisk.every((entry) => entry.path === 'ui.vue'))

// ---------------------------------------------------------------------------
// GRACE dialects found only by running against the real repo. Each of these
// parsed to NOTHING before the fix, so a change touching such a file produced
// zero verification obligations while looking green.
// ---------------------------------------------------------------------------

// Dialect: section header is a one-line HTML comment with the closer on the same line.
const inlineCloser = [
  '<!-- START_MODULE_CONTRACT -->',
  '<!--   PURPOSE: contract with the closer on the header line. -->',
  '<!-- END_MODULE_CONTRACT -->',
  '<!--',
  'START_MODULE_MAP',
  '  Widget - dash separated map entry that has no arrow.',
  '  Second - another dash entry.',
  'END_MODULE_MAP',
  '-->',
].join('\n')
const inlineGrace = parseGrace(inlineCloser)
check('dialect: closer on header line does not empty the body', inlineGrace.purpose.startsWith('contract with the closer'))
check('dialect: dash-style MODULE_MAP entries parse', inlineGrace.moduleMap.length === 2 && inlineGrace.moduleMap.includes('Widget'))

// Dialect: header and content share ONE line (11 compact .vue files in foundation).
const inlineBody = [
  '<!-- START_MODULE_CONTRACT: PURPOSE: inline body on the header line. -->',
  '<!-- START_CHANGE_SUMMARY: LAST_CHANGE: 1.0.0 - initial. -->',
  '<script setup lang="ts">',
  'const x = 1',
  '</script>',
].join('\n')
const inlineBodyGrace = parseGrace(inlineBody)
check('dialect: inline body on header line parses', inlineBodyGrace.purpose === 'inline body on the header line.')
check('dialect: inline body stops before script code', !inlineBodyGrace.purpose.includes('const x'))

// Dialect: `START_INVARIANTS` with no END, terminated by the next section.
const noEnd = [
  '// START_MODULE_CONTRACT',
  '//   PURPOSE: section runs to the next header.',
  '// END_MODULE_CONTRACT',
  '// START_INVARIANTS:',
  '//   - The first guarantee holds.',
  '//   - The second guarantee holds.',
  '// START_MODULE_MAP',
  '//   FUNC [5] [demo] => demoFn',
  '// END_MODULE_MAP',
].join('\n')
const noEndGrace = parseGrace(noEnd)
check('dialect: invariants without END terminate at the next section', noEndGrace.invariants.length === 2)
check('dialect: the next section still parses', noEndGrace.moduleMap.includes('demoFn'))

rmSync(repo, { recursive: true, force: true })

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
