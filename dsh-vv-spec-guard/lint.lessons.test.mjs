// Lessons in the pipeline: lesson-ref, lesson-unreferenced (path-bound lessons), lesson-carry.
// Run after `pnpm run build`: node lint.lessons.test.mjs
import { existsSync, readFileSync } from 'node:fs'
import { lintPlan, lintSpec, parseLessonIndex } from './lib/lint.js'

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

const INDEX = parseLessonIndex(`<vvoc-lessons-index>
  <entry><slug>lesson-session-trap</slug><path>.vvoc/lessons/lesson-session-trap.xml</path><summary>s</summary><applies-when>w</applies-when>
    <applies-to-paths>
      packages/domains/*/src/frontend/entities/session/**
    </applies-to-paths></entry>
  <entry><slug>lesson-general</slug><path>.vvoc/lessons/lesson-general.xml</path><summary>s</summary><applies-when>w</applies-when></entry>
  <entry><slug>lesson-gone</slug><path>.vvoc/lessons/lesson-gone.xml</path><summary>s</summary><applies-when>w</applies-when></entry>
</vvoc-lessons-index>`).map((entry) => ({ ...entry, exists: entry.slug !== 'lesson-gone' }))

check('index parses three entries with globs', INDEX.length === 3 && INDEX[0].appliesToPaths[0] === 'packages/domains/*/src/frontend/entities/session/**', INDEX)

const SESSION = 'packages/domains/education-platform/src/frontend/entities/session/session.model.ts'
const paths = (...list) => `<paths>${list.map((path, index) => `<P-00${index + 1}><path>${path}</path><role>modify</role></P-00${index + 1}>`).join('')}</paths>`
const lessons = (...slugs) => `<lessons>${slugs.map((slug) => `<dep-${slug}/>`).join('')}</lessons>`
const spec = (body, status = 'draft') => `<spec><status>${status}</status><goal>g</goal>${body}</spec>`
const lint = (text) => lintSpec(text, { lessonIndex: INDEX })

check('known refs → clean', !has(lint(spec(lessons('lesson-general'))), 'lesson-ref'))
check('unknown slug in a draft → lesson-ref error', lint(spec(lessons('lesson-nope'))).errors.some((e) => e.rule === 'lesson-ref' && e.message.includes('lesson-nope')))
check('indexed but file missing → lesson-ref', lint(spec(lessons('lesson-gone'))).errors.some((e) => e.rule === 'lesson-ref' && e.message.includes('missing')))
check('approved spec → lesson-ref is a warning', has(lint(spec(lessons('lesson-nope'), 'approved')), 'lesson-ref', 'warnings') && !has(lint(spec(lessons('lesson-nope'), 'approved')), 'lesson-ref'))
check('non-dep child → lesson-ref', has(lint(spec('<lessons><lesson>x</lesson></lessons>')), 'lesson-ref'))
const unref = lint(spec(paths(SESSION)))
check('draft: path-bound lesson matching <paths> unreferenced → error naming the path', unref.errors.some((w) => w.rule === 'lesson-unreferenced' && w.message.includes('lesson-session-trap') && w.message.includes('session.model.ts')), unref.errors)
check('approved legacy spec: unreferenced path-bound lesson → warning only', has(lint(spec(paths(SESSION), 'approved')), 'lesson-unreferenced', 'warnings'))
check('approved spec dated on/after v2-since: unreferenced path-bound lesson → error', has(lintSpec(spec(paths(SESSION), 'approved'), { lessonIndex: INDEX, packageDate: '2026-12-08', qualityGates: { v2Since: '2026-12-07', scenarioDirs: [], lifecycleSurfaces: [], lifecycleVariants: [], persistedStateApis: [] } }), 'lesson-unreferenced'))
check('path-bound lesson referenced → no finding', !has(lint(spec(paths(SESSION) + lessons('lesson-session-trap'))), 'lesson-unreferenced') && !has(lint(spec(paths(SESSION) + lessons('lesson-session-trap'))), 'lesson-unreferenced', 'warnings'))
check('unrelated paths → no warning', !has(lint(spec(paths('packages/platform/core/src/a.ts'))), 'lesson-unreferenced', 'warnings'))
check('no index → lesson rules silent', !has(lintSpec(spec(lessons('lesson-nope'))), 'lesson-ref'))

const SPEC = spec(lessons('lesson-general'), 'approved')
const plan = (body, file = 'packages/platform/core/src/a.ts') => `<plan><status>draft</status>${body}<tasks><wave-1><T-001><title>t</title><file>${file}</file><acceptance><AC-001>c</AC-001></acceptance></T-001></wave-1></tasks></plan>`
const lintP = (text) => lintPlan(text, { specText: SPEC, lessonIndex: INDEX })
check('plan carries the spec lesson → no lesson-carry', !has(lintP(plan(lessons('lesson-general'))), 'lesson-carry', 'warnings'))
check('plan drops a spec lesson → lesson-carry', lintP(plan('')).warnings.some((w) => w.rule === 'lesson-carry' && w.message.includes('lesson-general')))
check('draft plan: task file matching a path-bound lesson → lesson-unreferenced error', has(lintP(plan(lessons('lesson-general'), SESSION)), 'lesson-unreferenced'))
check('plan unknown ref → lesson-ref error (draft)', has(lintP(plan(lessons('lesson-general', 'lesson-nope'))), 'lesson-ref'))

const LIVE = '/Users/alex_quidditch/projects/foundation/.vvoc/lessons/index.xml'
if (existsSync(LIVE)) {
  const live = parseLessonIndex(readFileSync(LIVE, 'utf8'))
  check('foundation lessons index parses', live.length >= 20, live.length)
} else {
  console.log('SKIP foundation lessons index (no checkout)')
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
