/**
 * Package metrics for the vv pipeline, derived from package artifacts only (no git, no census):
 * where red receipts were caught (tests, typecheck, lint, build, overlay, actor runs), how often
 * execution needed addenda, grants and amendments, and how that relates to the census fan-out
 * the spec measured. The aggregate is the evidence for calibrating thresholds such as
 * cross-scope-fanout instead of guessing them.
 *
 * A red receipt is not always a product defect (environment failures, a mistyped command), so
 * the counts are "red receipts by where they were caught", never "defects".
 */
import { classifyPlanRisk, parseXmlLite, type ReceiptLike, type XmlNode } from './lint.js'

export interface PackageMetricsInput {
  id: string
  archived: boolean
  specText?: string
  planText?: string
  receipts: ReceiptLike[]
  addendumText?: string
  grantsText?: string
  /** reviews/amendment-* directories found by the host. */
  amendmentDirs: number
  /** Escaped regressions found after delivery: scenarios and specs naming this package in <regression-of>. */
  regressions?: number
}

export const RECEIPT_CATEGORIES = ['e2e', 'probe', 'test', 'typecheck', 'lint', 'build', 'overlay', 'other'] as const
export type ReceiptCategory = (typeof RECEIPT_CATEGORIES)[number]
export const AUTHORITIES = ['safe_auto', 'gated_auto', 'manual', 'emergent', 'other'] as const
export type Authority = (typeof AUTHORITIES)[number]

export interface PackageMetrics {
  id: string
  archived: boolean
  tier: string
  profile: string
  risk: string
  requirements: { total: number; e2e: number; probe: number; command: number }
  tasks: number
  waves: number
  receipts: { total: number; red: number; redBy: Record<ReceiptCategory, number>; actorRuns: number }
  addenda: { total: number; by: Record<Authority, number> }
  grants: number
  amendGrants: number
  amendments: number
  fanout?: number
  decomposition: string
  /** First to last receipt, in hours. */
  executionHours?: number
  /** Escaped regressions found after delivery (the quality outcome the other signals predict). */
  regressions: number
}

function parse(text: string | undefined): XmlNode | undefined {
  if (text === undefined) return undefined
  try {
    return parseXmlLite(text)
  } catch {
    return undefined
  }
}

function child(node: XmlNode | undefined, name: string): XmlNode | undefined {
  return node?.children.find((entry) => entry.name === name)
}

function text(node: XmlNode | undefined, name: string): string {
  return (child(node, name)?.text ?? '').trim()
}

function collect(node: XmlNode | undefined, re: RegExp): XmlNode[] {
  if (node === undefined) return []
  const out: XmlNode[] = []
  for (const entry of node.children) {
    if (re.test(entry.name)) out.push(entry)
    out.push(...collect(entry, re))
  }
  return out
}

/** Where a receipt was caught: its kind for actor runs, else its command shape. */
export function receiptCategory(receipt: ReceiptLike): ReceiptCategory {
  const kind = (receipt.kind ?? '').toLowerCase()
  if (kind === 'e2e' || kind === 'probe') return kind
  const command = `${receipt.command ?? ''} ${receipt.ac_id ?? ''}`.toLowerCase()
  if (/verify-overlay/.test(command)) return 'overlay'
  if (/\b(?:bun|vitest|jest|playwright)\b[^|;&]*\btest\b|\bbun test\b|\bvitest\b|\bjest\b|\b(?:pnpm|npm|yarn)\s+(?:run\s+)?test\b|\btest:[a-z]/.test(command)) return 'test'
  if (/\btypecheck\b|\bvue-tsc\b|\btsc\b/.test(command)) return 'typecheck'
  if (/\beslint\b|\blint\b|\bbiome\b/.test(command)) return 'lint'
  if (/\bbuild\b/.test(command)) return 'build'
  return 'other'
}

function authorityOf(value: string): Authority {
  const lower = value.toLowerCase()
  for (const authority of ['safe_auto', 'gated_auto', 'manual', 'emergent'] as const) {
    if (lower.startsWith(authority)) return authority
  }
  return 'other'
}

function zero<K extends string>(keys: readonly K[]): Record<K, number> {
  return Object.fromEntries(keys.map((key) => [key, 0])) as Record<K, number>
}

