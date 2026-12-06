/**
 * dsh-vv-spec-guard, host half.
 *
 * vv SpecGuard port: deterministic host-side verification of .vvoc spec-package
 * artifacts. Surfaces:
 *
 * 1. A `fs/observed` listener that logs a bounded verdict whenever the agent
 *    touches an active spec/plan/design-context XML (archived files excluded).
 *    The observation event is notification-only — it cannot decorate a tool
 *    result — so the verdict goes to the plugin logger, and the model reaches
 *    the same engine explicitly through the tools below.
 * 2. `spec_guard_lint` — the deterministic probe: pass a spec-package path or a
 *    single XML file path and get the verdict, with the sibling spec joined for
 *    plan cross-file rules, the §K approval-digest check wired from
 *    approvals.json, the §L receipt cross-check wired from receipts.jsonl, and
 *    the §N `risk:` line for plan.xml.
 * 3. `spec_guard_approve` — §K: the HOST hashes an approved artifact and
 *    records it in `<package>/approvals.json`, so "nothing changed after
 *    approval" becomes a byte-level fact instead of a claim.
 * 4. `spec_guard_evidence` — §M: byte-exact verification of a finding's
 *    evidence anchor (path + inclusive 1-based line range + verbatim excerpt).
 *
 * The pure engine is ./lint.ts and never does I/O: the host reads sidecars and
 * artifacts, then passes parsed options in. The plugin runs host-side
 * unsandboxed, so node:fs/node:crypto are available here (the boot marker below
 * already uses node:fs).
 */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve as resolvePath, sep as pathSep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import {
  classifyPlanRisk,
  lintAddendum,
  lintInvariantVerification,
  lintPlan,
  lintProgram,
  lintSpec,
  parseXmlLite,
  type CensusLintData,
  type LintVerdict,
  type PlanLintOptions,
  type PlanRiskResult,
  type ReceiptLike,
  type XmlNode,
  parseRepoTierPolicy,
  type RepoTierPolicy,
  planScenarioPaths,
  planTaskFiles,
  type ActorRunFreshness,
  type ScenarioPin,
  type ProgramLinkData,
  parseLessonIndex,
  type LessonIndexEntry,
} from './lint.js'
import { runCensusCached, createScopeProgram, type CensusInput, type CensusResult } from './census.js'
import {
  checkUndeclaredDeletions,
  computeStaleImpact,
  type StaleImpactInput,
  type UndeclaredDeletionInput,
} from './execute.js'
import { amendDeltaDigest, verifyAmendGrant } from './amend.js'
import { computePackageState, renderVvState, type PackageState } from './state.js'
import { parseQualityGates, parseScenarioGuards, type QualityGates, type ScenarioIndexEntry } from './lint.js'
import { computePackageMetrics, renderMetrics, summarizeMetrics, type PackageMetrics } from './metrics.js'
import { checkGrace, atRiskInvariants, tsPublicSurface, invariantObligations, auditGraceFile, applyGraceBaseline, graceBaselineFromAudits, parseGraceBaseline, serializeGraceBaseline, isLegacyGraceDialect, normalizeLegacyGraceHeader, parseGrace, GRACE_BASELINE_VERSION, type GraceCheckResult } from './grace.js'

export const name = 'vv-spec-guard'

/** Bundle config (see cordis.patch.yml). */
export interface VvSpecGuardConfig {
  /** Whether the guard is active. Default: true. */
  enabled?: boolean
  /** Whether to register the spec_guard_lint probe tool. Default: true. */
  probeTool?: boolean
  /** Whether to register the spec_guard_approve tool (§K). Default: true. */
  approveTool?: boolean
  /** spec_guard_approve refuses an artifact with lint errors (approval bookkeeping rules excluded). Default: true. */
  approveRequiresCleanLint?: boolean
  /** Whether to register the spec_guard_evidence tool (§M). Default: true. */
  evidenceTool?: boolean
  /** Whether to register the spec_guard_census tool (P1). Default: true. */
  censusTool?: boolean
  /** Whether to register the spec_guard_undeclared_deletion tool (P4). Default: true. */
  undeclaredDeletionTool?: boolean
  /** Whether to register the spec_guard_stale_impact tool (P4). Default: true. */
  staleImpactTool?: boolean
  /** Whether to register the spec_guard_amend_verify tool (follow-up #2). Default: true. */
  amendVerifyTool?: boolean
  /** Whether to register the spec_guard_grace tool (follow-up #2 GRACE). Default: true. */
  graceTool?: boolean
  /** Whether to register the spec_guard_invariant_tests tool (invariant→property-test). Default: true. */
  invariantTestsTool?: boolean
  /** Whether to register the spec_guard_state tool (vv pipeline state for handoff). Default: true. */
  stateTool?: boolean
  /** Whether to register the spec_guard_metrics tool (package metrics, threshold calibration). Default: true. */
  metricsTool?: boolean
  /** Character cap of one logged verdict line. Default: 200. */
  verdictMaxChars?: number
  /** cross-scope-fanout enforcement mode (follow-up #1 calibration). 'warn' = advisory;
   *  'error' = blocks approval unless a program is declared. Default: 'error' (calibrated
   *  on the foundation archive; set 'warn' to disable gating). */
  crossScopeFanoutMode?: 'warn' | 'error'
  /** Distinct-production-consumer-scope fan-out threshold. Default: 3 (calibrated). */
  crossScopeFanoutThreshold?: number
  /** Repo-relative overlay carrying <tier-signals> and <verify-profiles>. Default: .dsh/overlays/repo-runtime.md. */
  overlayPath?: string
  /**
   * How many pending invariant obligations may BLOCK plan-close. Default: 5.
   * One shared-symbol change surfaced 33 behavioral invariants in the real corpus and 3675
   * exist repo-wide; blocking on all of them gets the gate bypassed. Beyond the budget the
   * remaining obligations stay listed as warnings. 0 makes them advisory only.
   */
  maxBlockingInvariantObligations?: number
  /** Shared-surface deletions/renames in one task before cascade-concentration fires.
   *  Default: 5 (calibrated). */
  cascadeConcentrationThreshold?: number
}

/** Stable target returned by `fs.resolve` (0.2.2 two-phase contract). */
interface FsTargetFace {
  targetKey: unknown
  displayPath?: string
}

/**
 * Structural fs service face this bundle needs; the host provides the real one.
 *
 * 0.2.2 made the filesystem two-phase: `resolve(path, { cwd })` turns a
 * model/plugin-supplied path into a stable target, and every read operation
 * takes that target. Older runtimes accepted a raw `{ targetKey: path }`
 * wrapper instead, which only ever keyed absolute paths on the local backend —
 * a workspace-relative path silently missed and surfaced as
 * `cannot read "undefined": not found`. `resolve` stays optional so the bundle
 * keeps working on 0.1-era hosts.
 */
interface FsFace {
  resolve?(path: string, opts?: { cwd?: string; signal?: AbortSignal }): Promise<FsTargetFace>
  readText(target: FsTargetFace, signal?: AbortSignal): Promise<string>
}

/** Structural view of the tool execution context (`execute(args, exec)`). */
interface ToolExecFace {
  agent?: {
    session?: {
      header?: { cwd?: unknown }
    }
  }
  signal?: AbortSignal
}

/** Structural working-directory service: the session's effective directory. */
interface WorkingDirectoryFace {
  get(session: unknown): string
}

/**
 * Read one artifact through the fs service.
 *
 * Resolves the path first when the service offers the 0.2.2 two-phase
 * contract, so a workspace-relative path lands on the session's effective
 * directory instead of being mistaken for a target key. Falls back to the
 * legacy raw-key shape on hosts that predate `resolve`.
 */
async function readArtifact(
  fs: FsFace,
  path: string,
  cwd: string | undefined,
  signal: AbortSignal | undefined,
): Promise<string> {
  if (typeof fs.resolve === 'function') {
    const target = await fs.resolve(path, {
      ...(cwd === undefined ? {} : { cwd }),
      ...(signal === undefined ? {} : { signal }),
    })
    return fs.readText(target, signal)
  }
  return fs.readText({ targetKey: path })
}

/** Base directory for a tool call: effective session cwd, else the header cwd. */
function baseCwdFor(ctx: Context, exec: ToolExecFace | undefined): string | undefined {
  const session = exec?.agent?.session
  try {
    const workingDirectory = ctx.get('workingDirectory') as WorkingDirectoryFace | undefined
    if (workingDirectory !== undefined && session !== undefined) {
      const value = workingDirectory.get(session)
      if (typeof value === 'string' && value.length > 0) return value
    }
  } catch {
    /* fall through to the header cwd */
  }
  const headerCwd = session?.header?.cwd
  return typeof headerCwd === 'string' && headerCwd.length > 0 ? headerCwd : undefined
}

/** Lowercase SHA-256 hex of a string's UTF-8 bytes or of raw file bytes. */
function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

/** Absolute path for a model-supplied path, resolved against the session cwd. */
function resolveToolPath(path: string, cwd: string | undefined): string {
  return isAbsolute(path) ? resolvePath(path) : resolvePath(cwd ?? process.cwd(), path)
}

/** Sidecar file path inside a package directory (or next to a bare file name). */
function packageSidecarPath(packagePath: string, name: string): string {
  const cleaned = packagePath.replace(/\/+$/, '')
  return cleaned === '' ? name : join(cleaned, name)
}

/** Structural tools registry face; the host provides the real one. */
interface ToolsFace {
  register(definition: unknown): () => void
}

/** Structural model-facing tool definition this bundle registers. */
interface ToolOutputFace {
  schema: { type: string }
  render(args: unknown, value: unknown): Array<{ type: 'text'; text: string }>
}

interface ToolDefinitionFace {
  name: string
  description: string
  parameters: unknown
  output: ToolOutputFace
  execute(args: unknown, exec?: ToolExecFace): Promise<string>
}

/** The shared string output renderer for every tool this bundle registers. */
function textOutput(): ToolOutputFace {
  return {
    schema: { type: 'string' },
    render(_args: unknown, value: unknown): Array<{ type: 'text'; text: string }> {
      return [{ type: 'text', text: String(value) }]
    },
  }
}

/** Structural fs/observed payload: target carries a display path. */
interface ObservedTarget {
  displayPath?: unknown
}

// The runtime declares this event in dsh-fs; declare it locally so the bundle
// stays installable without registry-absent runtime versions.
declare module '@deepseek-ai/cordis' {
  interface Events {
    'fs/observed'(target: ObservedTarget, observation: unknown, actor: unknown): void
  }
}

/** True when a path is an active spec-package XML artifact (archive excluded). */
function isSpecPath(path: string): boolean {
  if (!path.endsWith('.xml')) return false
  if (!path.includes('.vvoc/specs/')) return false
  if (path.includes('.vvoc/specs/archive/')) return false
  const name = path.slice(path.lastIndexOf('/') + 1)
  return name === 'spec.xml' || name === 'plan.xml' || name === 'design-context.xml'
}

/** One-line bounded summary of a verdict. */
export function verdictLine(verdict: LintVerdict, maxChars: number): string {
  // A stale approval is the hard stop for vv-execute (§K), so keep it in the
  // bounded line even when the verdict carries more than three errors.
  const rank = (rule: string): number => (rule === 'stale-approval' ? 0 : 1)
  const errors = [...verdict.errors].sort((left, right) => rank(left.rule) - rank(right.rule))
  const parts = [
    `${verdict.errors.length} errors`,
    ...errors.slice(0, 3).map((finding) => `${finding.rule}: ${finding.message}`),
    verdict.warnings.length > 0 ? `${verdict.warnings.length} warnings` : '',
  ].filter((part) => part !== '')
  const line = `[spec-guard] ${parts.join('; ')}`
  return line.length <= maxChars ? line : `${line.slice(0, maxChars - 1)}…`
}

/**
 * Lint one XML text by file name.
 *
 * The third argument is the host-provided options bag (§K approvals, §L
 * receipts, sibling spec text); the original `lintFile(name, text, specText)`
 * call shape is still accepted for backward compatibility.
 */
export function lintFile(name: string, text: string, options: PlanLintOptions | string = {}): LintVerdict {
  const resolved: PlanLintOptions = typeof options === 'string' ? { specText: options } : options
  if (name === 'spec.xml') return lintSpec(text, resolved)
  if (name === 'plan.xml') return lintPlan(text, resolved)
  if (name === 'program.xml') return lintProgram(text, resolved)
  if (name === 'impact-addendum.xml') return lintAddendum(text, resolved)
  if (name === 'invariant-verification.xml') return lintInvariantVerification(text, resolved)
  if (name === 'design-context.xml') {
    return { errors: [], warnings: [{ rule: 'unsupported', message: 'design-context.xml is not linted yet' }] }
  }
  return { errors: [{ rule: 'unknown', message: `unknown artifact ${name}` }], warnings: [] }
}

// ── §K approvals sidecar (host I/O) ──────────────────────────────────────────

/** One approvals.json entry (§K shape). baseline_oid pins the approval-time commit so
 * the P4 undeclared-deletion commit gate has a defined diff window (feedback: baseline
 * not pinned by any artifact). */
interface ApprovalEntry {
  artifact: string
  sha256: string
  status_at_approval?: string
  approved_at?: string
  baseline_oid?: string
}

/**
 * Parse approvals.json tolerantly (throws when the file is corrupt), with its history:
 * `approvals` holds the live digest per artifact, `superseded` the approved digests a later
 * approval of changed bytes replaced (amendment-unrecorded input).
 */
