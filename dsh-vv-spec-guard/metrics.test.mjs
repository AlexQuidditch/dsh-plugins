// spec_guard_metrics: package metrics derived from package artifacts (metrics.ts) and the host tool.
// Run after `pnpm run build`: node metrics.test.mjs
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { computePackageMetrics, receiptCategory, renderMetrics, summarizeMetrics } from './lib/metrics.js'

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

// ── receiptCategory ───────────────────────────────────────────────────────────
const cat = (command, extra = {}) => receiptCategory({ command, exit_code: 0, ...extra })
check('kind e2e / probe wins over the command', cat('bun test x', { kind: 'e2e' }) === 'e2e' && cat('curl', { kind: 'PROBE' }) === 'probe')
check('verify-overlay → overlay', cat('bash scripts/verify-overlay.sh migration') === 'overlay')
check('test runners → test', ['bun test src/a.test.ts', 'pnpm vitest run', 'npx jest', 'pnpm run test', 'npm test', 'pnpm test:unit'].every((c) => cat(c) === 'test'))
check('typecheck → typecheck', ['pnpm typecheck', 'vue-tsc --noEmit', 'tsc -p .'].every((c) => cat(c) === 'typecheck'))
check('lint → lint', ['pnpm lint', 'eslint src', 'biome check'].every((c) => cat(c) === 'lint'))
check('build → build', cat('pnpm build') === 'build')
check('anything else → other', cat('git diff --exit-code') === 'other' && cat(undefined) === 'other')
check('ac_id participates in classification', receiptCategory({ ac_id: 'AC-001 typecheck', exit_code: 1 }) === 'typecheck')

// ── computePackageMetrics ─────────────────────────────────────────────────────
const SPEC = '<spec><status>approved</status><tier><level>3</level><rationale>r</rationale><signals>s</signals></tier><verify-profile>migration</verify-profile>'
  + '<requirements><REQ-001><proof>e2e</proof></REQ-001><REQ-002><proof>command</proof></REQ-002><REQ-003><proof>probe</proof></REQ-003></requirements>'
  + '<impact><decomposition>single</decomposition><fanout><consumer-scopes>3</consumer-scopes></fanout></impact>'
  + '<amendments><AMD-001><trigger>t</trigger></AMD-001></amendments></spec>'
const PLAN = '<plan><status>approved</status><tasks><wave-1><T-001><title>t</title></T-001><T-002><title>t</title></T-002></wave-1><wave-2><T-003><title>t</title></T-003></wave-2></tasks></plan>'
const ADDENDUM = '<impact-addendum><ADD-001><authority>safe_auto</authority></ADD-001><ADD-002><authority>gated_auto (user)</authority></ADD-002><ADD-003><authority>unknown</authority></ADD-003></impact-addendum>'
const GRANTS = '# grants\nGRANT-1 widen T-002\n  GRANT-2 more\nAMEND-GRANT T-003 x\nnot a GRANT-3 line\n'
const receipts = [
  { task_id: 'T-001', command: 'bun test a', exit_code: 1, ts: '2026-12-05T10:00:00Z' },
  { task_id: 'T-001', command: 'bun test a', exit_code: 0, ts: '2026-12-05T10:30:00Z' },
  { task_id: 'T-002', command: 'verify-overlay.sh', exit_code: 2, ts: '2026-12-05T11:00:00Z' },
  { task_id: 'T-003', kind: 'e2e', scenario: 's.md', exit_code: 0, ts: '2026-12-05T12:30:00Z' },
]
const m = computePackageMetrics({ id: 'pkg-a', archived: false, specText: SPEC, planText: PLAN, receipts, addendumText: ADDENDUM, grantsText: GRANTS, amendmentDirs: 0 })
check('tier, profile, decomposition', m.tier === '3' && m.profile === 'migration' && m.decomposition === 'single', m)
check('requirements by proof', JSON.stringify(m.requirements) === JSON.stringify({ total: 3, e2e: 1, probe: 1, command: 1 }), m.requirements)
check('tasks and waves', m.tasks === 3 && m.waves === 2, m)
check('red receipts by category', m.receipts.total === 4 && m.receipts.red === 2 && m.receipts.redBy.test === 1 && m.receipts.redBy.overlay === 1, m.receipts)
check('actor runs counted from kind', m.receipts.actorRuns === 1, m.receipts)
check('addenda by authority prefix', m.addenda.total === 3 && m.addenda.by.safe_auto === 1 && m.addenda.by.gated_auto === 1 && m.addenda.by.other === 1, m.addenda)
check('GRANT / AMEND-GRANT lines (line start only)', m.grants === 2 && m.amendGrants === 1, m)
check('amendments from AMD records', m.amendments === 1)
check('amendment dirs win when more', computePackageMetrics({ id: 'x', archived: false, specText: SPEC, receipts: [], amendmentDirs: 3 }).amendments === 3)
check('fan-out from census', m.fanout === 3)
check('execution span first→last receipt', m.executionHours === 2.5, m.executionHours)
const bare = computePackageMetrics({ id: 'b', archived: true, receipts: [{ command: 'x', exit_code: 0, ts: 'bad' }], amendmentDirs: 0 })
check('no spec/plan → none, no fan-out, no span', bare.tier === 'none' && bare.risk === 'none' && bare.fanout === undefined && bare.executionHours === undefined && bare.tasks === 0, bare)
check('legacy <tier>formal</tier> reported as is', computePackageMetrics({ id: 'l', archived: true, specText: '<spec><tier>formal</tier></spec>', receipts: [], amendmentDirs: 0 }).tier === 'formal')
check('unparsable spec does not throw', computePackageMetrics({ id: 'u', archived: false, specText: '<spec><oops>', receipts: [], amendmentDirs: 0 }).tier === 'none')

