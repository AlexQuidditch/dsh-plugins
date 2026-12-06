// plan-paths-subset: every plan task <file> lies inside the approved spec <paths>.
// Run after `pnpm run build`: node lint.planpaths.test.mjs
import { lintPlan, planTaskFiles } from './lib/lint.js'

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
const finding = (verdict) => [...verdict.errors, ...verdict.warnings].find((f) => f.rule === 'plan-paths-subset')

const paths = (...list) => `<paths>${list.map((path, index) => `<P-${String(index + 1).padStart(3, '0')}><path>${path}</path><role>modify</role></P-${String(index + 1).padStart(3, '0')}>`).join('')}</paths>`
const SPEC = `<spec><status>approved</status><goal>g</goal>${paths('packages/core/src/a.ts', 'packages/core/src/routes/', 'projects/app/src/b.vue')}</spec>`
const plan = (files, status = 'draft') => `<plan><status>${status}</status><tasks><wave-1>${files.map((file, index) => `<T-00${index + 1}><title>t</title><file>${file}</file><acceptance><AC-001>c</AC-001></acceptance></T-00${index + 1}>`).join('')}</wave-1></tasks></plan>`
const lint = (files, status, specText = SPEC) => lintPlan(plan(files, status), { specText })

check('declared files → clean', !has(lint(['packages/core/src/a.ts', './projects/app/src/b.vue']), 'plan-paths-subset'))
check('file under a declared directory → clean', !has(lint(['packages/core/src/routes/x/table.ts']), 'plan-paths-subset'))
check('task directory holding declared paths → clean', !has(lint(['packages/core/src']), 'plan-paths-subset'))
check('co-located test of a declared source → clean', !has(lint(['packages/core/src/a.test.ts, packages/core/src/__tests__/a.spec.ts']), 'plan-paths-subset'))
check('pipeline artifacts are exempt', !has(lint(['.vvoc/specs/x/reviews/r.md', '.agents/e2e/scenarios/s.md', 'projects/app/.agents/e2e/scenarios/s.md', '.agents/progress/p.md', 'docs/plugin-architecture-graph.xml']), 'plan-paths-subset'))
const drift = lint(['packages/core/src/a.ts, packages/core/src/index.ts'])
check('undeclared barrel in a draft → error naming the task and file', drift.errors.some((e) => e.rule === 'plan-paths-subset' && e.message.includes('T-001: packages/core/src/index.ts')), drift.errors)
check('test of an undeclared source → error', has(lint(['packages/core/src/c.test.ts']), 'plan-paths-subset'))
check('bare file name → flagged as not repo-relative', finding(lint(['retire-owner.ts']))?.message.includes('not a repo-relative path'))
check('semicolon-separated list is split', planTaskFiles(plan(['a/x.ts; a/y.ts'])).get('T-001')?.length === 2)
check('approved plan → warning, not error', !has(lint(['scripts/verify-overlay.sh'], 'approved'), 'plan-paths-subset') && has(lint(['scripts/verify-overlay.sh'], 'approved'), 'plan-paths-subset', 'warnings'))
check('spec without <paths> → silent', finding(lint(['anything.ts'], 'draft', '<spec><status>approved</status><goal>g</goal></spec>')) === undefined)
check('no spec text → silent', finding(lintPlan(plan(['x/y.ts']))) === undefined)
const many = lint(Array.from({ length: 8 }, (_, index) => `other/f${index}.ts`))
check('long lists are truncated with a count', finding(many)?.message.includes('and 2 more'), finding(many))

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