function parseApprovalsFile(text: string): { approvals: ApprovalEntry[]; superseded: ApprovalEntry[] } {
  const parsed: unknown = JSON.parse(text)
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('expected a JSON object')
  const approvals = (parsed as { approvals?: unknown }).approvals
  if (!Array.isArray(approvals)) throw new Error('expected an "approvals" array')
  const superseded = (parsed as { superseded?: unknown }).superseded
  return { approvals: approvalEntries(approvals), superseded: Array.isArray(superseded) ? approvalEntries(superseded) : [] }
}

/** Well-formed approval entries of a JSON array (malformed items are dropped). */
function approvalEntries(items: unknown[]): ApprovalEntry[] {
  const entries: ApprovalEntry[] = []
  for (const item of items) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue
    const record = item as Record<string, unknown>
    if (typeof record.artifact !== 'string' || typeof record.sha256 !== 'string') continue
    entries.push({
      artifact: record.artifact,
      sha256: record.sha256,
      ...(typeof record.status_at_approval === 'string' ? { status_at_approval: record.status_at_approval } : {}),
      ...(typeof record.approved_at === 'string' ? { approved_at: record.approved_at } : {}),
      ...(typeof record.baseline_oid === 'string' ? { baseline_oid: record.baseline_oid } : {}),
    })
  }
  return entries
}

/** Last entry per artifact wins: replace same-artifact entries, keep the rest. */
function upsertApproval(entries: ApprovalEntry[], entry: ApprovalEntry): ApprovalEntry[] {
  return [...entries.filter((existing) => existing.artifact !== entry.artifact), entry]
}

/**
 * Top-level lifecycle status.
 *
 * vv artifacts keep `status` on the root element; a direct `<status>` child is
 * accepted too so a hand-written artifact is never refused for spelling alone.
 */
function topLevelStatus(root: XmlNode): string | undefined {
  const attribute = root.attrs.status
  if (typeof attribute === 'string' && attribute.trim() !== '') return attribute.trim()
  const child = root.children.find((node) => node.name === 'status')
  const value = (child?.text ?? '').trim()
  return value === '' ? undefined : value
}

// ── §L receipts sidecar (host I/O) ──────────────────────────────────────────

/**
 * Parse receipts.jsonl tolerantly (§L).
 *
 * Every non-empty line must be a JSON object; only `task_id`, `command`, and
 * `exit_code` are used by the lint, and other documented fields (`ts`, `ac_id`,
 * `output_digest`, `output_tail`, `head_oid`, `provenance`) are preserved by
 * the writer, not needed here. Malformed lines are reported so the host can
 * surface a `receipt-malformed` warning instead of failing the whole verdict.
 */
/** A receipt's observed values as strings; undefined unless a non-empty flat object. */
function observedOf(value: unknown): Record<string, string> | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const out: Record<string, string> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (['string', 'number', 'boolean'].includes(typeof entry)) out[key] = String(entry)
    else if (entry === null) out[key] = 'null'
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export function parseReceiptsJsonl(text: string): {
  receipts: ReceiptLike[]
  malformed: Array<{ line: number; error: string }>
} {
  const receipts: ReceiptLike[] = []
  const malformed: Array<{ line: number; error: string }> = []
  const lines = text.split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim()
    if (line === '') continue
    try {
      const parsed: unknown = JSON.parse(line)
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('expected a JSON object')
      const record = parsed as Record<string, unknown>
      receipts.push({
        ...(typeof record.task_id === 'string' ? { task_id: record.task_id } : {}),
        ...(typeof record.ac_id === 'string' ? { ac_id: record.ac_id } : {}),
        ...(typeof record.command === 'string' ? { command: record.command } : {}),
        ...(typeof record.exit_code === 'number' ? { exit_code: record.exit_code } : {}),
        ...(typeof record.kind === 'string' ? { kind: record.kind } : {}),
        ...(typeof record.head_oid === 'string' ? { head_oid: record.head_oid } : {}),
        ...(typeof record.scenario === 'string' ? { scenario: record.scenario } : {}),
        ...(typeof record.ts === 'string' ? { ts: record.ts } : {}),
        ...(record.baseline === true ? { baseline: true } : {}),
        ...(record.replay === true ? { replay: true } : {}),
        ...(observedOf(record.observed) !== undefined ? { observed: observedOf(record.observed) } : {}),
        ...(typeof record.console_errors === 'number' ? { console_errors: record.console_errors } : {}),
        ...(typeof record.unexpected_http === 'number' ? { unexpected_http: record.unexpected_http } : {}),
        ...(typeof record.noise_accepted === 'string' ? { noise_accepted: record.noise_accepted } : {}),
      })
    } catch (error) {
      malformed.push({ line: index + 1, error: error instanceof Error ? error.message : String(error) })
    }
  }
  return { receipts, malformed }
}

// ── §M byte-evidence checker (pure part) ────────────────────────────────────

/** Split file text into lines with line terminators stripped (CRLF safe). */
function normalizeFileLines(text: string): string[] {
  if (text === '') return []
  const lines = text.split('\n').map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line))
  // A trailing newline terminates the last line; it does not create an extra one.
  if (text.endsWith('\n') && lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

/** Normalize an excerpt's line breaks the same way as file lines (§M). */
function normalizeExcerpt(excerpt: string): string {
  return excerpt
    .split('\n')
    .map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line))
    .join('\n')
}

/**
 * §M byte-evidence verdict for one anchor.
 *
 * `fileText === null` models a file the host could not read. The selected
 * inclusive 1-based line range has its terminators stripped and is joined with
 * `\n` (hive `anchor_digest` formula); the digest is the lowercase SHA-256 hex
 * of those UTF-8 bytes, and the excerpt is compared byte-for-byte after the
 * same line-break normalization. Verdicts: MATCH | MISMATCH | OUT_OF_RANGE |
 * UNREADABLE.
 */
export function evidenceVerdict(fileText: string | null, startLine: number, endLine: number, excerpt: string): string {
  if (fileText === null) return 'UNREADABLE'
  const lines = normalizeFileLines(fileText)
  const lineCount = lines.length
  const inRange = Number.isInteger(startLine) && Number.isInteger(endLine)
    && startLine >= 1 && endLine >= 1 && startLine <= endLine
    && startLine <= lineCount && endLine <= lineCount
  if (!inRange) {
    return `OUT_OF_RANGE (file has ${lineCount} lines; requested ${startLine}-${endLine})`
  }
  const selected = lines.slice(startLine - 1, endLine)
  const actual = selected.join('\n')
  const digest = sha256Hex(actual)
  if (Buffer.from(actual, 'utf8').equals(Buffer.from(normalizeExcerpt(excerpt), 'utf8'))) {
    return `MATCH anchor_digest=${digest}`
  }
  const shown = selected
    .slice(0, 10)
    .map((line, offset) => `${startLine + offset}: ${line}`)
    .join('\n')
  return `MISMATCH anchor_digest=${digest}\nactual lines (first ${Math.min(selected.length, 10)}):\n${shown}`
}

// ── §N risk output line ─────────────────────────────────────────────────────

/** §N: one extra tool-output line printed after the plan.xml verdict line. */
function riskOutputLine(risk: PlanRiskResult): string {
  if (risk.level === 'standard') {
    return risk.note === undefined ? 'risk: standard' : `risk: standard (note: ${risk.note})`
  }
  const first = risk.reasons[0]
  if (first === undefined) return 'risk: mandatory'
  const extra = risk.reasons.length > 1 ? `; +${risk.reasons.length - 1} more` : ''
  return `risk: mandatory (${first.category}: ${first.evidence}${extra})`
}

// ── P1 census host wiring (host recomputes; the pure lint engine compares) ────

/** Census params extracted from a spec's <impact><census> element. */
interface SpecCensusParams {
  ref: string
  scopeDir: string
  ownerScope?: string
  deletedSymbols: string[]
  deletedPaths: string[]
}

function extractCensusParams(specRoot: XmlNode): SpecCensusParams | undefined {
  const impact = specRoot.children.find((child) => child.name === 'impact')
  const censusEl = impact?.children.find((child) => child.name === 'census')
  if (censusEl === undefined) return undefined
  const text = (name: string): string => (censusEl.children.find((child) => child.name === name)?.text ?? '').trim()
  const ref = text('ref')
  const scopeDir = text('scope-dir')
  if (ref === '' || scopeDir === '') return undefined
  const splitList = (value: string): string[] => value.split(',').map((item) => item.trim()).filter((item) => item !== '')
  const ownerScope = text('owner-scope')
  return {
    ref,
    scopeDir,
    ...(ownerScope !== '' ? { ownerScope } : {}),
    deletedSymbols: splitList(text('deleted-symbols')),
    deletedPaths: splitList(text('deleted-paths')),
  }
}

/** Git top-level of a directory (the census target repo), or undefined. */
function gitRepoRoot(dir: string): string | undefined {
  try {
    return execFileSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return undefined
  }
}

/** Census caching + per-repo locking live in census.ts (runCensusCached, follow-up #3). */

/** approvals.json artifact key of a pinned plan scenario. */
const SCENARIO_ARTIFACT_PREFIX = 'scenario:'

/** SHA-256 of a repo file's raw bytes, or undefined when it cannot be read. */
function repoFileSha256(repoRoot: string, path: string): string | undefined {
  try {
    return sha256Hex(readFileSync(join(repoRoot, path)))
  } catch {
    return undefined
  }
}

/** Scenario pins of a plan: approval-time digest (approvals.json) vs the file now. */
function scenarioPinsFor(planText: string, repoRoot: string, approvals: ApprovalEntry[]): ScenarioPin[] {
  return planScenarioPaths(planText).map((path) => {
    const approved = approvals.filter((entry) => entry.artifact === `${SCENARIO_ARTIFACT_PREFIX}${path}`).pop()?.sha256
    const current = repoFileSha256(repoRoot, path)
    return {
      path,
      ...(approved === undefined ? {} : { approvedSha256: approved }),
      ...(current === undefined ? {} : { currentSha256: current }),
    }
  })
}

/** Submodule paths declared in the repo's .gitmodules (empty when none). */
function submodulePathsOf(repoRoot: string): string[] {
  try {
    return execFileSync('git', ['-C', repoRoot, 'config', '-f', '.gitmodules', '--get-regexp', '^submodule\\..*\\.path$'], { encoding: 'utf8' })
      .split('\n')
      .map((line) => line.trim().split(/\s+/)[1] ?? '')
      .filter((path) => path !== '')
  } catch {
    return []
  }
}