export function computePackageMetrics(input: PackageMetricsInput): PackageMetrics {
  const spec = parse(input.specText)
  const plan = parse(input.planText)
  const tier = child(spec, 'tier')

  const reqs = (child(spec, 'requirements')?.children ?? []).filter((entry) => /^REQ-\d{3}$/.test(entry.name))
  const proof = (kind: string): number => reqs.filter((req) => text(req, 'proof').toLowerCase() === kind).length

  const redBy = zero(RECEIPT_CATEGORIES)
  let red = 0
  let actorRuns = 0
  for (const receipt of input.receipts) {
    const category = receiptCategory(receipt)
    if (category === 'e2e' || category === 'probe') actorRuns += 1
    if (receipt.exit_code !== 0) {
      red += 1
      redBy[category] += 1
    }
  }

  const addenda = (parse(input.addendumText)?.children ?? []).filter((entry) => /^ADD-/.test(entry.name))
  const by = zero(AUTHORITIES)
  for (const entry of addenda) by[authorityOf(text(entry, 'authority'))] += 1

  const grantLines = (input.grantsText ?? '').split('\n')
  const fanoutText = text(child(child(spec, 'impact'), 'fanout'), 'consumer-scopes')
  const fanout = fanoutText === '' || Number.isNaN(Number(fanoutText)) ? undefined : Number(fanoutText)

  // Execution span: first to last receipt (approved_at is overwritten by every re-approval).
  const stamps = input.receipts.map((receipt) => Date.parse(receipt.ts ?? '')).filter((stamp) => !Number.isNaN(stamp)).sort((a, b) => a - b)
  const hours = stamps.length < 2 ? undefined : (stamps[stamps.length - 1] - stamps[0]) / 3_600_000

  return {
    id: input.id,
    archived: input.archived,
    tier: text(tier, 'level') || (tier?.text ?? '').trim() || 'none',
    profile: text(spec, 'verify-profile') || text(child(plan, 'meta'), 'verify_overlay_profile') || 'none',
    risk: input.planText === undefined ? 'none' : classifyPlanRisk(input.planText).level,
    requirements: { total: reqs.length, e2e: proof('e2e'), probe: proof('probe'), command: proof('command') },
    tasks: collect(child(plan, 'tasks'), /^T-\d{3}$/).length,
    waves: (child(plan, 'tasks')?.children ?? []).filter((entry) => /^wave-\d+$/.test(entry.name)).length,
    receipts: { total: input.receipts.length, red, redBy, actorRuns },
    addenda: { total: addenda.length, by },
    grants: grantLines.filter((line) => /^GRANT-\d+/.test(line.trim())).length,
    amendGrants: grantLines.filter((line) => /^AMEND-GRANT\b/.test(line.trim())).length,
    amendments: Math.max((child(spec, 'amendments')?.children ?? []).filter((entry) => /^AMD-\d{3}$/.test(entry.name)).length, input.amendmentDirs),
    ...(fanout === undefined ? {} : { fanout }),
    decomposition: text(child(spec, 'impact'), 'decomposition') || 'none',
    ...(hours === undefined || Number.isNaN(hours) || hours < 0 ? {} : { executionHours: Math.round(hours * 10) / 10 }),
    regressions: input.regressions ?? 0,
  }
}

export interface MetricsSummary {
  packages: number
  withReceipts: number
  receipts: number
  red: number
  redBy: Record<ReceiptCategory, number>
  actorRuns: number
  packagesWithActorRuns: number
  addenda: Record<Authority, number>
  packagesWithAddenda: number
  grants: number
  amendGrants: number
  amendments: number
  regressions: number
  packagesWithRegressions: number
  byTier: Array<{ tier: string; packages: number; addenda: number; grants: number; amendments: number }>
  byFanout: Array<{ bucket: string; packages: number; withAddenda: number; addenda: number; grants: number; amendments: number }>
}

function fanoutBucket(fanout: number | undefined): string {
  if (fanout === undefined) return 'no census'
  if (fanout <= 1) return '0-1'
  if (fanout === 2) return '2'
  if (fanout <= 4) return '3-4'
  return '5+'
}

const LEGACY_TIER: Readonly<Record<string, string>> = { sketch: '1', standard: '2', formal: '3' }

export function summarizeMetrics(all: PackageMetrics[]): MetricsSummary {
  const redBy = zero(RECEIPT_CATEGORIES)
  const addenda = zero(AUTHORITIES)
  for (const metrics of all) {
    for (const category of RECEIPT_CATEGORIES) redBy[category] += metrics.receipts.redBy[category]
    for (const authority of AUTHORITIES) addenda[authority] += metrics.addenda.by[authority]
  }
  const sum = (pick: (metrics: PackageMetrics) => number, list = all): number => list.reduce((total, metrics) => total + pick(metrics), 0)
  const group = <K extends string>(key: (metrics: PackageMetrics) => K, order: readonly K[]) =>
    order.map((value) => [value, all.filter((metrics) => key(metrics) === value)] as const).filter(([, list]) => list.length > 0)
  const tierOf = (metrics: PackageMetrics): string => LEGACY_TIER[metrics.tier] ?? (['1', '2', '3'].includes(metrics.tier) ? metrics.tier : 'none')
  return {
    packages: all.length,
    withReceipts: all.filter((metrics) => metrics.receipts.total > 0).length,
    receipts: sum((metrics) => metrics.receipts.total),
    red: sum((metrics) => metrics.receipts.red),
    redBy,
    actorRuns: sum((metrics) => metrics.receipts.actorRuns),
    packagesWithActorRuns: all.filter((metrics) => metrics.receipts.actorRuns > 0).length,
    addenda,
    packagesWithAddenda: all.filter((metrics) => metrics.addenda.total > 0).length,
    grants: sum((metrics) => metrics.grants),
    amendGrants: sum((metrics) => metrics.amendGrants),
    amendments: sum((metrics) => metrics.amendments),
    regressions: sum((metrics) => metrics.regressions),
    packagesWithRegressions: all.filter((metrics) => metrics.regressions > 0).length,
    byTier: group(tierOf, ['1', '2', '3', 'none']).map(([tier, list]) => ({
      tier, packages: list.length, addenda: sum((m) => m.addenda.total, list), grants: sum((m) => m.grants + m.amendGrants, list), amendments: sum((m) => m.amendments, list),
    })),
    byFanout: group((metrics) => fanoutBucket(metrics.fanout), ['0-1', '2', '3-4', '5+', 'no census']).map(([bucket, list]) => ({
      bucket,
      packages: list.length,
      withAddenda: list.filter((m) => m.addenda.total > 0).length,
      addenda: sum((m) => m.addenda.total, list),
      grants: sum((m) => m.grants + m.amendGrants, list),
      amendments: sum((m) => m.amendments, list),
    })),
  }
}