// ── summarizeMetrics / renderMetrics ──────────────────────────────────────────
const legacy = computePackageMetrics({ id: 'l', archived: true, specText: '<spec><tier>formal</tier></spec>', receipts: [], amendmentDirs: 0 })
const wide = computePackageMetrics({ id: 'w', archived: true, specText: '<spec><tier><level>2</level></tier><impact><fanout><consumer-scopes>7</consumer-scopes></fanout></impact></spec>', receipts: [{ command: 'pnpm lint', exit_code: 1 }], amendmentDirs: 0 })
const summary = summarizeMetrics([m, legacy, wide, bare])
check('totals', summary.packages === 4 && summary.withReceipts === 3 && summary.receipts === 6 && summary.red === 3 && summary.redBy.lint === 1, summary)
check('legacy tier names map into levels', summary.byTier.find((row) => row.tier === '3')?.packages === 2, summary.byTier)
const bucket = (name) => summary.byFanout.find((row) => row.bucket === name)
check('fan-out buckets', bucket('3-4')?.packages === 1 && bucket('3-4').withAddenda === 1 && bucket('5+')?.packages === 1 && bucket('no census')?.packages === 2 && bucket('2') === undefined, summary.byFanout)
check('grants in the tier table include AMEND-GRANT', summary.byTier.find((row) => row.tier === '3').grants === 3)
const report = renderMetrics([m, legacy, wide, bare], summary)
check('report: header and red line', report.startsWith('vv metrics: 4 packages (3 with receipts)') && report.includes('red 3 (50%)'), report)
check('report: signal packages only', report.includes('  pkg-a: tier 3') && report.includes('  w: tier 2') && !report.includes('  l: tier'), report)
check('report: actor-run caveat only when none', !report.includes('not measurable') && renderMetrics([legacy], summarizeMetrics([legacy])).includes('not measurable'))
check('report: empty corpus', renderMetrics([], summarizeMetrics([])).includes('vv metrics: 0 packages') && renderMetrics([], summarizeMetrics([])).endsWith('  none'))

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
const tool = ctx.tools.defs.find((d) => d.name === 'spec_guard_metrics')
check('tool registered by default', tool !== undefined)
const off = new Context()
await off.plugin(StubTools)
await off.plugin(plugin, { metricsTool: false })
check('metricsTool: false → not registered', !off.tools.defs.some((d) => d.name === 'spec_guard_metrics'))

const repo = mkdtempSync(join(tmpdir(), 'metrics-'))
try {
  const write = (path, text) => { mkdirSync(join(repo, path, '..'), { recursive: true }); writeFileSync(join(repo, path), text) }
  write('.vvoc/specs/2026-12-05-a/spec.xml', SPEC)
  write('.vvoc/specs/2026-12-05-a/plan.xml', PLAN)
  write('.vvoc/specs/2026-12-05-a/receipts.jsonl', receipts.map((r) => JSON.stringify(r)).join('\n'))
  write('.vvoc/specs/2026-12-05-a/impact-addendum.xml', ADDENDUM)
  write('.vvoc/specs/2026-12-05-a/reviews/grants.md', GRANTS)
  mkdirSync(join(repo, '.vvoc/specs/2026-12-05-a/reviews/amendment-1'), { recursive: true })
  mkdirSync(join(repo, '.vvoc/specs/2026-12-05-a/reviews/amendment-2'), { recursive: true })
  write('.vvoc/specs/archive/2026-11-01-old/spec.xml', '<spec><status>applied</status><tier>standard</tier></spec>')
  write('.vvoc/specs/archive/2026-11-01-old/receipts.jsonl', JSON.stringify({ command: 'pnpm build', exit_code: 1 }))
  mkdirSync(join(repo, '.vvoc/specs/empty-dir'), { recursive: true })
  const exec = { agent: { session: { header: { cwd: repo } } }, signal: new AbortController().signal }
  const all = await tool.execute({}, exec)
  check('tool: live + archive packages, empty dir skipped', all.startsWith('vv metrics: 2 packages (2 with receipts)') && all.includes('2026-11-01-old') && !all.includes('empty-dir'), all)
  check('tool: amendment-* review dirs counted', all.includes('2026-12-05-a: tier 3') && all.includes('amendments 2'), all)
  const live = await tool.execute({ scope: 'live' }, exec)
  check('tool: scope live excludes the archive', live.startsWith('vv metrics: 1 packages') && !live.includes('2026-11-01-old'), live)
  const archive = await tool.execute({ scope: 'archive' }, exec)
  check('tool: scope archive', archive.startsWith('vv metrics: 1 packages') && archive.includes('build 1'), archive)
  const jsonl = (await tool.execute({ format: 'jsonl' }, exec)).split('\n').map((line) => JSON.parse(line))
  check('tool: jsonl one object per package', jsonl.length === 2 && jsonl.find((row) => row.id === '2026-12-05-a')?.grants === 2 && jsonl.find((row) => row.id === '2026-11-01-old')?.archived === true, jsonl)
  const one = await tool.execute({ path: '.vvoc/specs/2026-12-05-a/plan.xml' }, exec)
  check('tool: explicit path (plan.xml stripped)', one.startsWith('vv metrics: 1 packages') && one.includes('2026-12-05-a'), one)
  check('tool: bad path → message', (await tool.execute({ path: '.vvoc/specs/nope' }, exec)).includes('no spec.xml/plan.xml'))
} finally {
  rmSync(repo, { recursive: true, force: true })
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