/** True when `ancestor` is `head` or one of its ancestors in repoRoot. */
function isAncestorOid(repoRoot: string, ancestor: string, head: string): boolean {
  if (ancestor === head) return true
  try {
    execFileSync('git', ['-C', repoRoot, 'merge-base', '--is-ancestor', ancestor, head], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

/**
 * actor-run-stale host half: for every task with <file> paths, the last commit touching them
 * (a path inside a submodule maps to its gitlink, which the two-repository protocol bumps after
 * the submodule commit) and which actor-receipt head_oids descend from it. Receipts carry the
 * monorepo HEAD, so ancestry is checked in the monorepo.
 */
function actorRunFreshnessFor(planText: string, repoRoot: string, receipts: ReceiptLike[]): ActorRunFreshness[] | undefined {
  const heads = [...new Set(receipts
    .filter((receipt) => ['e2e', 'probe'].includes((receipt.kind ?? '').toLowerCase()))
    .map((receipt) => receipt.head_oid?.trim() ?? '')
    .filter((head) => head !== ''))]
  if (!receipts.some((receipt) => ['e2e', 'probe'].includes((receipt.kind ?? '').toLowerCase()))) return undefined
  const submodules = submodulePathsOf(repoRoot)
  const out: ActorRunFreshness[] = []
  for (const [task, files] of planTaskFiles(planText)) {
    if (files.length === 0) continue
    const tracked = [...new Set(files.map((file) => submodules.find((sub) => file === sub || file.startsWith(`${sub}/`)) ?? file))]
    let last = ''
    try {
      last = execFileSync('git', ['-C', repoRoot, 'log', '-1', '--format=%H', '--', ...tracked], { encoding: 'utf8' }).trim()
    } catch {
      last = ''
    }
    if (last === '') {
      out.push({ task_id: task, fresh_heads: [] })
      continue
    }
    out.push({ task_id: task, last_change_oid: last, fresh_heads: heads.filter((head) => isAncestorOid(repoRoot, last, head)) })
  }
  return out
}

/**
 * program-link host half: read the program.xml a package spec names and report its package node
 * (status, whether its <spec> points back at this spec, the statuses of its dependencies).
 * Undefined when the spec names no program or cannot be parsed.
 */
function programLinkFor(specText: string, specAbsolutePath: string, repoRoot: string): ProgramLinkData | undefined {
  let spec: XmlNode
  try {
    spec = parseXmlLite(specText)
  } catch {
    return undefined
  }
  const text = (name: string): string => (spec.children.find((child) => child.name === name)?.text ?? '').trim()
  const programPath = text('program')
  const packageId = text('package-id')
  if (programPath === '' || packageId === '') return undefined
  let program: XmlNode
  try {
    program = parseXmlLite(readFileSync(isAbsolute(programPath) ? programPath : join(repoRoot, programPath), 'utf8'))
  } catch {
    return { found: false }
  }
  const nodes = program.children.find((child) => child.name === 'packages')?.children ?? []
  const node = nodes.find((child) => child.name === packageId)
  if (node === undefined) return { found: true }
  const field = (owner: XmlNode, name: string): string => (owner.children.find((child) => child.name === name)?.text ?? '').trim()
  const statusOf = new Map(nodes.map((child) => [child.name, field(child, 'status')] as const))
  const depends = (node.children.find((child) => child.name === 'depends_on')?.children ?? [])
    .filter((child) => child.name.startsWith('dep-P-'))
    .map((child) => child.name.slice('dep-'.length))
    .map((id) => ({ id, status: statusOf.get(id) ?? '' }))
  let specPath = specAbsolutePath
  try {
    specPath = realpathSync(specAbsolutePath)
  } catch {
    // keep the unresolved path
  }
  const relative = specPath.startsWith(`${repoRoot}/`) ? specPath.slice(repoRoot.length + 1) : specPath
  const nodeSpec = field(node, 'spec').replace(/^\.\//, '')
  // An archived spec moved after mark-applied; the node may still name the live path, so skip the comparison.
  const archived = relative.includes('/archive/')
  return {
    found: true,
    node: { status: field(node, 'status'), ...(archived ? {} : { specPathMatches: nodeSpec === relative }), depends },
  }
}

/**
 * Recompute the census for a spec on the HOST and map it to lint options. The pure
 * engine never runs the census; it only compares these host-supplied values
 * (census-stale / untouched-contradicted / census-impact-coverage / cross-scope-fanout).
 * P1 ships cross-scope-fanout in WARN mode; ERROR only after archive calibration.
 */
async function recomputeCensusForSpec(
  specRoot: XmlNode,
  repoRoot: string,
  opts: { fanoutMode: 'warn' | 'error'; fanoutThreshold: number; cascadeThreshold: number },
): Promise<CensusLintData | undefined> {
  const params = extractCensusParams(specRoot)
  if (params === undefined) return undefined
  const input: CensusInput = {
    repoRoot,
    baselineRef: params.ref,
    scopeDir: params.scopeDir,
    ...(params.ownerScope === undefined ? {} : { ownerScope: params.ownerScope }),
    deletedSymbols: params.deletedSymbols,
    deletedPaths: params.deletedPaths,
  }
  const result = await runCensusCached(input)
  const specCensusSet = { symbols: params.deletedSymbols, paths: params.deletedPaths }
  const gating = { fanoutMode: opts.fanoutMode, fanoutThreshold: opts.fanoutThreshold, cascadeThreshold: opts.cascadeThreshold }
  if (!result.ok) {
    return {
      refReachable: result.rule !== 'census-ref-unreachable',
      pathUnresolvable: result.rule === 'census-path-unresolvable' ? [result.message] : [],
      specCensusSet,
      ...gating,
    }
  }
  const output = result.output
  return {
    perScope: output.perScope.map((scope) => ({
      scope: scope.scope,
      hardCount: scope.hardCount,
      edges: scope.edges.map((edge) => ({ kind: edge.kind, source: edge.source, target: edge.target })),
    })),
    outputDigest: output.outputDigest,
    refReachable: true,
    specCensusSet,
    submodulePaths: output.submodules,
    ...gating,
  }
}

/** Submodule hits printed per gitlink by spec_guard_census; the full list is in the output object. */
const SUBMODULE_HITS_SHOWN = 20

/** `spec_guard_census`: the P1 host census tool (TS compiler API over a worktree). */
function createCensusTool(): ToolDefinitionFace {
  return {
    name: 'spec_guard_census',
    description: 'P1 host census: считает consumer-веер удаляемой/переименовываемой поверхности через TS compiler API over a git worktree at baselineRef. DI-aware usage (Nest constructor-param type annotations = runtime-import), edge kinds (runtime/type/schema-barrel/contract-barrel), scope partition + owner/test exclusion, canonical output-digest (pins analyzer version + resolution strategy). Возвращает perScope hard-edge consumers + digest. Хост-инструмент (typescript runtime dep + worktree); pure lint engine только сравнивает его вывод.',
    parameters: {
      type: 'object',
      properties: {
        repoRoot: { type: 'string', description: 'Absolute git root of the target repository.' },
        baselineRef: { type: 'string', description: 'Committed OID or resolvable rev (e.g. af92a878^); resolved to an OID first.' },
        scopeDir: { type: 'string', description: 'Package/repo ROOT (repo-relative), e.g. packages/domains/education-platform.' },
        ownerScope: { type: 'string', description: 'Scope declaring the deleted symbol; excluded from consumer fan-out.' },
        deletedSymbols: { type: 'array', items: { type: 'string' }, description: 'Symbols being removed.' },
        deletedPaths: { type: 'array', items: { type: 'string' }, description: 'Files being removed (host extracts their exports).' },
        currentRef: { type: 'string', description: 'Optional current OID for stale-impact drift comparison.' },
        includeSubmodules: { type: 'boolean', description: 'Default true: list gitlinks at the baseline and text-probe each populated submodule at its pinned OID. Submodule files are never in perScope (the census worktree does not populate them). false skips the probe and the output says gitlinks went unscanned.' },
      },
      required: ['repoRoot', 'baselineRef', 'scopeDir', 'deletedSymbols', 'deletedPaths'],
    },
    output: textOutput(),
    async execute(args: unknown): Promise<string> {
      const raw = args as Partial<CensusInput>
      if (typeof raw?.repoRoot !== 'string' || typeof raw?.baselineRef !== 'string' || typeof raw?.scopeDir !== 'string') {
        return '[census] repoRoot, baselineRef, scopeDir are required'
      }
      const input: CensusInput = {
        repoRoot: raw.repoRoot,
        baselineRef: raw.baselineRef,
        scopeDir: raw.scopeDir,
        ...(typeof raw.ownerScope === 'string' ? { ownerScope: raw.ownerScope } : {}),
        ...(typeof raw.currentRef === 'string' ? { currentRef: raw.currentRef } : {}),
        ...(typeof raw.includeSubmodules === 'boolean' ? { includeSubmodules: raw.includeSubmodules } : {}),
        deletedSymbols: Array.isArray(raw.deletedSymbols) ? raw.deletedSymbols.filter((s): s is string => typeof s === 'string') : [],
        deletedPaths: Array.isArray(raw.deletedPaths) ? raw.deletedPaths.filter((s): s is string => typeof s === 'string') : [],
      }
      let result: CensusResult
      try {
        result = await runCensusCached(input)
      } catch (error) {
        return `[census] failed: ${error instanceof Error ? error.message : String(error)}`
      }
      if (!result.ok) return `[census] ${result.rule}: ${result.message}`
      const output = result.output
      const lines: string[] = ['spec-guard census']
      lines.push(`resolvedOid: ${output.resolvedOid}`)
      lines.push(`analyzer: ${output.analyzer.name}@${output.analyzer.version} (${output.resolutionStrategy})`)
      lines.push(`outputDigest: ${output.outputDigest}`)
      lines.push(`production consumer scopes: ${output.perScope.length}`)
      for (const scope of output.perScope) {
        const kinds = scope.edges.map((edge) => edge.kind).join(',')
        lines.push(`  ${scope.scope}: hardCount=${scope.hardCount} files=${scope.files.length} [${kinds}]`)
      }
      if (output.advisory.length > 0) lines.push(`advisory (test/generated) edges: ${output.advisory.length}`)
      for (const note of output.coverage ?? []) lines.push(`coverage: ${note}`)
      const withHits = (output.submoduleScan ?? []).filter((entry) => entry.hits.length > 0)
      if (withHits.length > 0) {
        lines.push('submodule text hits (grep-verified, NOT in perScope or outputDigest):')
        for (const entry of withHits) {
          lines.push(`  ${entry.path}@${entry.oid.slice(0, 12)}:`)
          const shown = entry.hits.slice(0, SUBMODULE_HITS_SHOWN)
          for (const hit of shown) lines.push(`    ${hit.file}:${hit.line} ${hit.symbol}${hit.advisory ? ' (test/generated)' : ''}`)
          const hidden = entry.hits.length - shown.length
          if (hidden > 0 || entry.truncated) lines.push(`    … ${hidden}${entry.truncated ? '+' : ''} more`)
        }
      }
      return lines.join('\n')
    },
  }
}

/** `spec_guard_undeclared_deletion`: P4 commit gate (git diff vs plan deletes/renames). */
function createUndeclaredDeletionTool(): ToolDefinitionFace {
  return {
    name: 'spec_guard_undeclared_deletion',
    description: 'P4 commit gate: сравнивает фактический git diff (удаления/переименования) со structured deletion surface плана (<deletes>/<renames>). Удалённый/переименованный path, который план не объявил → undeclared-deletion (execution-time backstop для under-declaration, которую spec/plan lint не видит). Передай repoRoot, baselineRef (pinned OID плана), declaredPaths (plan <deletes>), declaredRenames (plan <renames>). headRef по умолчанию HEAD; WORKTREE включает uncommitted.',
    parameters: {
      type: 'object',
      properties: {
        repoRoot: { type: 'string' },
        baselineRef: { type: 'string', description: 'Pinned plan baseline OID/rev to diff from.' },
        headRef: { type: 'string', description: 'Diff target; default HEAD, or WORKTREE for uncommitted.' },
        declaredPaths: { type: 'array', items: { type: 'string' }, description: 'Plan <deletes> paths.' },
        declaredRenames: { type: 'array', items: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } } }, description: 'Plan <renames> from/to pairs.' },
      },
      required: ['repoRoot', 'baselineRef', 'declaredPaths'],
    },
    output: textOutput(),
    async execute(args: unknown): Promise<string> {
      const raw = args as Partial<UndeclaredDeletionInput>
      if (typeof raw?.repoRoot !== 'string' || typeof raw?.baselineRef !== 'string') {
        return '[undeclared-deletion] repoRoot and baselineRef are required'
      }
      const input: UndeclaredDeletionInput = {
        repoRoot: raw.repoRoot,
        baselineRef: raw.baselineRef,
        ...(typeof raw.headRef === 'string' ? { headRef: raw.headRef } : {}),
        declaredPaths: Array.isArray(raw.declaredPaths) ? raw.declaredPaths.filter((p): p is string => typeof p === 'string') : [],
        ...(Array.isArray(raw.declaredRenames) ? { declaredRenames: raw.declaredRenames.filter((r): r is { from: string; to: string } => typeof r?.from === 'string' && typeof r?.to === 'string') } : {}),
      }
      const result = checkUndeclaredDeletions(input)
      if (!result.ok) return `[undeclared-deletion] ${result.rule}: ${result.message}`
      const lines: string[] = ['spec-guard undeclared-deletion']
      lines.push(`diff deletions/renames: ${result.diffCount}; declared surface: ${result.declaredCount}`)
      if (result.undeclared.length === 0) {
        lines.push('OK: every diff deletion/rename is declared in the plan')
      } else {
        lines.push(`UNDECLARED: ${result.undeclared.length}`)
        for (const entry of result.undeclared) {
          lines.push(`  [${entry.kind}] ${entry.path}${entry.to === undefined ? '' : ` -> ${entry.to}`}`)
        }
      }
      return lines.join('\n')
    },
  }
}

/** `spec_guard_stale_impact`: P4 pre-flight drift gate (census baseline vs current). */
function createStaleImpactTool(): ToolDefinitionFace {
  return {
    name: 'spec_guard_stale_impact',
    description: 'P4 pre-flight drift gate: перезапускает census на pinned baseline и на currentRef; consumer scopes, появившиеся после baseline → stale-impact drift (repo ушёл между approval и execution). Два полных census прогона. Передай census input (repoRoot, baselineRef, scopeDir, ownerScope, deletedSymbols, deletedPaths) + currentRef.',
    parameters: {
      type: 'object',
      properties: {
        repoRoot: { type: 'string' },
        baselineRef: { type: 'string' },
        currentRef: { type: 'string', description: 'Current ref to compare against the pinned baseline.' },
        scopeDir: { type: 'string' },
        ownerScope: { type: 'string' },
        deletedSymbols: { type: 'array', items: { type: 'string' } },
        deletedPaths: { type: 'array', items: { type: 'string' } },
        renamedSymbols: { type: 'array', items: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } } } },
        renamedPaths: { type: 'array', items: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } } } },
      },
      required: ['repoRoot', 'baselineRef', 'currentRef', 'scopeDir', 'deletedSymbols', 'deletedPaths'],
    },
    output: textOutput(),
    async execute(args: unknown): Promise<string> {
      const raw = args as Partial<StaleImpactInput>
      if (typeof raw?.repoRoot !== 'string' || typeof raw?.baselineRef !== 'string' || typeof raw?.currentRef !== 'string' || typeof raw?.scopeDir !== 'string') {
        return '[stale-impact] repoRoot, baselineRef, currentRef, scopeDir are required'
      }
      const input: StaleImpactInput = {
        repoRoot: raw.repoRoot,
        baselineRef: raw.baselineRef,
        currentRef: raw.currentRef,
        scopeDir: raw.scopeDir,
        ...(typeof raw.ownerScope === 'string' ? { ownerScope: raw.ownerScope } : {}),
        deletedSymbols: Array.isArray(raw.deletedSymbols) ? raw.deletedSymbols.filter((s): s is string => typeof s === 'string') : [],
        deletedPaths: Array.isArray(raw.deletedPaths) ? raw.deletedPaths.filter((s): s is string => typeof s === 'string') : [],
        ...(Array.isArray(raw.renamedSymbols) ? { renamedSymbols: raw.renamedSymbols.filter((r): r is { from: string; to: string } => typeof r?.from === 'string' && typeof r?.to === 'string') } : {}),
        ...(Array.isArray(raw.renamedPaths) ? { renamedPaths: raw.renamedPaths.filter((r): r is { from: string; to: string } => typeof r?.from === 'string' && typeof r?.to === 'string') } : {}),
      }
      let result
      try {
        result = await computeStaleImpact(input)
      } catch (error) {
        return `[stale-impact] failed: ${error instanceof Error ? error.message : String(error)}`
      }
      if (!result.ok) return `[stale-impact] ${result.rule}: ${result.message}`
      const lines: string[] = ['spec-guard stale-impact']
      lines.push(`drift: ${result.drift}`)
      lines.push(`new consumer edges since baseline: ${result.newEdgeCount}`)
      lines.push(`new consumer scopes: ${result.newScopes.length}${result.newScopes.length > 0 ? ` [${result.newScopes.join(', ')}]` : ''}`)
      lines.push(`removed consumer scopes: ${result.removedScopes.length}${result.removedScopes.length > 0 ? ` [${result.removedScopes.join(', ')}]` : ''}`)
      lines.push(`removed declared paths (already moved/vanished at current): ${result.removedDeclaredPaths.length}${result.removedDeclaredPaths.length > 0 ? ` [${result.removedDeclaredPaths.join(', ')}]` : ''}`)
      lines.push(`baselineDigest: ${result.baselineDigest.slice(0, 16)}…  currentDigest: ${result.currentDigest.slice(0, 16)}…`)
      return lines.join('\n')
    },
  }
}