/** Plain-text report: the aggregate first, then one line per package with any execution signal. */
/** Coverage of the e2e scenario index (overlay <vv-quality-gates> scenario dirs). */
export interface ScenarioIndexStats {
  total: number
  guarded: number
  critical: number
  regressionScenarios: number
}

export function renderMetrics(all: PackageMetrics[], summary: MetricsSummary, scenarios?: ScenarioIndexStats): string {
  const pct = (part: number, whole: number): string => (whole === 0 ? '0%' : `${Math.round((part / whole) * 100)}%`)
  const lines = [
    `vv metrics: ${summary.packages} packages (${summary.withReceipts} with receipts)`,
    `receipts: ${summary.receipts}, red ${summary.red} (${pct(summary.red, summary.receipts)})`,
    `red caught by: ${RECEIPT_CATEGORIES.map((category) => `${category} ${summary.redBy[category]}`).join(', ')}`,
    `actor runs: ${summary.actorRuns} in ${summary.packagesWithActorRuns} packages${summary.actorRuns === 0 ? ' (no kind e2e/probe receipts yet: actor-run evidence is not measurable before them)' : ''}`,
    `addenda: ${AUTHORITIES.map((authority) => `${authority} ${summary.addenda[authority]}`).join(', ')}; packages with addenda ${summary.packagesWithAddenda}`,
    `grants: ${summary.grants} GRANT, ${summary.amendGrants} AMEND-GRANT; amendments ${summary.amendments}`,
    `escaped regressions: ${summary.regressions} in ${summary.packagesWithRegressions} packages (scenarios/specs naming the package in <regression-of>)`,
    ...(scenarios === undefined ? [] : [`scenarios: ${scenarios.total}, guarded ${scenarios.guarded} (${pct(scenarios.guarded, scenarios.total)}), critical ${scenarios.critical}, regression scenarios ${scenarios.regressionScenarios}${scenarios.guarded === 0 ? ' — no scenario declares <scenario-guards>: scenario-carry cannot select regressions yet' : ''}`]),
    'by tier: ' + summary.byTier.map((row) => `${row.tier}: ${row.packages} pkg, ${row.addenda} addenda, ${row.grants} grants, ${row.amendments} amendments`).join(' | '),
    'by census fan-out (consumer scopes) — cross-scope-fanout calibration:',
    ...summary.byFanout.map((row) => `  ${row.bucket.padEnd(9)} ${String(row.packages).padStart(3)} pkg, with addenda ${row.withAddenda} (${pct(row.withAddenda, row.packages)}), addenda ${row.addenda}, grants ${row.grants}, amendments ${row.amendments}`),
    'packages with execution signals (red receipts, actor runs, addenda, grants or amendments):',
  ]
  const signal = all.filter((m) => m.receipts.red + m.receipts.actorRuns + m.addenda.total + m.grants + m.amendGrants + m.amendments + m.regressions > 0)
  for (const m of signal) {
    const reds = RECEIPT_CATEGORIES.filter((category) => m.receipts.redBy[category] > 0).map((category) => `${category} ${m.receipts.redBy[category]}`).join(' ')
    lines.push(`  ${m.id}: tier ${m.tier}, ${m.tasks} tasks, receipts ${m.receipts.total} (red ${m.receipts.red}${reds === '' ? '' : `: ${reds}`}), actor runs ${m.receipts.actorRuns}, addenda ${m.addenda.total}, grants ${m.grants + m.amendGrants}, amendments ${m.amendments}${m.fanout === undefined ? '' : `, fan-out ${m.fanout}`}${m.executionHours === undefined ? '' : `, ${m.executionHours} h`}${m.regressions > 0 ? `, ESCAPED REGRESSIONS ${m.regressions}` : ''}`)
  }
  if (signal.length === 0) lines.push('  none')
  return lines.join('\n')
}