/** `spec_guard_amend_verify`: follow-up #2 — AMEND-GRANT delta auto-verification. */
/** Read one package directory into its pipeline state (host I/O; the derivation is state.ts). */
function readPackageState(dir: string, repoRoot: string): PackageState {
  const read = (name: string): string | undefined => {
    try {
      return readFileSync(join(dir, name), 'utf8')
    } catch {
      return undefined
    }
  }
  const specText = read('spec.xml')
  const planText = read('plan.xml')
  let approvals: ApprovalEntry[] = []
  try {
    approvals = parseApprovalsFile(read('approvals.json') ?? '').approvals
  } catch {
    approvals = []
  }
  const recorded = (artifact: string): string | undefined => approvals.filter((entry) => entry.artifact === artifact).pop()?.sha256
  const receiptsText = read('receipts.jsonl')
  const programNodeStatus = specText === undefined ? undefined : programLinkFor(specText, join(dir, 'spec.xml'), repoRoot)?.node?.status
  const relative = dir.startsWith(`${repoRoot}/`) ? dir.slice(repoRoot.length + 1) : dir
  return computePackageState({
    id: basename(dir),
    path: `${relative}/`,
    ...(specText === undefined ? {} : { specText, specSha256: sha256Hex(specText) }),
    ...(planText === undefined ? {} : { planText, planSha256: sha256Hex(planText) }),
    approved: { ...(recorded('spec.xml') === undefined ? {} : { spec: recorded('spec.xml') }), ...(recorded('plan.xml') === undefined ? {} : { plan: recorded('plan.xml') }) },
    receipts: receiptsText === undefined ? [] : parseReceiptsJsonl(receiptsText).receipts,
    ...(read('impact-addendum.xml') === undefined ? {} : { addendumText: read('impact-addendum.xml') }),
    ...(programNodeStatus === undefined ? {} : { programNodeStatus }),
  })
}

/**
 * `spec_guard_state`: the vv pipeline state of one package, or of every in-flight package
 * (spec or plan not applied) under .vvoc/specs/, rendered as the <vv_state> block vv-handoff
 * embeds. Read-only: package artifacts plus `git rev-parse HEAD`.
 */
function createStateTool(ctx: Context): ToolDefinitionFace {
  return {
    name: 'spec_guard_state',
    description: 'Read-only vv pipeline state as a <vv_state> XML block for vv-handoff and vv-spec Phase 0: per package the spec/plan status and whether the approval digest still matches (approved|stale|unverified), tier, verify profile, program node, amendments, task progress derived from receipts.jsonl (plan task <status> is digest-pinned and never carries progress), the current wave, failing tasks, open addenda, planned scenarios not yet passed, and the last receipt. Without path: every in-flight package under .vvoc/specs/ (archive excluded). Reads package artifacts and git HEAD only; never runs lint, census or tests.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Optional package directory .vvoc/specs/<id>/ (archive paths allowed). Omit for all in-flight packages.' },
      },
    },
    output: textOutput(),
    async execute(args: unknown, exec?: ToolExecFace): Promise<string> {
      try {
        const raw = args as { path?: unknown }
        const cwd = baseCwdFor(ctx, exec)
        const base = cwd ?? process.cwd()
        const repoRoot = gitRepoRoot(base) ?? base
        let dirs: string[]
        const requested = typeof raw?.path === 'string' ? raw.path.trim() : ''
        if (requested !== '') {
          const absolute = resolveToolPath(requested.replace(/\/(?:spec|plan)\.xml$/, ''), cwd)
          if (!existsSync(join(absolute, 'spec.xml')) && !existsSync(join(absolute, 'plan.xml'))) return `[spec-guard] state: no spec.xml/plan.xml in ${absolute}`
          dirs = [absolute]
        } else {
          const specsDir = join(repoRoot, '.vvoc', 'specs')
          dirs = existsSync(specsDir)
            ? readdirSync(specsDir).filter((name) => name !== 'archive').map((name) => join(specsDir, name))
              .filter((dir) => statSync(dir).isDirectory() && (existsSync(join(dir, 'spec.xml')) || existsSync(join(dir, 'plan.xml'))))
            : []
        }
        const states = dirs.map((dir) => readPackageState(dir, repoRoot))
          .filter((state) => requested !== '' || state.specStatus !== 'applied' || (state.planStatus !== 'applied' && state.planStatus !== 'missing'))
        let headOid: string | undefined
        try {
          headOid = execFileSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
        } catch {
          headOid = undefined
        }
        return renderVvState(states, { capturedAt: new Date().toISOString(), ...(headOid === undefined ? {} : { headOid }) })
      } catch (error) {
        return `[spec-guard] state failed: ${error instanceof Error ? error.message : String(error)}`
      }
    },
  }
}

/** Read one package directory into its metrics (host I/O; the derivation is metrics.ts). */
function readPackageMetrics(dir: string, archived: boolean, regressions = 0): PackageMetrics {
  const read = (name: string): string | undefined => {
    try {
      return readFileSync(join(dir, name), 'utf8')
    } catch {
      return undefined
    }
  }
  let amendmentDirs = 0
  try {
    amendmentDirs = readdirSync(join(dir, 'reviews')).filter((name) => /^amendment-\d+$/.test(name)).length
  } catch {
    amendmentDirs = 0
  }
  const receiptsText = read('receipts.jsonl')
  const optional = (key: string, value: string | undefined): Record<string, string> => (value === undefined ? {} : { [key]: value })
  return computePackageMetrics({
    id: basename(dir),
    archived,
    receipts: receiptsText === undefined ? [] : parseReceiptsJsonl(receiptsText).receipts,
    amendmentDirs,
    regressions,
    ...optional('specText', read('spec.xml')),
    ...optional('planText', read('plan.xml')),
    ...optional('addendumText', read('impact-addendum.xml')),
    ...optional('grantsText', read('reviews/grants.md')),
  })
}

/**
 * `spec_guard_metrics`: package metrics over the live and archived spec packages — red receipts by
 * where they were caught, actor runs, addenda by authority, grants, amendments, and the census
 * fan-out table that calibrates cross-scope-fanout. Read-only and recomputed on every call.
 */
function createMetricsTool(ctx: Context, overlayPath: string): ToolDefinitionFace {
  return {
    name: 'spec_guard_metrics',
    description: 'Read-only vv pipeline metrics from package artifacts: red receipts by where they were caught (e2e, probe, test, typecheck, lint, build, overlay, other), actor runs, impact addenda by authority, GRANT / AMEND-GRANT lines, spec amendments, execution span (first to last receipt, hours), and outcomes by census fan-out bucket (the evidence for calibrating cross-scope-fanout) and by tier. scope: all (default) | live | archive; path: one package instead; format: summary (default) | jsonl (one JSON object per package).',
    parameters: {
      type: 'object',
      properties: {
        scope: { type: 'string', enum: ['all', 'live', 'archive'], description: 'Which packages under .vvoc/specs/ to include. Default all.' },
        path: { type: 'string', description: 'Optional single package directory; overrides scope.' },
        format: { type: 'string', enum: ['summary', 'jsonl'], description: 'summary (default) or jsonl.' },
      },
    },
    output: textOutput(),
    async execute(args: unknown, exec?: ToolExecFace): Promise<string> {
      try {
        const raw = args as { scope?: unknown; path?: unknown; format?: unknown }
        const cwd = baseCwdFor(ctx, exec)
        const base = cwd ?? process.cwd()
        const repoRoot = gitRepoRoot(base) ?? base
        const specsDir = join(repoRoot, '.vvoc', 'specs')
        const packageDirs = (dir: string): string[] => (existsSync(dir)
          ? readdirSync(dir).filter((name) => name !== 'archive').map((name) => join(dir, name))
            .filter((path) => statSync(path).isDirectory() && (existsSync(join(path, 'spec.xml')) || existsSync(join(path, 'plan.xml'))))
            .sort()
          : [])
        const requested = typeof raw?.path === 'string' ? raw.path.trim() : ''
        let entries: Array<{ dir: string; archived: boolean }>
        if (requested !== '') {
          const absolute = resolveToolPath(requested.replace(/\/(?:spec|plan)\.xml$/, ''), cwd)
          if (!existsSync(join(absolute, 'spec.xml')) && !existsSync(join(absolute, 'plan.xml'))) return `[spec-guard] metrics: no spec.xml/plan.xml in ${absolute}`
          entries = [{ dir: absolute, archived: absolute.includes('/archive/') }]
        } else {
          const scope = raw?.scope === 'live' || raw?.scope === 'archive' ? raw.scope : 'all'
          entries = [
            ...(scope === 'archive' ? [] : packageDirs(specsDir).map((dir) => ({ dir, archived: false }))),
            ...(scope === 'live' ? [] : packageDirs(join(specsDir, 'archive')).map((dir) => ({ dir, archived: true }))),
          ]
        }
        // Escaped regressions: every scenario <scenario-guards><regression-of> and spec <regression-of>
        // that names a package. Counted over the whole repo, not just the selected packages.
        let gates: QualityGates | undefined
        try {
          gates = parseQualityGates(readFileSync(join(repoRoot, overlayPath), 'utf8'))
        } catch {
          gates = undefined
        }
        const scenarios = gates === undefined ? [] : scenarioIndexFor(repoRoot, gates)
        const regressionRefs = [
          ...scenarios.flatMap((entry) => entry.regressionOf),
          ...[...packageDirs(specsDir), ...packageDirs(join(specsDir, 'archive'))].flatMap((dir) => {
            try {
              const match = /<regression-of>([^<]*)<\/regression-of>/.exec(readFileSync(join(dir, 'spec.xml'), 'utf8'))
              return match === null ? [] : [match[1].trim()]
            } catch {
              return []
            }
          }),
        ].map((value) => value.replace(/\/+$/, '').split('/').pop() ?? value).filter((value) => value !== '')
        const regressionsOf = (dir: string): number => {
          const id = basename(dir)
          return regressionRefs.filter((ref) => id === ref || id.startsWith(`${ref}-`)).length
        }
        const metrics = entries.map((entry) => readPackageMetrics(entry.dir, entry.archived, regressionsOf(entry.dir)))
        if (raw?.format === 'jsonl') return metrics.map((entry) => JSON.stringify(entry)).join('\n')
        const stats = gates === undefined ? undefined : {
          total: scenarios.length,
          guarded: scenarios.filter((entry) => entry.guarded).length,
          critical: scenarios.filter((entry) => entry.critical).length,
          regressionScenarios: scenarios.filter((entry) => entry.regressionOf.length > 0).length,
        }
        return renderMetrics(metrics, summarizeMetrics(metrics), stats)
      } catch (error) {
        return `[spec-guard] metrics failed: ${error instanceof Error ? error.message : String(error)}`
      }
    },
  }
}

function createAmendVerifyTool(): ToolDefinitionFace {
  return {
    name: 'spec_guard_amend_verify',
    description: 'P4 Path A enforcement: machine-checks an AMEND-GRANT. With beforeText+afterText only, computes the canonical delta digest + before/after digests to record in the grant. With delta/planBefore/planAfter also given, verifies the applied plan change matches the granted delta AND before/after digests (a small granted delta cannot sneak a larger change)..delta = sha256 of the canonical line diff of plan bytes.',
    parameters: {
      type: 'object',
      properties: {
        beforeText: { type: 'string', description: 'Plan bytes before the amendment.' },
        afterText: { type: 'string', description: 'Plan bytes after the amendment.' },
        delta: { type: 'string', description: 'Granted delta digest (sha256:<hex> or bare hex).' },
        planBefore: { type: 'string', description: 'Granted plan-before digest.' },
        planAfter: { type: 'string', description: 'Granted plan-after digest.' },
      },
      required: ['beforeText', 'afterText'],
    },
    output: textOutput(),
    async execute(args: unknown): Promise<string> {
      const raw = args as { beforeText?: unknown; afterText?: unknown; delta?: unknown; planBefore?: unknown; planAfter?: unknown }
      if (typeof raw?.beforeText !== 'string' || typeof raw?.afterText !== 'string') {
        return '[amend-verify] beforeText and afterText are required'
      }
      const strip = (value: unknown): string => (typeof value === 'string' ? value.replace(/^sha256:/, '') : '')
      const hasGrant = typeof raw.delta === 'string' || typeof raw.planBefore === 'string' || typeof raw.planAfter === 'string'
      if (!hasGrant) {
        const delta = amendDeltaDigest(raw.beforeText, raw.afterText)
        const result = verifyAmendGrant(raw.beforeText, raw.afterText, { delta, planBefore: '', planAfter: '' })
        return ['spec-guard amend-verify (compute)', `delta: sha256:${delta}`, `plan-before: ${result.computed.before}`, `plan-after: ${result.computed.after}`].join('\n')
      }
      const result = verifyAmendGrant(raw.beforeText, raw.afterText, {
        delta: strip(raw.delta),
        planBefore: strip(raw.planBefore),
        planAfter: strip(raw.planAfter),
      })
      const lines: string[] = ['spec-guard amend-verify']
      lines.push(result.ok ? 'OK: applied change matches the AMEND-GRANT' : `MISMATCH: ${result.mismatches.join(', ')}`)
      lines.push(`computed delta: sha256:${result.computed.delta}`)
      return lines.join('\n')
    },
  }
}

/** `spec_guard_grace`: follow-up #2 — verify GRACE contracts + surface at-risk invariants. */
function createGraceTool(): ToolDefinitionFace {
  return {
    name: 'spec_guard_grace',
    description: 'GRACE→инварианты: превращает GRACE из документации в верифицируемый элемент. Режим check: читает файл, проверяет MODULE_MAP↔public surface (TS API или file-level fallback) и import-ban инварианты против реального кода, классифицирует остальные как behavioral. Режим at-risk: по repoRoot+scopeDir+changedSymbols находит инварианты, упоминающие изменяемые символы. Режим audit: структурный аудит пакета по ВСЕМ машинно-проверяемым обещаниям GRACE-спеки (unpaired-marker, module-map-drift, module-map-missing, complexity-blocks, complexity-missing, use-case-shape, invariant-multi-rule) с baseline-ratchet: существующий долг не валит, НОВОЕ нарушение валит. Режим accept: записывает текущий долг в baseline (явный акт, только по команде).',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Source file to check (mode check).' },
        repoRoot: { type: 'string', description: 'Repo root (all scoped modes).' },
        scopeDir: { type: 'string', description: 'Package dir to scan (modes at-risk and audit).' },
        changedSymbols: { type: 'array', items: { type: 'string' }, description: 'Symbols being changed (mode at-risk).' },
        mode: { type: 'string', enum: ['check', 'at-risk', 'audit', 'accept', 'normalize'], description: 'Explicit mode; inferred from the arguments when omitted.' },
        apply: { type: 'boolean', description: 'Mode normalize: write the rewrite (default false = dry-run).' },
        baselinePath: { type: 'string', description: 'Baseline file for audit (default .vvoc/grace-baseline.json under repoRoot).' },
      },
      required: [],
    },
    output: textOutput(),
    async execute(args: unknown): Promise<string> {
      const raw = args as { path?: unknown; repoRoot?: unknown; scopeDir?: unknown; changedSymbols?: unknown; mode?: unknown; baselinePath?: unknown; apply?: unknown }
      const explicitMode = typeof raw?.mode === 'string' ? raw.mode : undefined
      // mode normalize: rewrite legacy GRACE headers into the canonical dialect (markers only).
      if (explicitMode === 'normalize') {
        if (typeof raw?.repoRoot !== 'string' || typeof raw?.scopeDir !== 'string') {
          return '[grace] repoRoot and scopeDir are required for normalize'
        }
        return runGraceNormalize(raw.repoRoot, raw.scopeDir, raw.apply === true)
      }
      // mode audit / accept: structural audit of a whole scope with baseline-ratchet.
      if (explicitMode === 'audit' || explicitMode === 'accept') {
        if (typeof raw?.repoRoot !== 'string' || typeof raw?.scopeDir !== 'string') {
          return '[grace] repoRoot and scopeDir are required for audit/accept'
        }
        return runGraceAudit(raw.repoRoot, raw.scopeDir, explicitMode, typeof raw.baselinePath === 'string' ? raw.baselinePath : undefined)
      }
      // mode check: a single file
      if (typeof raw?.path === 'string') {
        const absolute = resolveToolPath(raw.path, undefined)
        if (!existsSync(absolute)) return `[grace] cannot read ${absolute}`
        const text = readFileSync(absolute, 'utf8')
        let actualExports: string[] | undefined
        let factual = false
        if (typeof raw.repoRoot === 'string' && typeof raw.scopeDir === 'string') {
          try {
            const { program, checker } = createScopeProgram(raw.repoRoot, raw.scopeDir)
            actualExports = tsPublicSurface(program, checker, absolute)
            factual = true
          } catch {
            actualExports = undefined
          }
        }
        const result = checkGrace(text, actualExports)
        return formatGraceCheck(absolute, result, factual)
      }
      // mode at-risk: scan a scope for invariants mentioning changed symbols
      if (typeof raw?.repoRoot === 'string' && typeof raw?.scopeDir === 'string' && Array.isArray(raw.changedSymbols)) {
        const repoRoot = raw.repoRoot
        const symbols = raw.changedSymbols.filter((s): s is string => typeof s === 'string')
        const root = join(repoRoot, raw.scopeDir)
        if (!existsSync(root)) return `[grace] scopeDir not found: ${root}`
        const files: Array<{ path: string; text: string }> = []
        const walk = (dir: string): void => {
          for (const entry of readdirSync(dir)) {
            if (entry === 'node_modules' || entry.startsWith('.')) continue
            const full = join(dir, entry)
            const st = statSync(full)
            if (st.isDirectory()) walk(full)
            else if (/\.(ts|tsx|vue)$/.test(entry) && !/\.test\.|\.spec\.|__tests__/.test(full)) {
              files.push({ path: full.slice(repoRoot.length + 1), text: readFileSync(full, 'utf8') })
            }
          }
        }
        walk(root)
        const risky = atRiskInvariants(files, symbols)
        const lines: string[] = [`spec-guard grace at-risk (symbols: ${symbols.join(', ')})`]
        lines.push(`scanned ${files.length} source files; at-risk invariants: ${risky.length}`)
        for (const item of risky.slice(0, 40)) {
          lines.push(`  [${item.class}] ${item.path}: ${item.invariant}`)
        }
        const behavioral = risky.filter(r => r.class === 'behavioral').length
        lines.push(`behavioral (require executable verification): ${behavioral}; structural (auto-checkable): ${risky.length - behavioral}`)
        return lines.join('\n')
      }
      return '[grace] provide path (mode check) or repoRoot+scopeDir+changedSymbols (mode at-risk)'
    },
  }
}

/**
 * `spec_guard_grace` mode=normalize: rewrite legacy GRACE headers into the canonical dialect.
 *
 * Dry-run by default; only `apply=true` writes. TWO hard guards before any write, because this
 * edits source files that agents depend on:
 *  - the rewrite must be idempotent (a second pass changes nothing), otherwise it would keep
 *    appending markers;
 *  - the parsed content (purpose, map entries, invariant count) must be IDENTICAL before and
 *    after, so markers are the only thing that moves. A file whose content would change is
 *    reported as skipped, never written.
 */
function runGraceNormalize(repoRoot: string, scopeDir: string, apply: boolean): string {
  const root = resolvePath(repoRoot, scopeDir)
  if (!existsSync(root)) return `[grace] scopeDir not found: ${root}`
  const targets: Array<{ absolute: string; relative: string; before: string; after: string }> = []
  const skipped: Array<{ relative: string; reason: string }> = []

  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      if (entry === 'node_modules' || entry === 'dist' || entry.startsWith('.git')) continue
      const full = join(dir, entry)
      const st = statSync(full)
      if (st.isDirectory()) {
        walk(full)
        continue
      }
      if (!/\.(ts|tsx|vue)$/.test(entry)) continue
      const text = readFileSync(full, 'utf8')
      if (!isLegacyGraceDialect(text)) continue
      const relative = full.slice(resolvePath(repoRoot).length + 1).split(pathSep).join('/')
      const normalized = normalizeLegacyGraceHeader(text)
      if (!normalized.changed) {
        skipped.push({ relative, reason: 'no section header recognized' })
        continue
      }
      if (normalizeLegacyGraceHeader(normalized.text).changed) {
        skipped.push({ relative, reason: 'not idempotent — would keep appending markers' })
        continue
      }
      const before = parseGrace(text)
      const after = parseGrace(normalized.text)
      // Content must not be LOST. Enrichment is allowed and expected: ending a legacy section at
      // the right place can bring a trailing entry (e.g. a COMPUTED name after the map) back into
      // the parsed set. A DROP is what would mean the rewrite ate something.
      const identical =
        before.purpose === after.purpose &&
        before.depends === after.depends &&
        after.invariants.length >= before.invariants.length &&
        before.moduleMap.every((name) => after.moduleMap.includes(name))
      if (!identical) {
        skipped.push({ relative, reason: 'parsed content would be lost — refusing to write' })
        continue
      }
      targets.push({ absolute: full, relative, before: text, after: normalized.text })
    }
  }
  walk(root)

  if (apply) {
    for (const target of targets) writeFileSync(target.absolute, target.after, 'utf8')
  }

  const added = targets.reduce((sum, target) => sum + (target.after.split('\n').length - target.before.split('\n').length), 0)
  const lines: string[] = [
    `spec-guard grace normalize: ${scopeDir} (${apply ? 'APPLIED' : 'dry-run — pass apply=true to write'})`,
    `legacy files to normalize: ${targets.length}; skipped: ${skipped.length}; marker lines added: ${added}`,
  ]
  for (const target of targets.slice(0, 30)) lines.push(`  ${apply ? 'rewrote' : 'would rewrite'} ${target.relative}`)
  if (targets.length > 30) lines.push(`  ... and ${targets.length - 30} more`)
  for (const skip of skipped.slice(0, 10)) lines.push(`  SKIP ${skip.relative}: ${skip.reason}`)
  if (!apply && targets.length > 0) lines.push('Re-run with apply=true to write. Content is verified identical before and after.')
  return lines.join('\n')
}

/**
 * `spec_guard_grace` audit/accept: walk a scope, audit every GRACE file, and gate on
 * REGRESSIONS against the recorded baseline.
 *
 * The corpus carries thousands of pre-existing violations (255 unpaired markers, 258 missing
 * complexity scores, 346 non-AAG use cases, ...). Failing on all of them would make the gate
 * unusable and it would be disabled, so existing debt is recorded once via `accept` and only
 * NEW violations fail from then on. Pruning is automatic: fixed debt disappears from the
 * baseline, so it cannot silently return.
 */
function runGraceAudit(repoRoot: string, scopeDir: string, mode: 'audit' | 'accept', baselineOverride?: string): string {
  const root = resolvePath(repoRoot, scopeDir)
  if (!existsSync(root)) return `[grace] scopeDir not found: ${root}`
  const baselinePath = baselineOverride !== undefined ? resolvePath(repoRoot, baselineOverride) : join(repoRoot, '.vvoc', 'grace-baseline.json')

  const results: ReturnType<typeof auditGraceFile>[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      if (entry === 'node_modules' || entry === 'dist' || entry.startsWith('.git')) continue
      const full = join(dir, entry)
      const st = statSync(full)
      if (st.isDirectory()) walk(full)
      else if (/\.(ts|tsx|vue)$/.test(entry)) {
        const relative = full.slice(resolvePath(repoRoot).length + 1).split(pathSep).join('/')
        results.push(auditGraceFile(relative, readFileSync(full, 'utf8')))
      }
    }
  }
  walk(root)

  const graced = results.filter((result) => result.hasGrace)
  const counts: Record<string, number> = {}
  const filesByRule: Record<string, number> = {}
  for (const result of graced) {
    for (const [rule, count] of Object.entries(result.counts)) {
      counts[rule] = (counts[rule] ?? 0) + count
      filesByRule[rule] = (filesByRule[rule] ?? 0) + 1
    }
  }

  if (mode === 'accept') {
    const baseline = graceBaselineFromAudits(graced)
    mkdirSync(dirname(baselinePath), { recursive: true })
    writeFileSync(baselinePath, serializeGraceBaseline(baseline), 'utf8')
    const total = Object.values(counts).reduce((sum, value) => sum + value, 0)
    return [
      `spec-guard grace accept: recorded existing debt in ${baselinePath}`,
      `graced files: ${graced.length}; accepted findings: ${total} in ${Object.keys(baseline.files).length} files`,
      ...Object.entries(counts).sort().map(([rule, count]) => `  ${rule}: ${count} (${filesByRule[rule]} files)`),
    ].join('\n')
  }

  let baseline: ReturnType<typeof parseGraceBaseline> = { version: GRACE_BASELINE_VERSION, files: {} }
  let staleBaselineVersion = false
  if (existsSync(baselinePath)) {
    baseline = parseGraceBaseline(readFileSync(baselinePath, 'utf8'))
    // A v1 baseline carries keys from the prose-detecting detector and from the collapsed
    // complexity keys; matching them against v2 findings would be a silent lie either way.
    if (baseline.version !== GRACE_BASELINE_VERSION) {
      staleBaselineVersion = true
      baseline = { version: GRACE_BASELINE_VERSION, files: {} }
    }
  }
  const regressions: Array<{ path: string; rule: string; message: string }> = []
  let accepted = 0
  let pruned: ReturnType<typeof parseGraceBaseline> = { version: GRACE_BASELINE_VERSION, files: { ...baseline.files } }
  for (const result of graced) {
    const split = applyGraceBaseline(result, pruned, result.path)
    for (const finding of split.regressions) regressions.push({ path: result.path, rule: finding.rule, message: finding.message })
    accepted += split.accepted.length
    pruned = split.baseline
  }

  const lines: string[] = [
    `spec-guard grace audit: ${scopeDir}`,
    `graced files: ${graced.length}; accepted debt: ${accepted}; REGRESSIONS: ${regressions.length}`,
  ]
  for (const [rule, count] of Object.entries(counts).sort()) lines.push(`  ${rule}: ${count} (${filesByRule[rule]} files)`)
  if (staleBaselineVersion) {
    lines.push(`baseline: v1 format at ${baselinePath} is INVALID for this detector (format v${GRACE_BASELINE_VERSION}); run mode=accept once to record the current debt`)
  } else if (baselinePath !== undefined && Object.keys(baseline.files).length === 0 && accepted === 0) {
    lines.push('baseline: none recorded — every finding counts as a regression until `mode=accept` runs once')
  }
  for (const regression of regressions.slice(0, 40)) lines.push(`  REGRESSION [${regression.rule}] ${regression.path}: ${regression.message}`)
  if (regressions.length > 40) lines.push(`  ... and ${regressions.length - 40} more`)
  if (regressions.length === 0) lines.push('VERDICT: no GRACE regressions (existing debt is baselined, not ignored)')
  return lines.join('\n')
}

function formatGraceCheck(path: string, result: GraceCheckResult, factual = false): string {
  const lines: string[] = [`spec-guard grace check: ${path}`]
  if (!result.hasGrace) {
    lines.push('no GRACE contract found')
    return lines.join('\n')
  }
  if (result.moduleMap) {
    const { missing, extra } = result.moduleMap
    const basis = factual ? 'public surface (TS API)' : 'file-level exports (regex, informational)'
    if (missing.length === 0 && extra.length === 0) lines.push(`MODULE_MAP ↔ ${basis}: OK`)
    else lines.push(`MODULE_MAP ↔ ${basis} MISMATCH: missing=[${missing.join(',')}] extra=[${extra.join(',')}]`)
  }
  if (result.importBanViolations.length === 0) lines.push('import-ban invariants: OK')
  else for (const v of result.importBanViolations) lines.push(`IMPORT-BAN VIOLATION: "${v.invariant}" — imports [${v.matchingImports.join(',')}]`)
  lines.push(`structural invariants: ${result.structuralInvariants.length}; behavioral (require tests/e2e): ${result.behavioralInvariants.length}`)
  for (const b of result.behavioralInvariants.slice(0, 10)) lines.push(`  [behavioral] ${b}`)
  return lines.join('\n')
}

/** `spec_guard_invariant_tests`: invariant→property-test — generate verification obligations. */
function createInvariantTestsTool(): ToolDefinitionFace {
  return {
    name: 'spec_guard_invariant_tests',
    description: 'invariant→property-test: замыкает поведенческую верификацию. По repoRoot+scopeDir+changedSymbols находит at-risk GRACE инварианты и генерирует verification obligations: import-ban уже auto-checked; behavioral/reference-ban → property-test scaffold (it.todo, трекается) + invariant-verification.xml ledger (IV-NNN, status pending). Scaffold — obligation + отправная точка, НЕ авто-корректный тест: тело теста пишет агент/человек, затем status→verified с evidence. Plan-close блокируется на pending (unverified-invariant). Возвращает ledger XML + scaffolds для записи в пакет.',
    parameters: {
      type: 'object',
      properties: {
        repoRoot: { type: 'string' },
        scopeDir: { type: 'string' },
        changedSymbols: { type: 'array', items: { type: 'string' } },
      },
      required: ['repoRoot', 'scopeDir', 'changedSymbols'],
    },
    output: textOutput(),
    async execute(args: unknown): Promise<string> {
      const raw = args as { repoRoot?: unknown; scopeDir?: unknown; changedSymbols?: unknown }
      if (typeof raw?.repoRoot !== 'string' || typeof raw?.scopeDir !== 'string' || !Array.isArray(raw.changedSymbols)) {
        return '[invariant-tests] repoRoot, scopeDir, changedSymbols are required'
      }
      const repoRoot = raw.repoRoot
      const symbols = raw.changedSymbols.filter((s): s is string => typeof s === 'string')
      const root = join(repoRoot, raw.scopeDir)
      if (!existsSync(root)) return `[invariant-tests] scopeDir not found: ${root}`
      const files: Array<{ path: string; text: string }> = []
      const walk = (dir: string): void => {
        for (const entry of readdirSync(dir)) {
          if (entry === 'node_modules' || entry.startsWith('.')) continue
          const full = join(dir, entry)
          const st = statSync(full)
          if (st.isDirectory()) walk(full)
          else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.|\.spec\.|__tests__/.test(full)) {
            files.push({ path: full.slice(repoRoot.length + 1), text: readFileSync(full, 'utf8') })
          }
        }
      }
      walk(root)
      const risky = atRiskInvariants(files, symbols)
      const obligations = invariantObligations(risky)
      const behavioral = obligations.filter(o => o.checkType === 'behavioral-test')
      const lines: string[] = [`spec-guard invariant-tests (symbols: ${symbols.join(', ')})`]
      lines.push(`at-risk invariants: ${obligations.length}; import-ban auto-checked: ${obligations.length - behavioral.length}; behavioral obligations: ${behavioral.length}`)
      // Ledger XML for the package.
      lines.push('', '--- invariant-verification.xml ---')
      lines.push('<invariant-verification>')
      for (const o of behavioral) {
        lines.push(`  <${o.id}>`)
        lines.push(`    <invariant>${escapeXml(o.invariant)}</invariant>`)
        lines.push(`    <module>${escapeXml(o.module)}</module>`)
        lines.push(`    <test-path></test-path>`)
        lines.push(`    <status>pending</status>`)
        lines.push(`    <evidence></evidence>`)
        lines.push(`  </${o.id}>`)
      }
      lines.push('</invariant-verification>')
      for (const o of behavioral.slice(0, 10)) {
        lines.push('', `--- scaffold ${o.id} (${o.module}) ---`, o.scaffold ?? '')
      }
      return lines.join('\n')
    },
  }
}

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

// ── Tool registration ───────────────────────────────────────────────────────

/** `spec_guard_lint`: the deterministic probe over one package or XML file. */

/** YYYY-MM-DD of the nearest .vvoc/specs package directory in a path (archive suffixes allowed). */
export function packageDateOf(path: string): string | undefined {
  const segments = path.replace(/\\/g, '/').split('/').reverse()
  for (const segment of segments) {
    const match = /^(\d{4}-\d{2}-\d{2})-/.exec(segment)
    if (match !== null) return match[1]
  }
  return undefined
}

/** <guard-scenario> paths of a lesson file (whitespace-separated, possibly several elements). */
function lessonGuardScenarios(text: string): string[] {
  const out: string[] = []
  for (const match of text.matchAll(/<guard-scenario>([\s\S]*?)<\/guard-scenario>/g)) {
    out.push(...(match[1] ?? '').split(/\s+/).map((value) => value.trim()).filter((value) => value !== ''))
  }
  return out
}

/** Every *.md scenario directly under the gate's scenario dirs, with its <scenario-guards> header. */
function scenarioIndexFor(repoRoot: string, gates: QualityGates): ScenarioIndexEntry[] {
  const out: ScenarioIndexEntry[] = []
  for (const dir of gates.scenarioDirs) {
    const absolute = join(repoRoot, dir)
    if (!existsSync(absolute)) continue
    for (const name of readdirSync(absolute).filter((entry) => entry.endsWith('.md') && entry.toLowerCase() !== 'readme.md').sort()) {
      try {
        out.push(parseScenarioGuards(`${dir.replace(/\/+$/, '')}/${name}`, readFileSync(join(absolute, name), 'utf8')))
      } catch {
        // unreadable scenario: it simply does not join the index
      }
    }
  }
  return out
}

const SOURCE_FILE_RE = /\.(?:[cm]?[jt]sx?|vue)$/
const TEST_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)__tests__\//

/**
 * Spec <paths> source files (non-delete; directories walked, at most 400 files) whose text calls a
 * persisted-state API. A plain substring scan: false positives cost a <persisted-state> declaration.
 */
function persistedStateFilesFor(specText: string, repoRoot: string, gates: QualityGates): string[] {
  let root: XmlNode
  try {
    root = parseXmlLite(specText)
  } catch {
    return []
  }
  const apis = gates.persistedStateApis
  const pathsEl = root.children.find((child) => child.name === 'paths')
  const declared = (pathsEl?.children ?? [])
    .filter((entry) => (entry.children.find((child) => child.name === 'role')?.text ?? '').trim() !== 'delete')
    .map((entry) => (entry.children.find((child) => child.name === 'path')?.text ?? '').trim().replace(/^\.\//, '').replace(/\/+$/, ''))
    .filter((path) => path !== '' && !/[*?{]/.test(path))
  const files: string[] = []
  const walk = (relative: string): void => {
    if (files.length >= 400) return
    const absolute = join(repoRoot, relative)
    let stats
    try {
      stats = statSync(absolute)
    } catch {
      return
    }
    if (stats.isDirectory()) {
      if (/(?:^|\/)(?:node_modules|dist|\.git)$/.test(relative)) return
      for (const name of readdirSync(absolute).sort()) walk(`${relative}/${name}`)
    } else if (SOURCE_FILE_RE.test(relative) && !TEST_FILE_RE.test(relative)) {
      files.push(relative)
    }
  }
  for (const path of declared) walk(path)
  return files.filter((file) => {
    try {
      const text = readFileSync(join(repoRoot, file), 'utf8')
      return apis.some((api) => text.includes(api))
    } catch {
      return false
    }
  })
}

/** reviews/**\/*.md of a package (package-relative paths), bounded to 200 files. */
function reviewTextsFor(packageDir: string): Array<{ path: string; text: string }> {
  const out: Array<{ path: string; text: string }> = []
  const walk = (relative: string): void => {
    const absolute = join(packageDir, relative)
    let names: string[]
    try {
      names = readdirSync(absolute).sort()
    } catch {
      return
    }
    for (const name of names) {
      if (out.length >= 200) return
      const child = `${relative}/${name}`
      try {
        if (statSync(join(packageDir, child)).isDirectory()) walk(child)
        else if (name.endsWith('.md')) out.push({ path: child, text: readFileSync(join(packageDir, child), 'utf8') })
      } catch {
        // unreadable review file: skip
      }
    }
  }
  walk('reviews')
  return out
}

/** Gate settings the lint host needs (spec_guard_lint and the lint gate of spec_guard_approve). */
interface LintGating { fanoutMode: 'warn' | 'error'; fanoutThreshold: number; cascadeThreshold: number; maxBlockingObligations?: number; overlayPath: string }

interface ArtifactLintResult { name: string; path: string; text: string; verdict: LintVerdict }

/**
 * Host side of one lint run: read the package sidecars and repo context (approvals, receipts,
 * census, overlay tier policy and quality gates, lessons, the e2e scenario index, persisted-state
 * scan, reviews and coverage gaps) and lint each artifact. `read` resolves a path the way the
 * caller's tool does (session fs for spec_guard_lint, the local disk for spec_guard_approve).
 */
async function lintArtifacts(
  read: (path: string) => Promise<string>,
  files: Array<{ name: string; path: string }>,
  packagePath: string,
  absolutePackagePath: string,
  gating: LintGating,
  extraOptions: Partial<PlanLintOptions> = {},
): Promise<{ prelude: string[]; results: ArtifactLintResult[] }> {
  const prelude: string[] = []
  const results: ArtifactLintResult[] = []
      // §K: the sidecar is a host-side read; the engine only sees parsed entries.
      let approvalEntries: ApprovalEntry[] = []
      let supersededEntries: ApprovalEntry[] = []
      let approvalSidecarPresent = false
      try {
        const sidecarText = await read(packageSidecarPath(packagePath, 'approvals.json'))
        approvalSidecarPresent = true
        try {
          const sidecar = parseApprovalsFile(sidecarText)
          approvalEntries = sidecar.approvals
          supersededEntries = sidecar.superseded
        } catch {
          // Corrupt sidecar: behave like a pre-§K package (approval-unverified
          // warning) instead of failing the whole lint.
          approvalEntries = []
        }
      } catch {
        // No approvals.json: pre-§K packages stay valid, just unverified.
      }

      // §L: receipts are only needed for plan.xml, but reading once per call is cheap.
      let receipts: ReceiptLike[] = []
      const receiptWarnings: Array<{ rule: string; message: string }> = []
      try {
        const parsed = parseReceiptsJsonl(await read(packageSidecarPath(packagePath, 'receipts.jsonl')))
        receipts = parsed.receipts
        for (const malformed of parsed.malformed) {
          receiptWarnings.push({ rule: 'receipt-malformed', message: `receipts.jsonl line ${malformed.line}: ${malformed.error}` })
        }
      } catch {
        // No receipts.jsonl: only applied plans (or explicit checkReceipts) require receipts.
      }

      let specText: string | undefined
      const spec = files.find((file) => file.name === 'spec.xml')
      if (spec !== undefined) {
        try {
          specText = await read(spec.path)
        } catch {
          prelude.push(`[spec-guard] cannot read ${spec.path}`)
        }
      } else if (files.some((file) => file.name === 'plan.xml')) {
        // A plan linted on its own still reads its sibling spec (coverage, lifecycle, lessons).
        try {
          specText = await read(`${packagePath.replace(/\/+$/, '')}/spec.xml`)
        } catch {
          specText = undefined
        }
      }

      // P1: the HOST recomputes the census for the spec (host/engine split). The
      // pure engine only compares these values; it never runs the census itself.
      let censusData: CensusLintData | undefined
      let tierPolicy: RepoTierPolicy | undefined
      const repoRoot = gitRepoRoot(absolutePackagePath)
      if (specText !== undefined) {
        try {
          const specRoot = parseXmlLite(specText)
          if (repoRoot !== undefined) censusData = await recomputeCensusForSpec(specRoot, repoRoot, gating)
        } catch {
          // spec unparsable: lintSpec reports it; census-dependent rules degrade.
        }
      }
      // tier-floor / verify-profile: the repo overlay is the single source of the path
      // signals; without it (or with an unparsable section) those checks stay silent.
      let qualityGates: QualityGates | undefined
      if (repoRoot !== undefined) {
        try {
          const overlayText = await read(join(repoRoot, gating.overlayPath))
          qualityGates = parseQualityGates(overlayText)
          tierPolicy = parseRepoTierPolicy(overlayText)
        } catch {
          tierPolicy = undefined
          prelude.push(`[spec-guard] no tier policy: ${gating.overlayPath} unreadable or its <tier-signals> unparsable (tier-floor unchecked)`)
        }
      }

      // lesson-ref / lesson-unreferenced / lesson-carry: the repo lessons index, with file existence.
      let lessonIndex: LessonIndexEntry[] | undefined
      if (repoRoot !== undefined && existsSync(join(repoRoot, '.vvoc/lessons/index.xml'))) {
        lessonIndex = parseLessonIndex(readFileSync(join(repoRoot, '.vvoc/lessons/index.xml'), 'utf8')).map((entry) => {
          const lessonPath = entry.path === '' ? '' : isAbsolute(entry.path) ? entry.path : join(repoRoot, entry.path)
          const exists = lessonPath !== '' && existsSync(lessonPath)
          return { ...entry, exists, guardScenarios: exists ? lessonGuardScenarios(readFileSync(lessonPath, 'utf8')) : [] }
        })
      }

      // Regression gates: package date, the e2e scenario index, persisted-state scan, reviews, gaps.
      const packageDate = packageDateOf(absolutePackagePath)
      const scenarioIndex = repoRoot !== undefined && qualityGates !== undefined ? scenarioIndexFor(repoRoot, qualityGates) : undefined
      const persistedStateFiles = repoRoot !== undefined && specText !== undefined && qualityGates !== undefined ? persistedStateFilesFor(specText, repoRoot, qualityGates) : undefined
      const reviewTexts = reviewTextsFor(absolutePackagePath)
      const gapsPath = join(absolutePackagePath, 'reviews', 'coverage-gaps.xml')
      const coverageGapsText = existsSync(gapsPath) ? readFileSync(gapsPath, 'utf8') : undefined
      const planBaselineOid = approvalEntries.filter((entry) => entry.artifact === 'plan.xml').pop()?.baseline_oid

      for (const file of files) {
        let text: string
        try {
          text = await read(file.path)
        } catch (error) {
          prelude.push(`${file.path}: unreadable (${error instanceof Error ? error.message : String(error)})`)
          continue
        }
        const approvalEntry = approvalEntries.filter((entry) => entry.artifact === file.name).pop()
        // Scenario pins and actor-run freshness are host reads (files, git) for plan.xml only.
        const scenarioPins = file.name === 'plan.xml' && repoRoot !== undefined ? scenarioPinsFor(text, repoRoot, approvalEntries) : undefined
        const actorRunFreshness = file.name === 'plan.xml' && repoRoot !== undefined ? actorRunFreshnessFor(text, repoRoot, receipts) : undefined
        const supersededSpecDigests = file.name === 'spec.xml' ? supersededEntries.filter((entry) => entry.artifact === 'spec.xml').map((entry) => entry.sha256) : []
        const programLink = file.name === 'spec.xml' && repoRoot !== undefined ? programLinkFor(text, isAbsolute(file.path) ? file.path : join(absolutePackagePath, basename(file.path)), repoRoot) : undefined
        const lintOptions: PlanLintOptions = {
          ...(specText === undefined ? {} : { specText }),
          ...(approvalEntry === undefined ? {} : { approval: { sha256: approvalEntry.sha256 } }),
          currentSha256: sha256Hex(text),
          approvalSidecarPresent,
          receipts,
          ...(censusData === undefined ? {} : { census: censusData }),
          ...(tierPolicy === undefined ? {} : { tierPolicy }),
          ...(scenarioPins === undefined ? {} : { scenarioPins }),
          ...(actorRunFreshness === undefined ? {} : { actorRunFreshness }),
          ...(supersededSpecDigests.length === 0 ? {} : { supersededSpecDigests }),
          ...(programLink === undefined ? {} : { programLink }),
          ...(lessonIndex === undefined ? {} : { lessonIndex }),
          ...(packageDate === undefined ? {} : { packageDate }),
          ...(qualityGates === undefined ? {} : { qualityGates }),
          ...(scenarioIndex === undefined ? {} : { scenarioIndex }),
          ...(persistedStateFiles === undefined ? {} : { persistedStateFiles }),
          ...(file.name === 'plan.xml' ? { reviewTexts } : {}),
          ...(file.name === 'plan.xml' && coverageGapsText !== undefined ? { coverageGapsText } : {}),
          ...(file.name === 'plan.xml' && planBaselineOid !== undefined ? { baselineOid: planBaselineOid } : {}),
          ...extraOptions,
        }
        const verdict = lintFile(file.name, text, lintOptions)
        if (file.name === 'plan.xml' && receiptWarnings.length > 0) verdict.warnings.push(...receiptWarnings)
        results.push({ name: file.name, path: file.path, text, verdict })
      }

  return { prelude, results }
}

function createLintTool(ctx: Context, verdictMaxChars: number, gating: LintGating): ToolDefinitionFace {
  return {
    name: 'spec_guard_lint',
    description: 'Детерминированная проверка .vvoc spec/plan XML-артефактов: линт одного файла (spec.xml/plan.xml) или пакета .vvoc/specs/YYYY-MM-DD-<slug>/. Для plan.xml подхватывает sibling spec.xml. Путь может быть абсолютным или относительным — относительный разрешается от текущего рабочего каталога сессии (например .vvoc/specs/2026-11-07-<slug>/). Проверяет статус/идентичности/ссылки/циклы/полноту, §K stale-approval по approvals.json, §L receipt-missing/receipt-failed по receipts.jsonl и печатает risk: standard|mandatory (§N) для plan.xml.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Путь к XML-файлу или к директории пакета .vvoc/specs/YYYY-MM-DD-<slug>/.' },
      },
      required: ['path'],
    },
    output: textOutput(),
    async execute(args: unknown, exec?: ToolExecFace): Promise<string> {
      const raw = args as { path?: unknown }
      const requestPath = typeof raw?.path === 'string' ? raw.path.trim() : ''
      if (requestPath === '') return '[spec-guard] path is required'
      const fs = ctx.get('fs') as FsFace | undefined
      if (fs === undefined) return '[spec-guard] fs service unavailable'
      const cwd = baseCwdFor(ctx, exec)

      const lines: string[] = ['spec-guard lint']
      const files: Array<{ name: string; path: string }> = []
      const isFile = requestPath.endsWith('.xml')
      if (isFile) {
        files.push({ name: requestPath.slice(requestPath.lastIndexOf('/') + 1), path: requestPath })
      } else {
        for (const artifactName of ['spec.xml', 'plan.xml']) {
          files.push({ name: artifactName, path: `${requestPath.replace(/\/+$/, '')}/${artifactName}` })
        }
      }
      const packagePath = isFile ? dirname(requestPath) : requestPath

      const { prelude, results } = await lintArtifacts(
        (path) => readArtifact(fs, path, cwd, exec?.signal),
        files,
        packagePath,
        resolveToolPath(packagePath, cwd),
        gating,
      )
      lines.push(...prelude)
      for (const result of results) {
        lines.push(`${result.path}: ${verdictLine(result.verdict, verdictMaxChars)}`)
        if (result.name === 'plan.xml') lines.push(riskOutputLine(classifyPlanRisk(result.text)))
        // Bounded detail lines: errors first so §K/§L findings surface in package mode;
        // warnings such as approval-unverified/receipt-malformed follow while the budget lasts.
        for (const finding of [...result.verdict.errors, ...result.verdict.warnings].slice(0, 8)) {
          lines.push(`  [${finding.rule}] ${finding.message}`)
        }
      }
      // P4 read-side: an unresolved addendum blocks the package (validate-plan gate).
      if (!isFile) {
        try {
          const addendumPath = packageSidecarPath(packagePath, 'impact-addendum.xml')
          const addendumVerdict = lintAddendum(await readArtifact(fs, addendumPath, cwd, exec?.signal))
          if (addendumVerdict.errors.length > 0 || addendumVerdict.warnings.length > 0) {
            lines.push(`${addendumPath}: ${verdictLine(addendumVerdict, verdictMaxChars)}`)
            for (const finding of addendumVerdict.errors.slice(0, 8)) lines.push(`  [${finding.rule}] ${finding.message}`)
          }
        } catch {
          // No impact-addendum.xml: nothing pending.
        }
        // invariant→property-test read-side: pending invariant obligations block plan-close.
        try {
          const invPath = packageSidecarPath(packagePath, 'invariant-verification.xml')
          const invVerdict = lintInvariantVerification(await readArtifact(fs, invPath, cwd, exec?.signal), {
            maxBlocking: gating.maxBlockingObligations,
          })
          if (invVerdict.errors.length > 0 || invVerdict.warnings.length > 0) {
            lines.push(`${invPath}: ${verdictLine(invVerdict, verdictMaxChars)}`)
            for (const finding of invVerdict.errors.slice(0, 8)) lines.push(`  [${finding.rule}] ${finding.message}`)
          }
        } catch {
          // No invariant-verification.xml: no tracked obligations.
        }
      }
      return lines.join('\n')
    },
  }
}

/** Rules about the approval record itself, which spec_guard_approve is about to write. */
const APPROVAL_BOOKKEEPING_RULES = new Set(['stale-approval', 'scenario-stale-approval', 'scenario-unpinned', 'amendment-unrecorded'])

/**
 * `spec_guard_approve`: §K host-issued approval digest.
 *
 * Reads an approved artifact (or both artifacts of a package directory), checks
 * the top-level status is `approved`, hashes the RAW file bytes, and upserts the
 * sidecar entry. A non-approved artifact is a typed refusal and never written.
 */
function createApproveTool(ctx: Context, gating: LintGating, requireCleanLint: boolean): ToolDefinitionFace {
  return {
    name: 'spec_guard_approve',
    description: '§K digest-одобрение: хост сам считает SHA-256 сырых байтов approved-артефакта и пишет/обновляет запись в <package>/approvals.json ({approvals:[{artifact,sha256,status_at_approval,approved_at}]}, последняя запись на артефакт побеждает). Принимает spec.xml/plan.xml или директорию пакета (тогда одобряются оба существующих артефакта). Одобрение plan.xml также пинит sha256 каждого файла <verification><scenario> как запись scenario:<path>; если такого файла нет — отказ для plan.xml. Если top-level status не approved — типизированный отказ "status must be approved, found X" и НИЧЕГО не пишется. Возвращает артефакт, полный sha256 и путь sidecar.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Путь к spec.xml/plan.xml или к директории пакета .vvoc/specs/YYYY-MM-DD-<slug>/.' },
      },
      required: ['path'],
    },
    output: textOutput(),
    async execute(args: unknown, exec?: ToolExecFace): Promise<string> {
      const raw = args as { path?: unknown }
      const requestPath = typeof raw?.path === 'string' ? raw.path.trim() : ''
      if (requestPath === '') return '[spec-guard] approve: path is required'
      try {
        const cwd = baseCwdFor(ctx, exec)
        const absolute = resolveToolPath(requestPath, cwd)

        let stats
        try {
          stats = statSync(absolute)
        } catch {
          return `[spec-guard] approve: cannot stat ${absolute}`
        }

        const artifacts: Array<{ name: string; path: string }> = []
        if (stats.isDirectory()) {
          for (const artifactName of ['spec.xml', 'plan.xml']) {
            const candidate = join(absolute, artifactName)
            if (existsSync(candidate)) artifacts.push({ name: artifactName, path: candidate })
          }
          if (artifacts.length === 0) return `[spec-guard] approve: no spec.xml/plan.xml found in ${absolute}`
        } else {
          const artifactName = basename(absolute)
          if (artifactName !== 'spec.xml' && artifactName !== 'plan.xml') {
            return `[spec-guard] approve: unsupported artifact "${artifactName}" (expected spec.xml or plan.xml)`
          }
          artifacts.push({ name: artifactName, path: absolute })
        }

        const packageDir = stats.isDirectory() ? absolute : dirname(absolute)
        const sidecarPath = join(packageDir, 'approvals.json')

        const notices: string[] = []
        let approvals: ApprovalEntry[] = []
        let superseded: ApprovalEntry[] = []
        if (existsSync(sidecarPath)) {
          try {
            const sidecar = parseApprovalsFile(readFileSync(sidecarPath, 'utf8'))
            approvals = sidecar.approvals
            superseded = sidecar.superseded
          } catch (error) {
            // Tolerate a corrupt sidecar: start fresh, but say so in the result.
            notices.push(`warning: corrupt ${sidecarPath} (${error instanceof Error ? error.message : String(error)}); starting fresh`)
            approvals = []
          }
        }

        const lines: string[] = ['spec-guard approve']
        let approvedCount = 0
        for (const artifact of artifacts) {
          let buffer: Buffer
          try {
            buffer = readFileSync(artifact.path)
          } catch (error) {
            lines.push(`${artifact.name}: unreadable (${error instanceof Error ? error.message : String(error)})`)
            continue
          }
          let root: XmlNode
          try {
            root = parseXmlLite(buffer.toString('utf8'))
          } catch (error) {
            lines.push(`${artifact.name}: REFUSED (malformed XML: ${error instanceof Error ? error.message : String(error)})`)
            continue
          }
          const status = topLevelStatus(root)
          if (status !== 'approved') {
            lines.push(`${artifact.name}: REFUSED (status must be approved, found ${status ?? 'missing'})`)
            continue
          }
          // Lint gate: a digest is never recorded over lint errors. Approval-bookkeeping rules are
          // excluded — this call is what records the digest and the scenario pins they check.
          if (requireCleanLint) {
            const { results } = await lintArtifacts(
              async (path) => readFileSync(isAbsolute(path) ? path : join(packageDir, basename(path)), 'utf8'),
              [{ name: artifact.name, path: artifact.path }],
              packageDir,
              packageDir,
              gating,
              // First approval = the draft→approved transition: linted strictly (no grandfathering).
              { firstApproval: !approvals.some((entry) => entry.artifact === artifact.name) },
            )
            const blocking = (results[0]?.verdict.errors ?? []).filter((finding) => !APPROVAL_BOOKKEEPING_RULES.has(finding.rule))
            if (blocking.length > 0) {
              lines.push(`${artifact.name}: REFUSED (${blocking.length} lint error(s) — fix them, then approve; spec_guard_lint shows the full verdict)`)
              for (const finding of blocking.slice(0, 8)) lines.push(`  [${finding.rule}] ${finding.message}`)
              continue
            }
          }
          // A plan pins its actor scenarios with it: the architect approves them together, and
          // a later edit is scenario-stale-approval. A named scenario that does not exist yet
          // refuses the plan (vv-plan writes scenarios before approval).
          let scenarioPins: Array<{ path: string; sha256: string }> = []
          if (artifact.name === 'plan.xml') {
            const scenarioPaths = planScenarioPaths(buffer.toString('utf8'))
            const scenarioRoot = gitRepoRoot(packageDir)
            if (scenarioPaths.length > 0 && scenarioRoot === undefined) {
              lines.push(`${artifact.name}: REFUSED (${scenarioPaths.length} scenario(s) named but the package is not in a git repository, so they cannot be pinned)`)
              continue
            }
            if (scenarioRoot !== undefined) {
              const pinned = scenarioPaths.map((path) => ({ path, sha256: repoFileSha256(scenarioRoot, path) }))
              const missing = pinned.filter((pin) => pin.sha256 === undefined).map((pin) => pin.path)
              if (missing.length > 0) {
                lines.push(`${artifact.name}: REFUSED (scenario file(s) missing, write them before approval: ${missing.join(', ')})`)
                continue
              }
              scenarioPins = pinned.map((pin) => ({ path: pin.path, sha256: pin.sha256 ?? '' }))
            }
          }
          const sha256 = sha256Hex(buffer)
          // Amendment gate: re-approving CHANGED spec bytes needs an AMD-NNN that names the
          // replaced approved digest as spec-before; the replaced entry moves to `superseded`.
          const prior = approvals.filter((entry) => entry.artifact === artifact.name).pop()
          if (artifact.name === 'spec.xml' && prior !== undefined && prior.sha256.toLowerCase() !== sha256) {
            const priorSha = prior.sha256.toLowerCase()
            const recorded = (root.children.find((child) => child.name === 'amendments')?.children ?? [])
              .some((amd) => (amd.children.find((child) => child.name === 'spec-before')?.text ?? '').trim().toLowerCase().replace(/^sha256:/, '') === priorSha)
            if (!recorded) {
              lines.push(`${artifact.name}: REFUSED (amendment unrecorded: the approved spec ${priorSha.slice(0, 12)} is being replaced; add <amendments><AMD-NNN> with <spec-before>${priorSha}</spec-before> per vv-spec references/amendment.md)`)
              continue
            }
            superseded = [...superseded.filter((entry) => !(entry.artifact === artifact.name && entry.sha256 === prior.sha256)), prior]
          }
          // Pin the approval-time commit OID so the P4 commit gate has a defined diff
          // window (feedback: baselineRef was not pinned by any artifact).
          let baselineOid: string | undefined
          const approvalRepoRoot = gitRepoRoot(packageDir)
          if (approvalRepoRoot !== undefined) {
            try {
              baselineOid = execFileSync('git', ['-C', approvalRepoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
            } catch {
              baselineOid = undefined
            }
          }
          approvals = upsertApproval(approvals, {
            artifact: artifact.name,
            sha256,
            status_at_approval: 'approved',
            approved_at: new Date().toISOString(),
            ...(baselineOid === undefined ? {} : { baseline_oid: baselineOid }),
          })
          if (artifact.name === 'plan.xml') {
            // The plan's current scenario set replaces any earlier pins.
            approvals = approvals.filter((entry) => !entry.artifact.startsWith(SCENARIO_ARTIFACT_PREFIX))
            for (const pin of scenarioPins) {
              approvals = upsertApproval(approvals, {
                artifact: `${SCENARIO_ARTIFACT_PREFIX}${pin.path}`,
                sha256: pin.sha256,
                status_at_approval: 'approved',
                approved_at: new Date().toISOString(),
                ...(baselineOid === undefined ? {} : { baseline_oid: baselineOid }),
              })
            }
          }
          approvedCount += 1
          lines.push(`${artifact.name}: digest recorded`)
          if (artifact.name === 'plan.xml') lines.push(`  scenarios pinned: ${scenarioPins.length}${scenarioPins.length > 0 ? ` (${scenarioPins.map((pin) => pin.path).join(', ')})` : ''}`)
          lines.push(`  sha256: ${sha256}`)
          if (baselineOid !== undefined) lines.push(`  baseline_oid: ${baselineOid}`)
          lines.push(`  sidecar: ${sidecarPath}`)
        }

        if (approvedCount === 0) {
          lines.push('approvals.json not modified')
          return [...notices, ...lines].join('\n')
        }
        writeFileSync(sidecarPath, `${JSON.stringify(superseded.length > 0 ? { approvals, superseded } : { approvals }, null, 2)}\n`)
        return [...notices, ...lines].join('\n')
      } catch (error) {
        return `[spec-guard] approve failed: ${error instanceof Error ? error.message : String(error)}`
      }
    },
  }
}

/**
 * `spec_guard_evidence`: §M byte-evidence checker.
 *
 * The host reads the file (session-cwd-relative paths supported) and hands the
 * text to the pure verdict helper; an unreadable file yields UNREADABLE.
 */
function createEvidenceTool(ctx: Context): ToolDefinitionFace {
  return {
    name: 'spec_guard_evidence',
    description: '§M byte-exact проверка evidence anchor: хост читает файл, берёт инклюзивный диапазон строк 1-based, склеивает их через \\n, считает lowercase sha256 (anchor_digest) и побайтно сравнивает с excerpt (с той же нормализацией переводов строк). Вердикты: MATCH | MISMATCH | OUT_OF_RANGE | UNREADABLE; на MATCH/MISMATCH печатается anchor_digest=<hex64>, на MISMATCH — первые ≤10 фактических строк с номерами.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Путь к проверяемому файлу (абсолютный или относительный от cwd сессии).' },
        start_line: { type: 'integer', minimum: 1, description: 'Первая строка диапазона, 1-based, включительно.' },
        end_line: { type: 'integer', minimum: 1, description: 'Последняя строка диапазона, 1-based, включительно.' },
        excerpt: { type: 'string', description: 'Дословный текст ровно этих строк (без многоточий и комментариев внутри).' },
      },
      required: ['path', 'start_line', 'end_line', 'excerpt'],
    },
    output: textOutput(),
    async execute(args: unknown, exec?: ToolExecFace): Promise<string> {
      const raw = args as { path?: unknown; start_line?: unknown; end_line?: unknown; excerpt?: unknown }
      const requestPath = typeof raw?.path === 'string' ? raw.path.trim() : ''
      if (requestPath === '') return '[spec-guard] evidence: path is required'
      const excerpt = raw?.excerpt
      if (typeof excerpt !== 'string') return '[spec-guard] evidence: excerpt is required'
      const startLine = raw?.start_line
      const endLine = raw?.end_line
      if (typeof startLine !== 'number' || typeof endLine !== 'number'
        || !Number.isInteger(startLine) || !Number.isInteger(endLine)) {
        return 'OUT_OF_RANGE (start_line and end_line must be integers)'
      }
      const fs = ctx.get('fs') as FsFace | undefined
      if (fs === undefined) return 'UNREADABLE (fs service unavailable)'
      const cwd = baseCwdFor(ctx, exec)
      let text: string
      try {
        text = await readArtifact(fs, requestPath, cwd, exec?.signal)
      } catch (error) {
        return `UNREADABLE (${error instanceof Error ? error.message : String(error)})`
      }
      return evidenceVerdict(text, startLine, endLine, excerpt)
    },
  }
}

export function apply(ctx: Context, config: VvSpecGuardConfig = {}): void {
  // Boot self-diagnostic: one JSON marker per process shows whether apply ran,
  // whether the tools registry was visible immediately, and any thrown error.
  // The plugin runs host-side (unsandboxed), so the marker lands next to the
  // vv-analytics directory and costs one small write per boot.
  const markerPath = join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'vv-spec-guard-boot.json')
  const marker = { ts: new Date().toISOString(), applied: false, toolsImmediate: false, registeredImmediately: false, deferred: false, registeredDeferred: false, error: undefined as string | undefined }
  const writeMarker = (): void => {
    try {
      mkdirSync(dirname(markerPath), { recursive: true })
      writeFileSync(markerPath, `${JSON.stringify(marker, null, 2)}\n`)
    } catch {
      // diagnostics must never break the boot
    }
  }
  try {
    applyBody(ctx, config, marker, writeMarker)
    marker.applied = true
  } catch (error) {
    marker.error = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error)
    try { ctx.logger.error('[vv-spec-guard] apply failed: %s', marker.error) } catch { /* logger unavailable */ }
  }
  writeMarker()
}

function applyBody(
  ctx: Context,
  config: VvSpecGuardConfig,
  marker: { toolsImmediate: boolean; registeredImmediately: boolean; deferred: boolean; registeredDeferred: boolean },
  writeMarker: () => void,
): void {
  if (config.enabled === false) return
  const verdictMaxChars = config.verdictMaxChars ?? 200

  // Surface 1: verdicts into the plugin log on every observed spec-file touch.
  ctx.on('fs/observed', (target: ObservedTarget, _observation: unknown, actor: unknown) => {
    void actor
    const path = typeof target?.displayPath === 'string' ? target.displayPath : ''
    if (!isSpecPath(path)) return
    ctx.logger.warn('[vv-spec-guard] observed spec artifact %s (verdicts via spec_guard_lint tool)', path)
  })

  // Surface 2: the model-facing tools. Registration is immediate when the
  // registry is already mounted, and deferred through ctx.inject otherwise —
  // covering boot orders where a bundle row applies before the host tools
  // registry exists.
  const definitions: ToolDefinitionFace[] = []
  const gating: LintGating = {
    fanoutMode: config.crossScopeFanoutMode ?? 'error',
    fanoutThreshold: config.crossScopeFanoutThreshold ?? 3,
    cascadeThreshold: config.cascadeConcentrationThreshold ?? 5,
    overlayPath: config.overlayPath ?? '.dsh/overlays/repo-runtime.md',
    ...(config.maxBlockingInvariantObligations === undefined
      ? {}
      : { maxBlockingObligations: config.maxBlockingInvariantObligations }),
  }
  if (config.probeTool !== false) definitions.push(createLintTool(ctx, verdictMaxChars, gating))
  if (config.approveTool !== false) definitions.push(createApproveTool(ctx, gating, config.approveRequiresCleanLint !== false))
  if (config.evidenceTool !== false) definitions.push(createEvidenceTool(ctx))
  if (config.censusTool !== false) definitions.push(createCensusTool())
  if (config.undeclaredDeletionTool !== false) definitions.push(createUndeclaredDeletionTool())
  if (config.staleImpactTool !== false) definitions.push(createStaleImpactTool())
  if (config.amendVerifyTool !== false) definitions.push(createAmendVerifyTool())
  if (config.graceTool !== false) definitions.push(createGraceTool())
  if (config.invariantTestsTool !== false) definitions.push(createInvariantTestsTool())
  if (config.stateTool !== false) definitions.push(createStateTool(ctx))
  if (config.metricsTool !== false) definitions.push(createMetricsTool(ctx, gating.overlayPath))
  if (definitions.length === 0) return

  const registerDefinitions = (tools: ToolsFace): (() => void) => {
    const disposers = definitions.map((definition) => tools.register(definition))
    return () => {
      for (const dispose of disposers) {
        try {
          dispose()
        } catch {
          // the registry is shutting down; nothing left to release
        }
      }
    }
  }

  const immediate = ctx.get('tools') as ToolsFace | undefined
  marker.toolsImmediate = immediate !== undefined
  if (immediate !== undefined) {
    ctx.effect(() => registerDefinitions(immediate))
    marker.registeredImmediately = true
  } else {
    // Deferred: the preset/bundle boot order may apply this row before the
    // host tools registry mounts; inject waits and registers on arrival.
    ctx.inject(['tools'], (injected) => {
      const tools = injected.get('tools') as ToolsFace
      ctx.effect(() => registerDefinitions(tools))
      marker.deferred = true
      marker.registeredDeferred = true
      writeMarker()
    })
  }
}
