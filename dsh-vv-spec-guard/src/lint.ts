/**
 * Deterministic lint engine for .vvoc spec packages — a zero-dependency port of
 * the SpecGuardPlugin contract from vv-opencode.
 *
 * The format contract lives in the vv-controller preset skills (vv-spec,
 * vv-plan): specs and plans are XML with snake_case fields, unique element
 * identities (`COMPONENT-UPPER-KEBAB`, `TASK-T-NNN`, `WAVE-N`), lifecycle
 * statuses draft/approved/applied, and plan architecture components must reuse
 * spec component identities exactly. This module checks those invariants in
 * code so models keep grep/sed as their query layer while drift is caught by
 * the host, not by discipline.
 *
 * No external XML library: a small tag-tokenizer with a stack check is enough
 * for the bounded artifact vocabulary.
 */

/** One lint finding. */
export interface LintFinding {
  /** Stable rule identifier. */
  rule: string
  /** Human-readable message, Russian. */
  message: string
}

/** A complete lint verdict. */
export interface LintVerdict {
  errors: LintFinding[]
  warnings: LintFinding[]
}

/** Minimal parsed XML element tree. */
export interface XmlNode {
  name: string
  attrs: Record<string, string>
  children: XmlNode[]
  /** Trimmed text directly inside this element (concatenated segments). */
  text?: string
}

const COMPONENT_RE = /^COMPONENT-[A-Z][A-Z0-9-]*$/
const TASK_RE = /^TASK-T-\d{3}$/
const WAVE_RE = /^WAVE-\d+$/
const STATUSES = new Set(['draft', 'approved', 'applied'])

/**
 * Parse a bounded XML document into an element tree.
 *
 * The tokenizer walks the document with a single regex over open/close/self-closing
 * tags, skips comments, declarations, and doctypes, and maintains a stack to
 * detect mismatched or unclosed tags. Text between tags is trimmed and attached
 * to the innermost open element, because several vv-plan references
 * (`<task_id>TASK-T-000</task_id>`) carry their value as text. A malformed
 * document throws instead of returning a partial tree.
 */
export function parseXmlLite(text: string): XmlNode {
  const TAG_RE = /<(\/?)([A-Za-z0-9_.-]+)((?:[^<>"']|"[^"]*"|'[^']*')*?)(\/?)>/g
  const stack: XmlNode[] = []
  let root: XmlNode | undefined
  // CDATA-aware (P1): protect <![CDATA[...]]> payloads from tag tokenization.
  // Snippets carry TS generics/JSX ('<T>', '<Component>') that the tokenizer would
  // otherwise read as markup (33/36 throwing archived plans). Replace each CDATA
  // block with a null-char sentinel, then restore verbatim content into element
  // text after parsing.
  const cdataContents: string[] = []
  const protectedText = text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_match, content: string) => {
    const index = cdataContents.length
    cdataContents.push(content)
    return `\u0000CDATA${index}\u0000`
  })
  const clean = protectedText
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')

  let lastEnd = 0
  for (const match of clean.matchAll(TAG_RE)) {
    const index = match.index
    const plainText = clean.slice(lastEnd, index).trim()
    if (plainText !== '' && stack.length > 0) {
      const top = stack[stack.length - 1]
      top.text = top.text === undefined ? plainText : `${top.text} ${plainText}`
    }
    lastEnd = index + match[0].length

    const closing = match[1] === '/'
    const name = match[2]
    const rawAttrs = match[3]
    const selfClosing = match[4] === '/'

    if (!closing) {
      const attrs: Record<string, string> = {}
      for (const attrMatch of rawAttrs.matchAll(/([A-Za-z0-9_.-]+)\s*=\s*"([^"]*)"/g)) {
        attrs[attrMatch[1]] = attrMatch[2]
      }
      const node: XmlNode = { name, attrs, children: [] }
      if (stack.length === 0) {
        if (root !== undefined) throw new Error('malformed XML: multiple root elements')
        root = node
      } else {
        stack[stack.length - 1].children.push(node)
      }
      if (!selfClosing) stack.push(node)
      continue
    }

    // Closing tag
    if (stack.length === 0) throw new Error(`malformed XML: closing </${name}> without an open tag`)
    const top = stack[stack.length - 1]
    if (top.name !== name) throw new Error(`malformed XML: </${name}> closes <${top.name}>`)
    stack.pop()
  }

  const tail = clean.slice(lastEnd).trim()
  if (tail !== '' && stack.length > 0) {
    const top = stack[stack.length - 1]
    top.text = top.text === undefined ? tail : `${top.text} ${tail}`
  }

  if (stack.length > 0) throw new Error(`malformed XML: unclosed <${stack[stack.length - 1].name}>`)
  if (root === undefined) throw new Error('malformed XML: no root element')
  if (cdataContents.length > 0) {
    const restore = (node: XmlNode): void => {
      if (node.text !== undefined) {
        node.text = node.text.replace(/\u0000CDATA(\d+)\u0000/g, (_m, i: string) => cdataContents[Number(i)] ?? '')
      }
      for (const child of node.children) restore(child)
    }
    restore(root)
  }
  return root
}

/** All descendant elements of a node whose name matches a regex. */
function collect(node: XmlNode, re: RegExp): XmlNode[] {
  const found: XmlNode[] = []
  for (const child of node.children) {
    if (re.test(child.name)) found.push(child)
    found.push(...collect(child, re))
  }
  return found
}

/** Direct child elements with the given name. */
function childrenNamed(node: XmlNode, name: string): XmlNode[] {
  return node.children.filter((child) => child.name === name)
}

/**
 * Top-level lifecycle status sources.
 *
 * Two vv artifact generations exist in the wild: the legacy attribute-based
 * format keeps `status` on the root element (`COMPONENT-*`, `TASK-T-NNN`,
 * `WAVE-N` vocabulary), while the current unique-tag templates carry a direct
 * child `<status>` and a different element vocabulary. Both are accepted, the
 * attribute first so the original contract keeps its meaning.
 */
function rootStatusAttribute(root: XmlNode): string | undefined {
  const attribute = root.attrs.status
  return typeof attribute === 'string' && attribute.trim() !== '' ? attribute.trim() : undefined
}

function rootStatusElement(root: XmlNode): string | undefined {
  const child = root.children.find((node) => node.name === 'status')
  const value = (child?.text ?? '').trim()
  return value === '' ? undefined : value
}

/** Effective lifecycle status used by the §K approval and §L receipt rules. */
function lifecycleStatus(root: XmlNode, override: string | undefined): string {
  return override ?? rootStatusAttribute(root) ?? rootStatusElement(root) ?? 'draft'
}

/**
 * Status used by the legacy structural/completeness rules.
 *
 * Those rules encode the legacy attribute-based format's element vocabulary;
 * current unique-tag artifacts (child `<status>`, `C-*`/`T-NNN`/`wave-N`
 * names) are structurally validated by the preset, not here, so they keep
 * "draft" and would otherwise only produce false positives. They still receive
 * the format-agnostic §K/§L checks through `lifecycleStatus()`.
 */
function structuralStatus(root: XmlNode, override: string | undefined): string {
  return override ?? rootStatusAttribute(root) ?? 'draft'
}

/**
 * P1 generation-gap: legacy artifacts carry root attributes (status/package) and
 * the COMPONENT-, TASK-T-, WAVE- vocabulary; unique-tag artifacts carry a child
 * status element and C-, T-NNN, wave-N tags with NO attributes. The legacy
 * package-id and completeness rules apply only to the legacy generation so
 * unique-tag artifacts are not falsely errored. The new cross-scope rules are
 * generation-neutral.
 */
function isLegacyGeneration(root: XmlNode): boolean {
  return rootStatusAttribute(root) !== undefined
}

function malformed(verdict: LintVerdict, error: unknown): LintVerdict {
  // Parse errors already carry the "malformed XML: " prefix; only non-Error
  // throws need it added, so the verdict never reads "malformed XML: malformed XML: …".
  const message = error instanceof Error ? error.message : `malformed XML: ${String(error)}`
  verdict.errors.push({ rule: 'well-formed', message })
  return verdict
}

/** Recorded approval digest for one artifact (last approvals.json entry wins). */
export interface ApprovalRecord {
  /** Lowercase or uppercase SHA-256 hex recorded at approval time (§K). */
  sha256: string
}

/**
 * Approval-digest options shared by the spec and plan entry points (§K).
 *
 * The host supplies everything: which digest was recorded and what the
 * artifact's current digest is. This engine never touches the filesystem.
 */
export interface LintApprovalOptions {
  /** Sidecar record for this artifact, when approvals.json has one. */
  approval?: ApprovalRecord
  /** SHA-256 of the artifact's current bytes, computed by the host. */
  currentSha256?: string
  /** True when a package approvals.json sidecar exists at all. */
  approvalSidecarPresent?: boolean
}

/**
 * Host-supplied census data for the P1 cross-scope rules (host/engine split): the
 * HOST recomputes the census and passes values in; the pure lint engine only
 * compares. Mirrors the §K host-supplies-digest pattern. When absent, the
 * census-dependent rules degrade to a `census-unavailable` warning (never silent pass).
 */
export interface CensusLintData {
  /** Per-scope hard-edge consumers from the host census (production scopes). */
  perScope?: Array<{ scope: string; hardCount: number; edges: Array<{ kind: string; source: string; target: string }> }>
  /** Host re-computed canonical census digest at the pinned ref. */
  outputDigest?: string
  /** False when the pinned ref is unreachable (shallow clone / GC). */
  refReachable?: boolean
  /** Declared delete/rename paths that failed resolution at baselineRef. */
  pathUnresolvable?: string[]
  /** The spec-pinned census set for census-incomplete (plan ⊆ spec set). */
  specCensusSet?: { symbols: string[]; paths: string[] }
  /** Distinct-production-scope fan-out threshold (overlay-configurable; default 3). */
  fanoutThreshold?: number
  /** cross-scope-fanout mode: warn (pre-calibration) | error (post-calibration). */
  fanoutMode?: 'warn' | 'error'
  /** cascade-concentration threshold (shared-surface deletes/renames in one task). */
  cascadeThreshold?: number
  /**
   * Gitlink (submodule) paths at the census ref. A spec <paths> delete entry under one of
   * them cannot be a census input (the census worktree has no submodule files), so
   * census-input-mismatch exempts it.
   */
  submodulePaths?: string[]
}

/**
 * Host-supplied inputs of the regression-prevention gates (overlay <vv-quality-gates>, the
 * e2e scenario index, the package date). All optional: without them the gates stay silent.
 */
export interface QualityGateOptions {
  /** YYYY-MM-DD from the package directory name (.vvoc/specs/YYYY-MM-DD-<slug>). */
  packageDate?: string
  /** Parsed overlay <vv-quality-gates>. */
  qualityGates?: QualityGates
  /** Every e2e scenario file under the gate's scenario dirs, with its <scenario-guards> header. */
  scenarioIndex?: ScenarioIndexEntry[]
  /**
   * spec_guard_approve: no approval was ever recorded for this artifact. A first approval is the
   * draft→approved transition, so it is linted as strictly as a draft or a package dated on/after
   * <v2-since>: grandfathering covers re-approvals of already approved packages only.
   */
  firstApproval?: boolean
}

/** Options for lintSpec. */
export interface SpecLintOptions extends LintApprovalOptions, QualityGateOptions {
  /** Override the lifecycle status (defaults to the root `status` attribute). */
  status?: string
  /** P1: host-supplied census data for the cross-scope rules. */
  census?: CensusLintData
  /** Host-parsed repo overlay policy (tier-signals, verify-profiles); tier-floor is silent without it. */
  tierPolicy?: RepoTierPolicy
  /** Approved spec.xml digests a later approval replaced (approvals.json `superseded`). */
  supersededSpecDigests?: string[]
  /** Host-read program package node for a spec with <program> + <package-id>. */
  programLink?: ProgramLinkData
  /** Host-read .vvoc/lessons/index.xml entries (with file existence); lesson rules are silent without it. */
  lessonIndex?: LessonIndexEntry[]
  /** Spec <paths> files (host-scanned) that call a persisted-state API (localStorage, cookies…). */
  persistedStateFiles?: string[]
}

/** One .vvoc/lessons/index.xml entry as the lesson rules need it. */
export interface LessonIndexEntry {
  slug: string
  path: string
  /** Repo-relative globs from <applies-to-paths> (empty for a lesson that is not path-bound). */
  appliesToPaths: string[]
  /** Host: the entry's lesson file exists. */
  exists?: boolean
  /** Host: the lesson file's <guard-scenario> paths (the executable check of the lesson). */
  guardScenarios?: string[]
}

/** What the host found for a spec's <program> / <package-id> link. */
export interface ProgramLinkData {
  /** program.xml was read and parsed. */
  found: boolean
  /** The P node named by <package-id>, when present in the program. */
  node?: {
    status: string
    /** False when the node's <spec> names another path; absent when not comparable (archived spec). */
    specPathMatches?: boolean
    depends: Array<{ id: string; status: string }>
  }
}

/** One receipts.jsonl line as far as the lint engine needs it (§L). */
export interface ReceiptLike {
  task_id?: string
  ac_id?: string
  command?: string
  exit_code?: number
  /** Actor-run receipts: e2e | probe. `mutation`: a command run on deliberately broken code. Absent for ordinary command receipts. */
  kind?: string
  /** `git rev-parse HEAD` when the receipt was written. */
  head_oid?: string
  /** Actor-run receipts: the scenario file the run executed. */
  scenario?: string
  /** ISO-8601 time the receipt was written. */
  ts?: string
  /** Actor-run receipts: a run of the pre-change code (before the package's first code commit). */
  baseline?: boolean
  /** Actor-run receipts: the blind replay of a reviewer who got only the scenario, the app URL and the account. */
  replay?: boolean
  /** Actor-run receipts: the values the run observed, keyed by the scenario's case or step id. */
  observed?: Record<string, string>
  /** e2e receipts: console.error / window.onerror entries the run captured. */
  console_errors?: number
  /** e2e receipts: 4xx/5xx responses (and failed requests) the scenario does not assert. */
  unexpected_http?: number
  /** e2e receipts: why non-zero console_errors / unexpected_http are accepted on a passing run. */
  noise_accepted?: string
}

/** Host-computed approval pin of one plan scenario file (scenario:<path> in approvals.json). */
export interface ScenarioPin {
  /** Repo-relative scenario path as the plan names it. */
  path: string
  /** Digest recorded by spec_guard_approve; absent when the scenario was never pinned. */
  approvedSha256?: string
  /** Digest of the file now; absent when the file is missing. */
  currentSha256?: string
}

/**
 * Host-computed freshness of one task's code: the last commit touching the task's
 * <file> paths and which actor-receipt head_oids descend from it. The engine never
 * runs git; it only intersects these sets.
 */
export interface ActorRunFreshness {
  task_id: string
  /** Last commit touching the task's files; absent when none (unresolved or uncommitted). */
  last_change_oid?: string
  /** Distinct actor-receipt head_oids at or after last_change_oid. */
  fresh_heads: string[]
}

/** Options for lintPlan. */
export interface PlanLintOptions extends LintApprovalOptions, QualityGateOptions {
  /** Override the lifecycle status (defaults to the root `status` attribute). */
  status?: string
  /** Sibling spec.xml text, for the architecture component-subset check. */
  specText?: string
  /** Parsed receipts.jsonl lines (host-provided, malformed lines already dropped). */
  receipts?: ReceiptLike[]
  /** Require receipt coverage even when the plan status is not `applied`. */
  checkReceipts?: boolean
  /** P1: host-supplied census data (spec-pinned set) for census-incomplete. */
  census?: CensusLintData
  /** Approval pins of every scenario the plan names (host-computed). */
  scenarioPins?: ScenarioPin[]
  /** Per-task code freshness for actor-run receipts (host-computed from git). */
  actorRunFreshness?: ActorRunFreshness[]
  /** Host-read .vvoc/lessons/index.xml entries (with file existence). */
  lessonIndex?: LessonIndexEntry[]
  /** approvals.json baseline_oid of plan.xml: receipts with this head_oid are baseline runs. */
  baselineOid?: string
  /** Package reviews/**\/*.md texts (package-relative paths), for declared coverage gaps. */
  reviewTexts?: Array<{ path: string; text: string }>
  /** reviews/coverage-gaps.xml text, when present. */
  coverageGapsText?: string
  /** Spec <paths> files that call a persisted-state API (host-scanned), for the spec side only. */
  persistedStateFiles?: string[]
  /** Host-parsed repo overlay policy (passed through to lintSpec by lintFile). */
  tierPolicy?: RepoTierPolicy
}

/**
 * §K: compare an artifact against its sidecar-recorded approval digest.
 *
 * The digest pins the bytes the operator approved, so the mismatch check runs
 * while the artifact is still `approved` — that is the window execution reads
 * it in, and a content edit there must hard-stop vv-execute. Reaching
 * `applied` is the executor's own mark-applied flip of the lifecycle status:
 * execution consumed the clearance, the only legal byte change after approval
 * is that flip, and the package is archived right after. Applying the byte
 * check to `applied` would therefore flag every successfully executed package
 * as stale, so it is skipped there; post-application content edits are outside
 * the approval guard (the package is terminal and archived).
 *
 * An approved/applied artifact with no recorded digest is a warning for
 * backward compatibility with packages created before approvals.json existed.
 */
function checkApproval(verdict: LintVerdict, artifact: string, status: string, options: LintApprovalOptions): void {
  if (status !== 'approved' && status !== 'applied') return
  const recorded = options.approval?.sha256.trim().toLowerCase()
  if (recorded !== undefined && recorded !== '') {
    // The clearance is consumed by execution: only the `approved` window is
    // byte-checked (see the rationale above).
    if (status !== 'approved') return
    const current = options.currentSha256?.trim().toLowerCase()
    if (current === undefined || current === '') return
    if (recorded !== current) {
      verdict.errors.push({
        rule: 'stale-approval',
        message: `STALE APPROVAL: ${artifact} changed after approval (recorded ${recorded.slice(0, 12)}, current ${current.slice(0, 12)}) — re-approval required`,
      })
    }
    return
  }
  const where = options.approvalSidecarPresent === true
    ? 'approvals.json has no entry for it'
    : 'no approval digest sidecar is present'
  verdict.warnings.push({
    rule: 'approval-unverified',
    message: `APPROVAL UNVERIFIED: ${artifact} is ${status} but ${where} — call spec_guard_approve`,
  })
}

/**
 * Every verification command declared by a plan, in both supported spellings:
 * the unique-tag `<verification><command>` form and the legacy
 * `<verify><command>` form. Duplicates collapse so one receipt satisfies every
 * task that declares the same command.
 */
function verificationCommands(root: XmlNode): string[] {
  const commands: string[] = []
  for (const wrapper of collect(root, /^(?:verification|verify)$/)) {
    for (const command of collect(wrapper, /^command$/)) {
      const value = normalizeCommand(command.text ?? '')
      if (value !== '') commands.push(value)
    }
  }
  return [...new Set(commands)]
}


/**
 * Decode the five predefined XML entities plus numeric character references.
 * `parseXmlLite` keeps an element's raw text, so a plan whose command carries
 * `&amp;&amp;` must be decoded before it is compared with a receipts line that
 * stores the literal `&&` (and the same normalisation keeps a receipts file
 * that happens to store the escaped form matching too).
 */
function decodeXmlEntities(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_match: string, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_match: string, code: string) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replace(/&amp;/g, '&')
}

/** Commands compare on decoded, trimmed text so escaped and literal forms match. */
function normalizeCommand(value: string): string {
  return decodeXmlEntities(value).trim()
}

/**
 * §L: the latest run of every declared verification command must have exit_code 0. receipts.jsonl is
 * append-only, so file order is run order: an earlier red run is history, a later red run cancels an
 * earlier green one. Baseline receipts (pre-change code) and mutation receipts (deliberately broken
 * code) say nothing about the delivered code, so neither counts.
 */
function checkVerificationReceipts(verdict: LintVerdict, root: XmlNode, receipts: ReceiptLike[]): void {
  for (const command of verificationCommands(root)) {
    const matching = receipts.filter((receipt) => receipt.baseline !== true && (receipt.kind ?? '').toLowerCase() !== 'mutation'
      && typeof receipt.command === 'string' && normalizeCommand(receipt.command) === command)
    const latest = matching.at(-1)
    if (latest === undefined) {
      verdict.errors.push({
        rule: 'receipt-missing',
        message: `RECEIPT MISSING: no receipts.jsonl line for verification command "${command}"`,
      })
    } else if (latest.exit_code !== 0) {
      verdict.errors.push({
        rule: 'receipt-failed',
        message: matching.some((receipt) => receipt.exit_code === 0)
          ? `RECEIPT FAILED: the latest run of verification command "${command}" is red — an earlier exit_code 0 receipt does not count`
          : `RECEIPT FAILED: verification command "${command}" has no exit_code 0 receipt`,
      })
    }
  }
}

/**
 * Lint one spec.xml against the vv-spec contract.
 *
 * Structural checks (well-formedness, root element, package id) apply to every
 * lifecycle state; content-completeness checks (goals, requirements,
 * acceptance) apply only once the spec is approved or applied, because a draft
 * may legitimately have empty sections mid-interview. When the host supplies
 * approval digests, approved/applied specs are also checked for a stale or
 * missing approval (§K).
 */
export function lintSpec(text: string, options: SpecLintOptions = {}): LintVerdict {
  const verdict: LintVerdict = { errors: [], warnings: [] }
  let root: XmlNode
  try {
    root = parseXmlLite(text)
  } catch (error) {
    return malformed(verdict, error)
  }

  if (root.name !== 'spec') verdict.errors.push({ rule: 'root', message: `root element must be <spec>, found <${root.name}>` })
  // P1 generation-gap fix: the package-attribute requirement is a LEGACY convention
  // (root attributes). Unique-tag artifacts (child <status>, no root attributes)
  // forbid attributes, so the rule must not fire on them. Gate on legacy generation.
  if (isLegacyGeneration(root) && (typeof root.attrs.package !== 'string' || root.attrs.package.trim() === '')) {
    verdict.errors.push({ rule: 'package', message: '<spec> requires a non-empty package attribute' })
  }

  const status = lifecycleStatus(root, options.status)
  if (!STATUSES.has(status)) {
    verdict.errors.push({ rule: 'status', message: `status must be draft|approved|applied, found "${status}"` })
  }
  checkApproval(verdict, 'spec.xml', status, options)
  const structural = structuralStatus(root, options.status)

  const components = collect(root, COMPONENT_RE)
  const seen = new Set<string>()
  for (const component of components) {
    if (seen.has(component.name)) verdict.errors.push({ rule: 'identity', message: `duplicate component identity <${component.name}>` })
    seen.add(component.name)
  }
  for (const child of root.children) {
    if (child.name.startsWith('COMPONENT-') && !COMPONENT_RE.test(child.name)) {
      verdict.errors.push({ rule: 'identity', message: `component <${child.name}> does not match COMPONENT-UPPER-KEBAB` })
    }
  }

  if (structural !== 'draft') {
    if (childrenNamed(root, 'goals').flatMap((goals) => childrenNamed(goals, 'goal')).length === 0) {
      verdict.errors.push({ rule: 'completeness', message: 'approved/applied spec must have at least one <goal>' })
    }
    if (childrenNamed(root, 'requirements').flatMap((reqs) => childrenNamed(reqs, 'requirement')).length === 0) {
      verdict.errors.push({ rule: 'completeness', message: 'approved/applied spec must have at least one <requirement>' })
    }
    if (childrenNamed(root, 'acceptance').flatMap((acc) => childrenNamed(acc, 'criterion')).length === 0) {
      verdict.errors.push({ rule: 'completeness', message: 'approved/applied spec must have at least one <criterion>' })
    }
  }

  // Generation-neutrality (follow-up minor): unique-tag specs carry a bare <goal>, not
  // the legacy <goals>/<requirements>/<acceptance> wrappers. Validate an approved/applied
  // unique-tag spec has a goal so "delivered" rests on a criterion, not prose.
  if (!isLegacyGeneration(root) && (status === 'approved' || status === 'applied')) {
    const hasGoal = childrenNamed(root, 'goal').length > 0
      || childrenNamed(root, 'goals').flatMap((goals) => childrenNamed(goals, 'goal')).length > 0
    if (!hasGoal) {
      verdict.errors.push({ rule: 'completeness', message: 'approved/applied spec must have a <goal>' })
    }
  }

  // Spec schema v2 (unique-tag only): persisted tier, REQ-NNN requirements, Tier 3
  // sections, and the final-census input check.
  const isNew = isNewPackage(options)
  lintSpecSchema(root, verdict, status, options.tierPolicy, isNew)
  lintCensusInputs(root, verdict, options.census)
  if (!isLegacyGeneration(root)) {
    const enforce = specEnforced(root, status, isNew)
    lintLifecycleMatrix(root, verdict, enforce, options)
    lintPersistedState(root, verdict, enforce, options)
    lintRegressionOf(root, verdict, enforce)
  }
  lintAmendments(root, verdict, status, options.supersededSpecDigests)
  lintProgramLink(root, verdict, status, options.programLink)
  if (options.lessonIndex !== undefined) {
    lintLessonRefs(root, verdict, status, options.lessonIndex, specPathEntries(root).map((entry) => normalizeRepoPath(entry.path)), isNew)
  }

  // P1 cross-scope rules (generation-neutral). impact-present is paths-based and
  // always runs; the census-dependent rules need host-supplied values.
  lintImpactPresent(root, verdict)
  if (options.census !== undefined) {
    lintCensusSpec(root, verdict, options.census)
  } else if (childrenNamed(root, 'impact').length > 0) {
    verdict.warnings.push({ rule: 'census-unavailable', message: 'host census not supplied; census-dependent cross-scope rules skipped (degraded, not passed)' })
  }
  return verdict
}

/** The set of task ids one plan element references through <task_id> children. */
function taskRefs(node: XmlNode): string[] {
  return childrenNamed(node, 'task_id')
    .map((ref) => (ref.text ?? '').trim())
    .filter((id) => id !== '')
}

/**
 * Lint one plan.xml against the vv-plan contract.
 *
 * Besides the shared structural/status checks, plans must keep task and wave
 * identities unique, reference only existing tasks from <wave> and
 * <depends_on>, stay free of dependency cycles, and — when approved/applied —
 * carry a title, acceptance criterion, and verification command per task.
 * Architecture components must be a subset of the spec's components when the
 * spec text is available; without it the check degrades to a warning.
 *
 * On host-supplied options this also enforces the §K approval digest and the
 * §L receipt-coverage rules: when the plan is `applied` (or `checkReceipts` is
 * true) every declared verification command needs a receipts.jsonl line with
 * `exit_code: 0`.
 */
export function lintPlan(text: string, options: PlanLintOptions = {}): LintVerdict {
  const verdict: LintVerdict = { errors: [], warnings: [] }
  let root: XmlNode
  try {
    root = parseXmlLite(text)
  } catch (error) {
    return malformed(verdict, error)
  }

  if (root.name !== 'plan') verdict.errors.push({ rule: 'root', message: `root element must be <plan>, found <${root.name}>` })
  // P1 generation-gap fix: gate the legacy package-attribute rule (see lintSpec).
  if (isLegacyGeneration(root) && (typeof root.attrs.package !== 'string' || root.attrs.package.trim() === '')) {
    verdict.errors.push({ rule: 'package', message: '<plan> requires a non-empty package attribute' })
  }

  const status = lifecycleStatus(root, options.status)
  if (!STATUSES.has(status)) {
    verdict.errors.push({ rule: 'status', message: `status must be draft|approved|applied, found "${status}"` })
  }
  checkApproval(verdict, 'plan.xml', status, options)
  const requireReceipts = status === 'applied' || options.checkReceipts === true
  const structural = structuralStatus(root, options.status)

  const tasks = collect(root, TASK_RE)
  const taskIds = new Set<string>()
  if (structural !== 'draft' && tasks.length === 0) {
    verdict.errors.push({ rule: 'completeness', message: 'approved/applied plan must have at least one task' })
  }
  for (const task of tasks) {
    if (taskIds.has(task.name)) verdict.errors.push({ rule: 'identity', message: `duplicate task identity <${task.name}>` })
    taskIds.add(task.name)
    if (structural !== 'draft') {
      if (childrenNamed(task, 'title').length === 0) verdict.errors.push({ rule: 'completeness', message: `<${task.name}> has no <title>` })
      if (childrenNamed(task, 'acceptance').flatMap((acc) => childrenNamed(acc, 'criterion')).length === 0) {
        verdict.errors.push({ rule: 'completeness', message: `<${task.name}> has no acceptance <criterion>` })
      }
      // Both spellings count: unique-tag plans declare <verification><command>
      // and legacy plans declare <verify><command> (§L); a plan must have at
      // least one verification command per task either way.
      if (verificationCommands(task).length === 0) {
        verdict.errors.push({ rule: 'completeness', message: `<${task.name}> has no <verify>/<command>` })
      }
    }
  }

  // P1 generation-gap: the wave/depends_on reference checks use the LEGACY
  // vocabulary (WAVE-N, <task_id>, TASK-T-NNN). Run them only for legacy-generation
  // plans; unique-tag plans use dep-T-NNN refs validated separately (P3), and hybrid
  // formats must not get false "unknown task" errors from the legacy task-id set.
  if (isLegacyGeneration(root)) {
    for (const wave of collect(root, WAVE_RE)) {
      for (const ref of taskRefs(wave)) {
        if (!taskIds.has(ref)) verdict.errors.push({ rule: 'reference', message: `<${wave.name}> references unknown task "${ref}"` })
      }
    }
    for (const depends of collect(root, /^depends_on$/)) {
      for (const ref of taskRefs(depends)) {
        if (!taskIds.has(ref)) verdict.errors.push({ rule: 'reference', message: `depends_on references unknown task "${ref}"` })
      }
    }
  }

  // Dependency cycle detection: DFS over task -> depends_on edges.
  const edges = new Map<string, string[]>()
  for (const task of tasks) {
    const deps: string[] = []
    for (const depends of childrenNamed(task, 'depends_on')) deps.push(...taskRefs(depends))
    edges.set(task.name, deps)
  }
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const visit = (id: string): string[] | undefined => {
    if (visiting.has(id)) return [id]
    if (visited.has(id)) return undefined
    visiting.add(id)
    for (const dep of edges.get(id) ?? []) {
      if (!taskIds.has(dep)) continue
      const cycle = visit(dep)
      if (cycle !== undefined) return [id, ...cycle]
    }
    visiting.delete(id)
    visited.add(id)
    return undefined
  }
  for (const id of edges.keys()) {
    const cycle = visit(id)
    if (cycle !== undefined) {
      verdict.errors.push({ rule: 'dependency', message: `dependency cycle: ${cycle.join(' -> ')}` })
      break
    }
  }

  if (requireReceipts) checkVerificationReceipts(verdict, root, options.receipts ?? [])

  // Plan components must be a subset of spec components.
  const planComponents = collect(root, COMPONENT_RE).map((node) => node.name)
  const planSet = new Set(planComponents)
  if (planSet.size > 0) {
    if (options.specText !== undefined) {
      try {
        const spec = parseXmlLite(options.specText)
        const specSet = new Set(collect(spec, COMPONENT_RE).map((node) => node.name))
        for (const component of planSet) {
          if (!specSet.has(component)) {
            verdict.errors.push({ rule: 'spec-subset', message: `plan component <${component}> has no matching spec component` })
          }
        }
      } catch {
        verdict.warnings.push({ rule: 'spec-subset', message: 'spec text provided but unparsable; component-subset check skipped' })
      }
    } else {
      verdict.warnings.push({ rule: 'spec-subset', message: 'spec text not provided; component-subset check skipped' })
    }
  }

  lintRequirementCoverage(root, verdict, options.specText)
  lintConsumerContractCoverage(root, verdict, options.specText)
  lintPlanVerifyProfile(root, verdict, options.specText)
  lintPlanPathsSubset(root, verdict, options.specText, status)
  if (options.lessonIndex !== undefined) {
    const planRefs = lintLessonRefs(root, verdict, status, options.lessonIndex, [...taskFilesOf(root).values()].flat(), isNewPackage(options))
    const spec = parseSpecText(options.specText)
    const missing = spec === undefined ? [] : lessonRefsOf(spec).filter((slug) => !planRefs.includes(slug))
    if (missing.length > 0) {
      verdict.warnings.push({ rule: 'lesson-carry', message: `plan <lessons> drops spec lesson(s) ${missing.join(', ')} — the plan carries every spec lesson so packets and reviewers receive it` })
    }
  }
  lintE2eScenarioCoverage(root, verdict, options.specText)
  lintPlanRegressionGates(root, verdict, status, requireReceipts, options)
  if (requireReceipts) lintRequirementAttainment(root, verdict, options.specText, options.receipts ?? [])
  if (requireReceipts) lintRequirementE2eEvidence(root, verdict, options.specText, options.receipts ?? [], options.actorRunFreshness)
  if (status === 'approved') lintScenarioPins(root, verdict, options)
  // P1 census-incomplete (PLAN lint): plan <deletes>/<renames> ⊆ spec-pinned set.
  if (options.census !== undefined) lintCensusIncomplete(root, verdict, options.census)
  // P3 plan cross-scope rules (generation-neutral).
  lintConsumerCoverage(root, verdict, options.specText)
  lintCascadeConcentration(root, verdict, options.census?.cascadeThreshold)
  return verdict
}

// ── Spec schema v2: tier, requirements, Tier 3 sections, census inputs ────────

const REQUIREMENT_RE = /^REQ-\d{3}$/
const CONTRACT_RE = /^CON-\d{3}$/
const INVARIANT_RE = /^INV-\d{3}$/
const FAILURE_MODE_RE = /^FM-\d{3}$/
/** Paths whose change needs a migration strategy at Tier 3. */
const MIGRATION_SURFACE_RE = /(?:^|\/)(?:db\/schemas|migrations|drizzle)(?:\/|$)|\.sql$/i

/** First child with this name, tolerating an absent parent. */
function childAt(node: XmlNode | undefined, name: string): XmlNode | undefined {
  return node === undefined ? undefined : childrenNamed(node, name)[0]
}

/** Children of a possibly absent element. */
function childrenOf(node: XmlNode | undefined): XmlNode[] {
  return node?.children ?? []
}

/** Trimmed direct text of the first child with this name ('' when absent). */
function childText(node: XmlNode, name: string): string {
  return (childrenNamed(node, name)[0]?.text ?? '').trim()
}

/** True when the element or any descendant carries text. */
function hasContent(node: XmlNode | undefined): boolean {
  if (node === undefined) return false
  if ((node.text ?? '').trim() !== '') return true
  return node.children.some((child) => hasContent(child))
}

/** The spec's <paths> entries with their role. */
function specPathEntries(root: XmlNode): Array<{ path: string; role: string }> {
  const pathsEl = childrenNamed(root, 'paths')[0]
  if (pathsEl === undefined) return []
  const out: Array<{ path: string; role: string }> = []
  for (const entry of pathsEl.children) {
    const value = childText(entry, 'path')
    if (value !== '') out.push({ path: value, role: childText(entry, 'role') })
  }
  return out
}

function normalizeRepoPath(value: string): string {
  return value.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
}

/** Pre-v2 specs name the tier as text: <tier>formal</tier>. */
const LEGACY_TIER_NAMES: Readonly<Record<string, string>> = { sketch: '1', standard: '2', formal: '3' }

/** True when <tier> uses the v2 form (a <level> child), not the pre-v2 name text. */
function isV2Tier(tier: XmlNode | undefined): boolean {
  return tier !== undefined && childrenNamed(tier, 'level').length > 0
}

/** The tier level declared by a spec ('' when absent); a pre-v2 tier name maps to its level. */
function specTierLevel(root: XmlNode): string {
  const tier = childrenNamed(root, 'tier')[0]
  if (tier === undefined) return ''
  if (isV2Tier(tier)) return childText(tier, 'level')
  return LEGACY_TIER_NAMES[(tier.text ?? '').trim().toLowerCase()] ?? ''
}

// ── Repo tier policy (overlay <tier-signals> + <verify-profiles>) ─────────────

/** One path signal from the repo overlay: paths matching its globs raise the tier floor. */
export interface TierSignal {
  id: string
  floor: number
  label: string
  /** Verify profile a spec must pin when this signal fires ('' when the signal implies none). */
  profile: string
  globs: string[]
  patterns: RegExp[]
}

/** The repo's tier and verify-profile policy, parsed from .dsh/overlays/repo-runtime.md. */
export interface RepoTierPolicy {
  signals: TierSignal[]
  exclude: RegExp[]
  allowedProfiles: string[]
}

/** verify-overlay.sh profiles when the overlay does not list them. */
export const DEFAULT_VERIFY_PROFILES: readonly string[] = ['baseline', 'domain-feature', 'platform-extension', 'migration', 'app-assembly']

/**
 * Repo-relative glob → anchored RegExp. `**` spans directories (`**\/` also matches
 * zero directories), `*` and `?` stay inside one segment, `{a,b}` is alternation.
 */
export function globToRegExp(glob: string): RegExp {
  let out = ''
  let depth = 0
  for (let index = 0; index < glob.length; index++) {
    const char = glob[index]
    if (char === '*') {
      if (glob[index + 1] === '*') {
        if (glob[index + 2] === '/') {
          out += '(?:.*/)?'
          index += 2
        } else {
          out += '.*'
          index += 1
        }
      } else {
        out += '[^/]*'
      }
    } else if (char === '?') {
      out += '[^/]'
    } else if (char === '{') {
      depth += 1
      out += '(?:'
    } else if (char === '}' && depth > 0) {
      depth -= 1
      out += ')'
    } else if (char === ',' && depth > 0) {
      out += '|'
    } else {
      out += char.replace(/[.+^$()|[\]\\]/g, '\\$&')
    }
  }
  return new RegExp(`^${out}$`)
}

function sectionText(text: string, tag: string): string | undefined {
  const start = text.indexOf(`<${tag}>`)
  const end = text.indexOf(`</${tag}>`, start)
  if (start < 0 || end < 0) return undefined
  return text.slice(start, end + tag.length + 3)
}

const splitGlobs = (value: string): string[] => value.split(/\s+/).map((entry) => entry.trim()).filter((entry) => entry !== '')

/**
 * Parse the overlay's <tier-signals> (signal-* entries with floor, label, optional
 * profile and newline-separated globs; a shared <exclude>) and <verify-profiles>
 * (<allowed-profiles>, comma-separated). Undefined when the overlay has no
 * <tier-signals>: the tier-floor rule then stays silent rather than guessing.
 */
export function parseRepoTierPolicy(overlayText: string): RepoTierPolicy | undefined {
  const signalsXml = sectionText(overlayText, 'tier-signals')
  if (signalsXml === undefined) return undefined
  const root = parseXmlLite(signalsXml)
  const signals: TierSignal[] = []
  for (const entry of root.children.filter((child) => child.name.startsWith('signal-'))) {
    const floor = Number(childText(entry, 'floor'))
    if (!Number.isInteger(floor) || floor < 1 || floor > 3) continue
    const globs = splitGlobs(childText(entry, 'globs'))
    signals.push({
      id: entry.name,
      floor,
      label: childText(entry, 'label'),
      profile: childText(entry, 'profile'),
      globs,
      patterns: globs.map(globToRegExp),
    })
  }
  const exclude = splitGlobs(childText(root, 'exclude')).map(globToRegExp)
  const profilesXml = sectionText(overlayText, 'allowed-profiles')
  const allowed = profilesXml === undefined
    ? [...DEFAULT_VERIFY_PROFILES]
    : (parseXmlLite(profilesXml).text ?? '').split(',').map((value) => value.trim()).filter((value) => value !== '')
  return { signals, exclude, allowedProfiles: allowed.length > 0 ? allowed : [...DEFAULT_VERIFY_PROFILES] }
}

/** The signals the spec's <paths> fire, each with the first path that fired it. */
function firedTierSignals(root: XmlNode, policy: RepoTierPolicy): Array<{ signal: TierSignal; path: string }> {
  const paths = specPathEntries(root)
    .map((entry) => normalizeRepoPath(entry.path))
    .filter((path) => path !== '' && !policy.exclude.some((pattern) => pattern.test(path)))
  const fired: Array<{ signal: TierSignal; path: string }> = []
  for (const signal of policy.signals) {
    const path = paths.find((candidate) => signal.patterns.some((pattern) => pattern.test(candidate)))
    if (path !== undefined) fired.push({ signal, path })
  }
  return fired
}

/**
 * tier-floor: the tier is at least the highest floor its <paths> fire. Tier 2 under a
 * floor-3 signal passes as a warning only when the rationale records "override:"
 * (the architect's explicit decision); anything else below the floor is an error.
 * verify-profile: the spec pins one allowed profile, and a fired signal that names a
 * profile (migration surfaces) fixes it.
 */
function lintRepoPolicy(
  root: XmlNode,
  verdict: LintVerdict,
  report: (rule: string, message: string) => void,
  enforce: boolean,
  level: string,
  policy: RepoTierPolicy | undefined,
): void {
  const fired = policy === undefined ? [] : firedTierSignals(root, policy)

  if (policy !== undefined && ['1', '2', '3'].includes(level)) {
    const floor = fired.reduce((max, entry) => Math.max(max, entry.signal.floor), 1)
    const current = Number(level)
    if (current < floor) {
      const reasons = fired
        .filter((entry) => entry.signal.floor > current)
        .map((entry) => `${entry.signal.id} (floor ${entry.signal.floor}: ${entry.signal.label}) via ${entry.path}`)
        .join('; ')
      const tierEl = childAt(root, 'tier')
      const rationale = tierEl === undefined ? '' : childText(tierEl, 'rationale')
      if (floor === 3 && current === 2 && /override:/i.test(rationale)) {
        verdict.warnings.push({ rule: 'tier-floor-override', message: `tier 2 below floor 3 by recorded override — ${reasons}` })
      } else {
        report('tier-floor', `tier ${current} is below the floor ${floor} its paths set — ${reasons}${floor === 3 && current === 2 ? ' (tier 2 needs "override: <reason>" in <tier><rationale>)' : ''}`)
      }
    }
  }

  const profileEl = childAt(root, 'verify-profile')
  const profile = (profileEl?.text ?? '').trim()
  if (profileEl === undefined || profile === '') {
    if (enforce) report('verify-profile', 'spec has no <verify-profile> (the verify-overlay closeout profile vv-plan copies into meta verify_overlay_profile)')
    return
  }
  const allowed = policy?.allowedProfiles ?? DEFAULT_VERIFY_PROFILES
  if (!allowed.includes(profile)) {
    verdict.errors.push({ rule: 'verify-profile', message: `<verify-profile> "${profile}" is not one of: ${allowed.join(', ')}` })
    return
  }
  const pinned = fired.find((entry) => entry.signal.profile !== '')
  if (pinned !== undefined && pinned.signal.profile !== profile) {
    report('verify-profile', `<verify-profile> is "${profile}" but ${pinned.path} fires ${pinned.signal.id}, which requires "${pinned.signal.profile}"`)
  }
}

/**
 * Pipeline artifacts a plan task may name without the spec declaring them: the package's own
 * .vvoc files, actor scenarios and evidence (monorepo or product dir), agent progress notes, and
 * the architecture graph the overlay's graph protocol makes a closeout task update.
 */
const PLAN_PATH_EXEMPT_RE = /^\.vvoc\/|^(?:projects\/[^/]+\/)?\.agents\/e2e\/|^\.agents\/progress\/|^docs\/plugin-architecture-graph\.xml$/

/** The source a co-located test pins: a.test.ts → a.ts, __tests__/a.test.ts → a.ts. */
function testSubject(path: string): string | undefined {
  const match = /^(.*?)(?:__tests__\/)?([^/]+?)\.(?:test|spec)(\.[cm]?[jt]sx?)$/.exec(path)
  return match === null ? undefined : `${match[1]}${match[2]}${match[3]}`
}

/**
 * plan-paths-subset: every task <file> lies inside the spec <paths> the architect approved —
 * the same path, a file under a declared directory, a directory holding declared paths, or a
 * test next to a declared source. Error while the plan is a draft; warning once approved (the
 * approval already happened, so the finding is history, not a gate).
 */
function lintPlanPathsSubset(planRoot: XmlNode, verdict: LintVerdict, specText: string | undefined, status: string): void {
  const spec = parseSpecText(specText)
  if (spec === undefined) return
  const declared = specPathEntries(spec).map((entry) => normalizeRepoPath(entry.path)).filter((path) => path !== '')
  if (declared.length === 0) return
  const covered = (path: string): boolean => declared.some((spec) => path === spec || path.startsWith(`${spec}/`) || spec.startsWith(`${path}/`))
  const outside: string[] = []
  for (const [task, files] of taskFilesOf(planRoot)) {
    for (const file of files) {
      if (PLAN_PATH_EXEMPT_RE.test(file) || covered(file)) continue
      const subject = testSubject(file)
      if (subject !== undefined && covered(subject)) continue
      outside.push(`${task}: ${file}${file.includes('/') ? '' : ' (not a repo-relative path)'}`)
    }
  }
  if (outside.length === 0) return
  const finding = {
    rule: 'plan-paths-subset',
    message: `${outside.length} task file(s) outside the spec <paths>: ${outside.slice(0, 6).join('; ')}${outside.length > 6 ? `; and ${outside.length - 6} more` : ''} — add them to the spec (re-approval) or drop them from the plan; <file> lists only files the task writes`,
  }
  if (status === 'draft') verdict.errors.push(finding)
  else verdict.warnings.push(finding)
}

/** verify-profile (plan side): plan meta verify_overlay_profile equals the spec's pinned <verify-profile>. */
function lintPlanVerifyProfile(planRoot: XmlNode, verdict: LintVerdict, specText: string | undefined): void {
  const spec = parseSpecText(specText)
  const pinned = (childAt(spec, 'verify-profile')?.text ?? '').trim()
  if (pinned === '') return
  const meta = childAt(planRoot, 'meta')
  const planned = (childAt(meta, 'verify_overlay_profile')?.text ?? '').trim() || 'baseline'
  if (planned !== pinned) {
    verdict.errors.push({ rule: 'verify-profile', message: `plan meta verify_overlay_profile is "${planned}" but the spec pins <verify-profile> "${pinned}"; copy it unchanged` })
  }
}

/**
 * Spec schema v2 (unique-tag specs only; legacy specs keep their own completeness rules).
 *
 * The tier drives review depth, triage bias and Tier 3 content, so it is persisted, not
 * inferred. Requirements (REQ-NNN, statement + acceptance) are what the plan is checked
 * against; without them the plan invents its acceptance criteria. A spec that already
 * carries <tier> or <requirements>, or is still a draft, is held to these rules as errors.
 * A pre-v2 spec that was approved or applied before the rules existed is grandfathered:
 * the same findings are warnings, so in-flight packages are not broken retroactively.
 */
function lintSpecSchema(root: XmlNode, verdict: LintVerdict, status: string, tierPolicy: RepoTierPolicy | undefined, isNew: boolean): void {
  if (isLegacyGeneration(root)) {
    if (isNew) verdict.errors.push({ rule: 'spec-v2-required', message: 'a new package (first approval, or dated on/after the overlay <v2-since>) cannot be a legacy (root-attribute) spec — write the v2 unique-tag spec' })
    return
  }
  const tier = childrenNamed(root, 'tier')[0]
  const requirements = childrenNamed(root, 'requirements')[0]
  // A pre-v2 tier name (<tier>formal</tier>) does not opt a spec into v2: only the v2 form
  // (<tier><level>), <requirements>, draft status, or a package date on/after <v2-since> does.
  // Grandfathering is by date, not by format: a new package cannot opt out by writing the old form.
  const enforce = specEnforced(root, status, isNew)
  const report = (rule: string, message: string): void => {
    if (enforce) verdict.errors.push({ rule, message: isNew && !isV2Tier(tier) && requirements === undefined && status !== 'draft' ? `${message} (new package — first approval or dated on/after <v2-since>: the pre-v2 form is not grandfathered)` : message })
    else verdict.warnings.push({ rule, message: `${message} (pre-v2 ${status} spec: warning only; new specs must carry it)` })
  }

  // Tier.
  const level = specTierLevel(root)
  if (tier === undefined) {
    report('spec-tier', 'spec has no <tier> (level 1|2|3 + rationale); downstream skills must not infer it')
  } else if (!isV2Tier(tier)) {
    report('spec-tier', `<tier> uses the pre-v2 name form "${(tier.text ?? '').trim()}"; new specs carry <level> 1|2|3 and <rationale>`)
  } else {
    if (!['1', '2', '3'].includes(level)) verdict.errors.push({ rule: 'spec-tier', message: `<tier><level> must be 1, 2 or 3, found "${level}"` })
    if (childText(tier, 'rationale') === '') verdict.errors.push({ rule: 'spec-tier', message: '<tier> has no <rationale>' })
  }

  // Goal (approved/applied is already covered by the completeness rule above).
  if (enforce && status === 'draft' && !hasContent(childrenNamed(root, 'goal')[0])) {
    verdict.errors.push({ rule: 'completeness', message: 'spec has no <goal>' })
  }

  // Requirements.
  const entries = requirements?.children ?? []
  const reqs = entries.filter((child) => REQUIREMENT_RE.test(child.name))
  if (reqs.length === 0) {
    report('spec-requirements', 'spec has no <requirements> with at least one REQ-NNN (statement + acceptance)')
  }
  const seen = new Set<string>()
  for (const entry of entries) {
    if (!REQUIREMENT_RE.test(entry.name)) {
      const hint = /^R-\d+$/.test(entry.name) ? ' — requirement ids are REQ-NNN; R-NNN is the plan renames entry' : ''
      verdict.errors.push({ rule: 'spec-requirements', message: `<requirements> child <${entry.name}> is not a REQ-NNN${hint}` })
      continue
    }
    if (seen.has(entry.name)) verdict.errors.push({ rule: 'identity', message: `duplicate requirement identity <${entry.name}>` })
    seen.add(entry.name)
    if (childText(entry, 'statement') === '') verdict.errors.push({ rule: 'spec-requirements', message: `<${entry.name}> has no <statement>` })
    if (!hasContent(childrenNamed(entry, 'acceptance')[0])) {
      verdict.errors.push({ rule: 'spec-requirements', message: `<${entry.name}> has no <acceptance> (the check that proves it)` })
    }
  }

  // Consumer contracts are CON-NNN: the plan's <consumer-coverage> entries are CC-NNN
  // and point at them, so a CC-NNN contract would collide with the plan entry ids.
  for (const entry of childrenOf(childAt(childAt(root, 'design'), 'consumer-contracts'))) {
    if (!CONTRACT_RE.test(entry.name)) {
      const hint = /^CC-\d+$/.test(entry.name) ? ' — consumer contracts are CON-NNN; CC-NNN is the plan consumer-coverage entry' : ''
      report('consumer-contract-id', `<consumer-contracts> child <${entry.name}> is not a CON-NNN${hint}`)
    }
  }

  // Every implicit premise is resolved: kept by a REQ-NNN or dropped by an NG-<Id>.
  const nonGoals = new Set(childrenOf(childAt(root, 'non-goals')).map((child) => child.name))
  for (const premise of childrenOf(childAt(childAt(root, 'impact'), 'implicit-premises')).filter((child) => /^IP-\d+$/.test(child.name))) {
    if (premise.children.length === 0) {
      report('implicit-premise-resolution', `<${premise.name}> is unstructured — it needs <premise> and <resolved-by> (a REQ-NNN that keeps it or an NG-<Id> that drops it)`)
      continue
    }
    const resolvedBy = childText(premise, 'resolved-by')
    if (childText(premise, 'premise') === '') verdict.errors.push({ rule: 'implicit-premise-resolution', message: `<${premise.name}> has no <premise>` })
    if (resolvedBy === '') {
      report('implicit-premise-resolution', `<${premise.name}> is unresolved — <resolved-by> must name a REQ-NNN that keeps it or an NG-<Id> that drops it`)
    } else if (!seen.has(resolvedBy) && !nonGoals.has(resolvedBy)) {
      verdict.errors.push({ rule: 'implicit-premise-resolution', message: `<${premise.name}> is resolved by ${resolvedBy}, which is neither a requirement nor a non-goal of this spec` })
    }
  }

  const paths = specPathEntries(root)
  // A sketch cannot carry a shared-surface or destructive change.
  if (level === '1') {
    const reasons: string[] = []
    if (childrenNamed(root, 'impact').length > 0) reasons.push('<impact>')
    if (paths.some((entry) => entry.role === 'delete')) reasons.push('delete paths')
    if (paths.some((entry) => SHARED_SURFACE_RE.test(entry.path))) reasons.push('shared-surface paths')
    if (reasons.length > 0) {
      report('tier-sketch-shared-surface', `tier 1 (sketch) spec carries ${reasons.join(', ')} — raise it to tier 2`)
    }
  }

  // Tier 3 sections.
  if (level === '3') {
    const invariants = (childrenNamed(root, 'invariants')[0]?.children ?? []).filter((child) => INVARIANT_RE.test(child.name))
    if (invariants.length === 0) report('tier-formal-sections', 'tier 3 spec has no <invariants> with an INV-NNN')
    for (const inv of invariants) {
      if (childText(inv, 'statement') === '' || childText(inv, 'checked-by') === '') {
        report('tier-formal-sections', `<${inv.name}> needs both <statement> and <checked-by>`)
      }
    }
    if (!hasContent(childrenNamed(root, 'rollback')[0])) report('tier-formal-sections', 'tier 3 spec has no <rollback>')
    const modes = (childrenNamed(root, 'failure-modes')[0]?.children ?? []).filter((child) => FAILURE_MODE_RE.test(child.name))
    if (modes.length === 0) report('tier-formal-sections', 'tier 3 spec has no <failure-modes> with an FM-NNN')
    for (const mode of modes) {
      const missing = ['failure', 'detection', 'mitigation'].filter((name) => childText(mode, name) === '')
      if (missing.length > 0) report('tier-formal-sections', `<${mode.name}> has no ${missing.map((name) => `<${name}>`).join(', ')}`)
    }
    if (paths.some((entry) => MIGRATION_SURFACE_RE.test(entry.path)) && !hasContent(childrenNamed(root, 'migration')[0])) {
      report('tier-formal-sections', 'tier 3 spec changes migrations/schemas but has no <migration>')
    }
  }

  lintActorProof(root, verdict, report, reqs)
  lintRepoPolicy(root, verdict, report, enforce, level, tierPolicy)
}

/**
 * census-input-mismatch: the impact census must be the FINAL census, run on exactly the
 * spec's delete surface. <deleted-paths> equals the <paths> entries with role delete,
 * except paths inside a product submodule (the census cannot resolve them; the host
 * supplies the gitlink paths). Without host data a missing path is only a warning,
 * because the lint cannot tell whether it sits inside a submodule.
 */
function lintCensusInputs(root: XmlNode, verdict: LintVerdict, census: CensusLintData | undefined): void {
  const impact = childrenNamed(root, 'impact')[0]
  const censusEl = impact === undefined ? undefined : childrenNamed(impact, 'census')[0]
  if (censusEl === undefined) return
  const declared = new Set(childText(censusEl, 'deleted-paths').split(',').map(normalizeRepoPath).filter((value) => value !== ''))
  const deletes = new Set(specPathEntries(root).filter((entry) => entry.role === 'delete').map((entry) => normalizeRepoPath(entry.path)))
  const submodules = (census?.submodulePaths ?? []).map(normalizeRepoPath)
  const inSubmodule = (value: string): boolean => submodules.some((gitlink) => value === gitlink || value.startsWith(`${gitlink}/`))

  for (const value of declared) {
    if (!deletes.has(value)) {
      verdict.errors.push({ rule: 'census-input-mismatch', message: `census <deleted-paths> has ${value}, which <paths> does not delete — re-run the final census on the spec's delete surface` })
    }
  }
  for (const value of deletes) {
    if (declared.has(value) || inSubmodule(value)) continue
    const message = `<paths> deletes ${value}, but the census did not include it in <deleted-paths> — re-run the final census on the spec's delete surface`
    if (census?.submodulePaths !== undefined) verdict.errors.push({ rule: 'census-input-mismatch', message })
    else verdict.warnings.push({ rule: 'census-input-mismatch', message: `${message} (no host submodule data; error unless the path is inside a submodule)` })
  }
}

/**
 * requirement-coverage (PLAN lint): every spec REQ-NNN has a <requirement-coverage> entry
 * that names existing covering tasks (dep-T-NNN) with acceptance criteria, or a program
 * deferral. Fires only when the sibling spec carries REQ-NNN, so pre-v2 packages are not
 * affected.
 */
function lintRequirementCoverage(planRoot: XmlNode, verdict: LintVerdict, specText: string | undefined): void {
  if (specText === undefined) return
  let spec: XmlNode
  try {
    spec = parseXmlLite(specText)
  } catch {
    return
  }
  const specReqs = (childrenNamed(spec, 'requirements')[0]?.children ?? []).map((child) => child.name).filter((name) => REQUIREMENT_RE.test(name))
  if (specReqs.length === 0) return

  const tasks = new Map(collect(planRoot, /^T-\d{3}$/).map((task) => [task.name, task] as const))
  const coverage = childrenNamed(planRoot, 'requirement-coverage')[0]
  const entries = new Map((coverage?.children ?? []).map((entry) => [entry.name, entry] as const))
  const known = new Set(specReqs)

  for (const name of entries.keys()) {
    if (!known.has(name)) verdict.errors.push({ rule: 'requirement-coverage', message: `<requirement-coverage> entry <${name}> is not a requirement of the spec` })
  }
  for (const req of specReqs) {
    const entry = entries.get(req)
    if (entry === undefined) {
      verdict.errors.push({ rule: 'requirement-coverage', message: `spec requirement ${req} has no <requirement-coverage> entry (covering tasks or a program deferral)` })
      continue
    }
    const deferred = childrenNamed(entry, 'deferral-target').some((target) => target.children.some((ref) => /^dep-P-/.test(ref.name)))
    const refs = (childrenNamed(entry, 'covered-by')[0]?.children ?? []).filter((ref) => /^dep-T-\d{3}$/.test(ref.name)).map((ref) => ref.name.slice('dep-'.length))
    if (refs.length === 0 && !deferred) {
      verdict.errors.push({ rule: 'requirement-coverage', message: `${req} names no covering task (dep-T-NNN) and no program deferral (dep-P-*)` })
    }
    for (const taskName of refs) {
      const task = tasks.get(taskName)
      if (task === undefined) {
        verdict.errors.push({ rule: 'requirement-coverage', message: `${req} is covered by ${taskName}, which the plan does not have` })
        continue
      }
      const acceptance = childrenNamed(task, 'acceptance')[0]
      const criteria = (acceptance?.children ?? []).filter((child) => /^AC-\d{3}$/.test(child.name) || child.name === 'criterion')
      if (criteria.length === 0) verdict.errors.push({ rule: 'requirement-coverage', message: `${req} is covered by ${taskName}, which has no acceptance criteria (AC-NNN)` })
    }
  }
}

/** Parse sibling spec text for plan-side rules; undefined when absent or unparsable. */
function parseSpecText(specText: string | undefined): XmlNode | undefined {
  if (specText === undefined) return undefined
  try {
    return parseXmlLite(specText)
  } catch {
    return undefined
  }
}

/**
 * consumer-contract-coverage (PLAN lint): every spec <design> consumer contract CON-NNN is
 * named by some plan <consumer-coverage> entry's <contract>; a <contract> naming a contract
 * the spec lacks is an error. Silent for specs without CON-NNN (pre-v2 packages).
 */
function lintConsumerContractCoverage(planRoot: XmlNode, verdict: LintVerdict, specText: string | undefined): void {
  const spec = parseSpecText(specText)
  const design = spec === undefined ? undefined : childrenNamed(spec, 'design')[0]
  const contracts = childrenOf(childAt(design, 'consumer-contracts'))
    .map((child) => child.name)
    .filter((name) => CONTRACT_RE.test(name))
  if (contracts.length === 0) return
  const known = new Set(contracts)
  const named = new Set<string>()
  for (const entry of (childrenNamed(planRoot, 'consumer-coverage')[0]?.children ?? []).filter((child) => /^CC-/.test(child.name))) {
    for (const contract of childrenNamed(entry, 'contract')) {
      const value = (contract.text ?? '').trim()
      if (value === '') continue
      if (!known.has(value)) verdict.errors.push({ rule: 'consumer-contract-coverage', message: `<${entry.name}> names contract ${value}, which the spec <design> does not have` })
      named.add(value)
    }
  }
  for (const contract of contracts) {
    if (!named.has(contract)) {
      verdict.errors.push({ rule: 'consumer-contract-coverage', message: `spec consumer contract ${contract} is not named by any plan <consumer-coverage> entry (<contract>${contract}</contract>)` })
    }
  }
}

/**
 * requirement-attainment (PLAN lint, receipt time): every task that covers a spec
 * REQ-NNN (non-deferred) has at least one exit-0 receipt with its task_id. This is the
 * mechanical half of requirement attainment; whether that receipt actually proves the
 * requirement's acceptance is judged in the vv-review goal-attainment ledger.
 */
function lintRequirementAttainment(planRoot: XmlNode, verdict: LintVerdict, specText: string | undefined, receipts: ReceiptLike[]): void {
  const spec = parseSpecText(specText)
  if (spec === undefined) return
  const reqs = (childrenNamed(spec, 'requirements')[0]?.children ?? []).map((child) => child.name).filter((name) => REQUIREMENT_RE.test(name))
  if (reqs.length === 0) return
  const coverage = childrenNamed(planRoot, 'requirement-coverage')[0]
  for (const req of reqs) {
    const entry = coverage === undefined ? undefined : childrenNamed(coverage, req)[0]
    if (entry === undefined) continue // requirement-coverage reports the missing entry
    const refs = (childrenNamed(entry, 'covered-by')[0]?.children ?? []).filter((ref) => /^dep-T-\d{3}$/.test(ref.name)).map((ref) => ref.name.slice('dep-'.length))
    for (const taskName of refs) {
      const own = receipts.filter((receipt) => receipt.task_id === taskName)
      if (own.length === 0) {
        verdict.errors.push({ rule: 'requirement-attainment', message: `${req}: covering task ${taskName} has no receipts.jsonl line — the requirement is unproven` })
      } else if (!own.some((receipt) => receipt.exit_code === 0)) {
        verdict.errors.push({ rule: 'requirement-attainment', message: `${req}: covering task ${taskName} has no exit_code 0 receipt — the requirement is unproven` })
      }
    }
  }
}

// ── Actor proof (E2E-first definition of done) ────────────────────────────────

/** Requirement proof kinds, in order of preference. */
const PROOF_KINDS = new Set(['e2e', 'probe', 'command'])
const ACTOR_RE = /^ACT-[A-Z][A-Z0-9-]*$/
/** Runtime source a user or caller can exercise: src/ code and SFCs, not tests or declarations. */
const RUNTIME_SOURCE_RE = /(?:^|\/)src\/.*\.(?:[cm]?[jt]sx?|vue)$/
const TEST_SOURCE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)__tests__\/|\.d\.ts$/

/** The proof kind a spec requirement declares ('' when absent). */
function requirementProof(req: XmlNode): string {
  return childText(req, 'proof').toLowerCase()
}

/**
 * requirement-proof: every REQ declares e2e | probe | command; e2e and probe name their
 * actors (dep-ACT-<Id> in <observed-by>, each declared in <actors>); command carries a
 * <no-actor-because>. e2e-primary: a change to runtime source is proven by at least one
 * actor (e2e or probe) — a runtime change proven only by commands is the "green unit
 * suite" failure mode, where agent-written tests pass by construction.
 */
function lintActorProof(root: XmlNode, verdict: LintVerdict, report: (rule: string, message: string) => void, reqs: XmlNode[]): void {
  if (reqs.length === 0) return
  const actors = new Set(childrenOf(childAt(root, 'actors')).map((child) => child.name).filter((name) => ACTOR_RE.test(name)))
  for (const name of childrenOf(childAt(root, 'actors')).map((child) => child.name)) {
    if (!ACTOR_RE.test(name)) verdict.errors.push({ rule: 'requirement-proof', message: `<actors> child <${name}> is not an ACT-<Id>` })
  }
  let actorProven = 0
  for (const req of reqs) {
    const proof = requirementProof(req)
    if (proof === '') {
      report('requirement-proof', `<${req.name}> has no <proof> (e2e | probe | command)`)
      continue
    }
    if (!PROOF_KINDS.has(proof)) {
      verdict.errors.push({ rule: 'requirement-proof', message: `<${req.name}> <proof> "${proof}" is not e2e, probe or command` })
      continue
    }
    if (proof === 'command') {
      if (childText(req, 'no-actor-because') === '') {
        report('requirement-proof', `<${req.name}> is proven by a command but has no <no-actor-because> — if an actor can observe it, its proof is e2e or probe`)
      }
      continue
    }
    actorProven += 1
    const refs = childrenOf(childAt(req, 'observed-by')).map((ref) => ref.name).filter((name) => name.startsWith('dep-'))
    if (refs.length === 0) {
      report('requirement-proof', `<${req.name}> (proof ${proof}) names no actor in <observed-by> (dep-ACT-<Id>)`)
    }
    for (const ref of refs) {
      const actor = ref.slice('dep-'.length)
      if (!actors.has(actor)) verdict.errors.push({ rule: 'requirement-proof', message: `<${req.name}> is observed by ${actor}, which <actors> does not declare` })
    }
  }
  const runtime = specPathEntries(root)
    .map((entry) => normalizeRepoPath(entry.path))
    .filter((path) => RUNTIME_SOURCE_RE.test(path) && !TEST_SOURCE_RE.test(path))
  if (runtime.length > 0 && actorProven === 0 && reqs.every((req) => requirementProof(req) !== '')) {
    report('e2e-primary', `the change edits runtime source (${runtime[0]}${runtime.length > 1 ? ` and ${runtime.length - 1} more` : ''}) but no requirement is proven by an actor (e2e | probe); tests written by the implementer are not acceptance of user-observable behavior`)
  }
}

const SHA256_RE = /^[0-9a-f]{64}$/
const AMENDMENT_FIELDS = ['trigger', 'reason', 'changes', 'spec-before', 'affects', 're-review'] as const

/**
 * amendment-record: every AMD-NNN of <amendments> carries the fields the amendment mode records,
 * and spec-before is a sha256. amendment-unrecorded: every approved spec digest a re-approval
 * replaced (host: approvals.json `superseded`) is explained by an AMD-NNN spec-before.
 */
function lintAmendments(root: XmlNode, verdict: LintVerdict, status: string, superseded: string[] | undefined): void {
  const section = childAt(root, 'amendments')
  const records = childrenOf(section)
  for (const child of records) {
    if (!/^AMD-\d{3}$/.test(child.name)) {
      verdict.errors.push({ rule: 'amendment-record', message: `<amendments> holds <${child.name}>; entries are AMD-NNN` })
      continue
    }
    const missing = AMENDMENT_FIELDS.filter((field) => childText(child, field) === '' && !hasContent(childAt(child, field)))
    if (missing.length > 0) {
      verdict.errors.push({ rule: 'amendment-record', message: `<${child.name}> is missing ${missing.map((field) => `<${field}>`).join(', ')}` })
    }
    const before = childText(child, 'spec-before').toLowerCase().replace(/^sha256:/, '')
    if (before !== '' && !SHA256_RE.test(before)) {
      verdict.errors.push({ rule: 'amendment-record', message: `<${child.name}> spec-before must be the replaced spec.xml sha256 (64 hex), found "${before.slice(0, 20)}"` })
    }
  }
  if (superseded === undefined || superseded.length === 0) return
  const recorded = new Set(records.map((record) => childText(record, 'spec-before').toLowerCase().replace(/^sha256:/, '')))
  for (const digest of superseded) {
    const normalized = digest.trim().toLowerCase()
    if (recorded.has(normalized)) continue
    const finding = { rule: 'amendment-unrecorded', message: `approved spec ${normalized.slice(0, 12)} was replaced by a later approval, but no <amendments> AMD-NNN names it as spec-before — record the amendment (vv-spec references/amendment.md)` }
    if (status === 'applied') verdict.warnings.push(finding)
    else verdict.errors.push(finding)
  }
}

/** Lesson slugs referenced by an artifact's <lessons> (dep-<slug> children). */
function lessonRefsOf(root: XmlNode): string[] {
  return childrenOf(childAt(root, 'lessons')).filter((child) => child.name.startsWith('dep-')).map((child) => child.name.slice('dep-'.length))
}

/**
 * lesson-ref: every <lessons> child is dep-<slug> and resolves to an index entry whose file exists.
 * lesson-unreferenced: a path-bound lesson whose applies-to-paths match the artifact's paths is
 * referenced. Returns the referenced slugs.
 */
function lintLessonRefs(root: XmlNode, verdict: LintVerdict, status: string, index: LessonIndexEntry[], paths: string[], strict = false): string[] {
  const byslug = new Map(index.map((entry) => [entry.slug, entry] as const))
  const report = (message: string): void => {
    if (status === 'draft') verdict.errors.push({ rule: 'lesson-ref', message })
    else verdict.warnings.push({ rule: 'lesson-ref', message })
  }
  for (const child of childrenOf(childAt(root, 'lessons'))) {
    if (!/^dep-[a-z0-9][a-z0-9-]*$/.test(child.name)) report(`<lessons> holds <${child.name}>; entries are dep-<lesson-slug> refs`)
  }
  const refs = lessonRefsOf(root)
  for (const slug of refs) {
    const entry = byslug.get(slug)
    if (entry === undefined) report(`lesson ${slug} is not in .vvoc/lessons/index.xml`)
    else if (entry.exists === false) report(`lesson ${slug} is indexed but its file ${entry.path} is missing`)
  }
  const unreferenced: string[] = []
  for (const entry of index) {
    if (entry.appliesToPaths.length === 0 || refs.includes(entry.slug)) continue
    const patterns = entry.appliesToPaths.map(globToRegExp)
    const hit = paths.find((path) => patterns.some((pattern) => pattern.test(path)))
    if (hit !== undefined) unreferenced.push(`${entry.slug} (${hit})`)
  }
  if (unreferenced.length > 0) {
    const finding = { rule: 'lesson-unreferenced', message: `path-bound lesson(s) apply but are not in <lessons>: ${unreferenced.join(', ')} — read them and add the refs` }
    // A package dated on/after <v2-since> (or a draft) cannot skip a lesson bound to its paths.
    if (strict || status === 'draft') verdict.errors.push(finding)
    else verdict.warnings.push(finding)
  }
  return refs
}

/** Parse .vvoc/lessons/index.xml into entries (empty for an unparsable index). */
export function parseLessonIndex(text: string): LessonIndexEntry[] {
  let root: XmlNode
  try {
    root = parseXmlLite(text)
  } catch {
    return []
  }
  return childrenNamed(root, 'entry').map((entry) => ({
    slug: childText(entry, 'slug'),
    path: childText(entry, 'path'),
    appliesToPaths: childText(entry, 'applies-to-paths').split(/\s+/).map((glob) => glob.trim()).filter((glob) => glob !== ''),
  })).filter((entry) => entry.slug !== '')
}

/** Program package statuses consistent with each spec status. */
const PROGRAM_STATUS_FOR: Readonly<Record<string, readonly string[]>> = {
  draft: ['spec-draft'],
  approved: ['spec-approved', 'executing'],
  applied: ['applied'],
}

/**
 * program-link: <program> and <package-id> come together and resolve to a package node that points
 * back at this spec. program-status-drift: the node status follows the spec lifecycle.
 * program-sequence: the packages this one depends on are applied before it executes.
 */
function lintProgramLink(root: XmlNode, verdict: LintVerdict, status: string, link: ProgramLinkData | undefined): void {
  const program = childText(root, 'program')
  const packageId = childText(root, 'package-id')
  if (program === '' && packageId === '') return
  if (program === '' || packageId === '') {
    verdict.errors.push({ rule: 'program-link', message: `a program package spec needs both <program> (program.xml path) and <package-id> (P-<Id>); found only <${program === '' ? 'package-id' : 'program'}>` })
    return
  }
  if (!/^P-[A-Za-z0-9-]+$/.test(packageId)) {
    verdict.errors.push({ rule: 'program-link', message: `<package-id> must be a program node id P-<Id>, found "${packageId}"` })
    return
  }
  if (link === undefined) return
  if (!link.found) {
    verdict.errors.push({ rule: 'program-link', message: `<program> ${program} cannot be read or parsed` })
    return
  }
  const node = link.node
  if (node === undefined) {
    verdict.errors.push({ rule: 'program-link', message: `${program} has no package node <${packageId}>` })
    return
  }
  if (node.specPathMatches === false) {
    const finding = { rule: 'program-link', message: `program node ${packageId} <spec> names another spec — point it at this package` }
    if (status === 'applied') verdict.warnings.push(finding)
    else verdict.errors.push(finding)
  }
  const expected = PROGRAM_STATUS_FOR[status]
  if (expected !== undefined && !expected.includes(node.status)) {
    verdict.warnings.push({ rule: 'program-status-drift', message: `spec is ${status} but program node ${packageId} is "${node.status || 'empty'}" (expected ${expected.join(' or ')})` })
  }
  if (status !== 'applied') {
    const pending = node.depends.filter((dep) => dep.status !== 'applied' && dep.status !== 'resolved-deferred')
    if (pending.length > 0) {
      verdict.warnings.push({ rule: 'program-sequence', message: `${packageId} depends on ${pending.map((dep) => `${dep.id} (${dep.status || 'no status'})`).join(', ')}, not applied yet — sequence them or explain in the approval card` })
    }
  }
}

/** Spec requirements whose proof is e2e or probe, with that proof kind. */
function actorProvenRequirements(spec: XmlNode): Map<string, string> {
  const out = new Map<string, string>()
  for (const req of childrenOf(childAt(spec, 'requirements')).filter((child) => REQUIREMENT_RE.test(child.name))) {
    const proof = requirementProof(req)
    if (proof === 'e2e' || proof === 'probe') out.set(req.name, proof)
  }
  return out
}

/** Covering task names of one requirement-coverage entry (deferred entries yield none). */
function coveringTasks(planRoot: XmlNode, req: string): string[] {
  const entry = childAt(childAt(planRoot, 'requirement-coverage'), req)
  return childrenOf(childAt(entry, 'covered-by')).filter((ref) => /^dep-T-\d{3}$/.test(ref.name)).map((ref) => ref.name.slice('dep-'.length))
}

/** e2e-scenario-coverage: every e2e/probe requirement has a covering task whose verification names a scenario. */
function lintE2eScenarioCoverage(planRoot: XmlNode, verdict: LintVerdict, specText: string | undefined): void {
  const spec = parseSpecText(specText)
  if (spec === undefined) return
  const tasks = new Map(collect(planRoot, /^T-\d{3}$/).map((task) => [task.name, task] as const))
  for (const [req, proof] of actorProvenRequirements(spec)) {
    const covering = coveringTasks(planRoot, req)
    if (covering.length === 0) continue // requirement-coverage reports a missing entry; a deferral needs no scenario here
    const scenario = covering.some((name) => {
      const task = tasks.get(name)
      return task !== undefined && childText(childAt(task, 'verification') ?? task, 'scenario') !== ''
    })
    if (!scenario) {
      verdict.errors.push({ rule: 'e2e-scenario-coverage', message: `${req} (proof ${proof}) is covered by ${covering.join(', ')}, but none names a <verification><scenario> — an actor scenario, not a unit test, proves it` })
    }
  }
}

/**
 * requirement-e2e-evidence: an e2e/probe requirement is attained only by a passing actor-run
 * receipt of a covering task. actor-run-stale: with host freshness data, that receipt must also
 * have run at or after the last commit touching every covering task's files.
 */
function lintRequirementE2eEvidence(
  planRoot: XmlNode,
  verdict: LintVerdict,
  specText: string | undefined,
  receipts: ReceiptLike[],
  freshness: ActorRunFreshness[] | undefined,
): void {
  const spec = parseSpecText(specText)
  if (spec === undefined) return
  const byTask = new Map((freshness ?? []).map((entry) => [entry.task_id, entry] as const))
  for (const [req, proof] of actorProvenRequirements(spec)) {
    const covering = coveringTasks(planRoot, req)
    if (covering.length === 0) continue
    const kinds = proof === 'e2e' ? ['e2e'] : ['e2e', 'probe']
    const passed = receipts.filter((receipt) => receipt.task_id !== undefined && covering.includes(receipt.task_id)
      && kinds.includes((receipt.kind ?? '').toLowerCase()) && receipt.exit_code === 0)
    if (passed.length === 0) {
      verdict.errors.push({ rule: 'requirement-e2e-evidence', message: `${req} (proof ${proof}) has no passing ${kinds.join('/')} receipt from its covering tasks (${covering.join(', ')}); a unit or command receipt does not prove it` })
      continue
    }
    if (freshness === undefined) continue
    const constraints = covering.map((task) => byTask.get(task)).filter((entry): entry is ActorRunFreshness => entry?.last_change_oid !== undefined)
    const fresh = passed.some((receipt) => {
      const head = receipt.head_oid?.trim() ?? ''
      return head !== '' && constraints.every((entry) => entry.fresh_heads.includes(head))
    })
    if (!fresh) {
      const latest = constraints.map((entry) => `${entry.task_id}@${(entry.last_change_oid ?? '').slice(0, 12)}`).join(', ')
      verdict.errors.push({ rule: 'actor-run-stale', message: `${req} (proof ${proof}): every passing ${kinds.join('/')} receipt ran before the last code change of its covering tasks (${latest}) or has no head_oid — re-run the scenario after the final commit` })
    }
  }
}

/** Every <verification><scenario> path the plan names, normalized and deduplicated. */
function scenarioPathsOf(planRoot: XmlNode): string[] {
  const out = new Set<string>()
  for (const verification of collect(planRoot, /^verification$/)) {
    for (const scenario of childrenNamed(verification, 'scenario')) {
      const path = normalizeRepoPath(scenario.text ?? '')
      if (path !== '') out.add(path)
    }
  }
  return [...out]
}

/** Host helper: the scenario paths a plan names (empty for an unparsable plan). */
export function planScenarioPaths(planText: string): string[] {
  try {
    return scenarioPathsOf(parseXmlLite(planText))
  } catch {
    return []
  }
}

/** Each task's <file> paths (separated by whitespace, commas or semicolons). */
function taskFilesOf(planRoot: XmlNode): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const task of collect(planRoot, /^T-\d{3}$/)) {
    const files = childrenNamed(task, 'file')
      .flatMap((file) => (file.text ?? '').split(/[\s,;]+/))
      .map(normalizeRepoPath)
      .filter((path) => path !== '')
    out.set(task.name, [...new Set(files)])
  }
  return out
}

/** Host helper: each task's <file> paths (empty for an unparsable plan). */
export function planTaskFiles(planText: string): Map<string, string[]> {
  try {
    return taskFilesOf(parseXmlLite(planText))
  } catch {
    return new Map()
  }
}

/**
 * scenario-stale-approval / scenario-unpinned: while the plan is approved, every scenario it
 * names must match the digest spec_guard_approve pinned with the plan. A plan approved before
 * scenario pinning existed (no scenario pin at all) only warns.
 */
function lintScenarioPins(planRoot: XmlNode, verdict: LintVerdict, options: PlanLintOptions): void {
  if (options.scenarioPins === undefined) return
  const paths = scenarioPathsOf(planRoot)
  if (paths.length === 0) return
  const pins = new Map(options.scenarioPins.map((pin) => [normalizeRepoPath(pin.path), pin] as const))
  const pinningActive = options.scenarioPins.some((pin) => (pin.approvedSha256 ?? '') !== '')
  for (const path of paths) {
    const pin = pins.get(path)
    const approved = pin?.approvedSha256?.trim().toLowerCase() ?? ''
    if (approved === '') {
      const finding = { rule: 'scenario-unpinned', message: `scenario ${path} has no approval digest — spec_guard_approve on plan.xml pins it with the plan` }
      if (pinningActive) verdict.errors.push(finding)
      else verdict.warnings.push(finding)
      continue
    }
    const current = pin?.currentSha256?.trim().toLowerCase() ?? ''
    if (current === '') {
      verdict.errors.push({ rule: 'scenario-stale-approval', message: `scenario ${path} was approved (${approved.slice(0, 12)}) but is missing now — restore it or get the architect's approval and re-run spec_guard_approve` })
    } else if (current !== approved) {
      verdict.errors.push({ rule: 'scenario-stale-approval', message: `scenario ${path} changed after approval (recorded ${approved.slice(0, 12)}, current ${current.slice(0, 12)}) — fix the code, not the scenario; a scenario change needs the architect's approval and a re-run of spec_guard_approve` })
    }
  }
}

// ── P1 cross-scope rules (generation-neutral; host-supplied census) ──────────

/** Shared surfaces that trigger impact-present (db/schemas, contracts, migrations). */
const SHARED_SURFACE_RE = /(?:^|\/)(?:db\/schemas|contracts|migrations)(?:\/|$)|\.sql$|(?:^|\/)drizzle(?:\/|$)/i

/** Normalize a scope name for matching: strip a leading S- and lowercase. */
function normScope(name: string): string {
  return name.replace(/^S-/i, '').toLowerCase()
}

/** The spec's declared <paths> entries (P-NNN <path> text). */
function specDeclaredPaths(root: XmlNode): string[] {
  const pathsEl = childrenNamed(root, 'paths')[0]
  if (pathsEl === undefined) return []
  const out: string[] = []
  for (const entry of pathsEl.children) {
    const value = (childrenNamed(entry, 'path')[0]?.text ?? '').trim()
    if (value !== '') out.push(value)
  }
  return out
}

/** impact-present: spec <paths> touching a shared surface require <impact>. */
function lintImpactPresent(root: XmlNode, verdict: LintVerdict): void {
  const touchesShared = specDeclaredPaths(root).some((path) => SHARED_SURFACE_RE.test(path))
  const hasImpact = childrenNamed(root, 'impact').length > 0
  if (touchesShared && !hasImpact) {
    verdict.errors.push({ rule: 'impact-present', message: 'spec <paths> touch a shared surface (db/schemas/, contracts/, migrations) but <impact> is missing' })
  }
  // #4 nudge: a cross-scope spec should carry the design-reasoning artifact (consequence
  // inventory / consumer contracts / decomposition / pre-mortem). Advisory, not a hard gate.
  if (hasImpact && childrenNamed(root, 'design').length === 0) {
    verdict.warnings.push({ rule: 'design-reasoning-missing', message: 'cross-scope spec has <impact> but no <design> section (consequence-first / consumer-driven / strangler / pre-mortem); see design-template.xml' })
  }
}

/** Census-dependent spec rules. The host supplies census values; lint compares only. */
function lintCensusSpec(root: XmlNode, verdict: LintVerdict, census: CensusLintData): void {
  if (census.refReachable === false) {
    verdict.errors.push({ rule: 'census-ref-unreachable', message: 'pinned census ref is unreachable (shallow clone / GC)' })
  }
  for (const path of census.pathUnresolvable ?? []) {
    verdict.errors.push({ rule: 'census-path-unresolvable', message: `declared delete/rename path fails resolution at baselineRef: ${path}` })
  }

  const impact = childrenNamed(root, 'impact')[0]
  const censusEl = impact === undefined ? undefined : childrenNamed(impact, 'census')[0]
  const claimedDigest = censusEl === undefined ? undefined : (childrenNamed(censusEl, 'output-digest')[0]?.text ?? '').trim()
  if (claimedDigest !== undefined && claimedDigest !== '' && census.outputDigest !== undefined && claimedDigest !== census.outputDigest) {
    verdict.errors.push({ rule: 'census-stale', message: `claimed census digest ${claimedDigest.slice(0, 12)} ≠ host re-computation ${census.outputDigest.slice(0, 12)} at the pinned ref — re-census + re-approval required` })
  }

  const dispositionByScope = new Map<string, string>()
  if (impact !== undefined) {
    for (const scopeNode of impact.children.filter((child) => /^S-/.test(child.name))) {
      const disposition = (childrenNamed(scopeNode, 'disposition')[0]?.text ?? '').trim()
      dispositionByScope.set(normScope(scopeNode.name), disposition)
    }
  }

  const perScope = census.perScope ?? []
  for (const consumer of perScope) {
    if (consumer.hardCount <= 0) continue
    const disposition = dispositionByScope.get(normScope(consumer.scope))
    if (disposition === 'verified-untouched') {
      verdict.errors.push({ rule: 'untouched-contradicted', message: `scope ${consumer.scope} declared verified-untouched but the host census found ${consumer.hardCount} hard edge(s)` })
    }
    if (disposition !== 'cover-in-plan' && disposition !== 'defer-to-program') {
      verdict.errors.push({ rule: 'census-impact-coverage', message: `host-census consumer scope ${consumer.scope} (${consumer.hardCount} hard edges) is not in <impact> as cover-in-plan/defer-to-program` })
    }
  }

  const threshold = census.fanoutThreshold ?? 3
  const fanout = perScope.filter((consumer) => consumer.hardCount > 0).length
  if (fanout >= threshold) {
    // The gate forces a decomposition choice. A declared program satisfies it — do not
    // fire when the spec already declares decomposition=program + a program path (found
    // in the live dry-run: the gate fired even with a valid program).
    const decomposition = (impact?.children.find((child) => child.name === 'decomposition')?.text ?? '').trim()
    const programPath = (impact?.children.find((child) => child.name === 'program')?.text ?? '').trim()
    const hasProgram = decomposition === 'program' && programPath !== ''
    if (!hasProgram) {
      const finding: LintFinding = { rule: 'cross-scope-fanout', message: `fan-out ${fanout} production consumer scopes ≥ threshold ${threshold} (cross_scope_cascade); program decomposition required in ERROR mode` }
      if ((census.fanoutMode ?? 'warn') === 'error') verdict.errors.push(finding)
      else verdict.warnings.push(finding)
    }
  }
}

/** census-incomplete (PLAN lint): plan <deletes>/<renames> ⊆ spec-pinned census set. */
function lintCensusIncomplete(planRoot: XmlNode, verdict: LintVerdict, census: CensusLintData): void {
  const specSet = census.specCensusSet
  if (specSet === undefined) return
  const specSymbols = new Set(specSet.symbols.map((symbol) => symbol.toLowerCase()))
  const specPaths = new Set(specSet.paths)
  // Symmetric with lintCensusInputs: a delete/rename path inside a product submodule cannot be a
  // census input (the census worktree never populates submodule files), so the spec-pinned census
  // set structurally cannot contain it. Exempt it here exactly as the spec side does; the execution
  // gate (spec_guard_undeclared_deletion) still checks the actual submodule deletion against the
  // plan's declared <deletes>/<renames> paths, so no coverage is lost.
  const submodules = (census.submodulePaths ?? []).map(normalizeRepoPath)
  const inSubmodule = (value: string): boolean => submodules.some((gitlink) => value === gitlink || value.startsWith(`${gitlink}/`))
  for (const entry of collect(planRoot, /^D-\d+$/)) {
    const path = (childrenNamed(entry, 'path')[0]?.text ?? '').trim()
    const symbol = (childrenNamed(entry, 'symbol')[0]?.text ?? '').trim()
    if (path !== '' && !specPaths.has(path) && !inSubmodule(normalizeRepoPath(path))) {
      verdict.errors.push({ rule: 'census-incomplete', message: `plan deletes path ${path} is absent from the spec-pinned census set` })
    }
    if (symbol !== '' && !specSymbols.has(symbol.toLowerCase())) {
      verdict.errors.push({ rule: 'census-incomplete', message: `plan deletes symbol ${symbol} is absent from the spec-pinned census set` })
    }
  }
  for (const entry of collect(planRoot, /^R-\d+$/)) {
    const from = (childrenNamed(entry, 'from')[0]?.text ?? '').trim()
    if (from !== '' && !specPaths.has(from) && !specSymbols.has(from.toLowerCase()) && !inSubmodule(normalizeRepoPath(from))) {
      verdict.errors.push({ rule: 'census-incomplete', message: `plan renames from ${from} is absent from the spec-pinned census set` })
    }
  }
}

// ── P3 plan/program cross-scope rules (generation-neutral) ───────────────────

/**
 * consumer-coverage (PLAN lint): every spec <impact> consumer scope (disposition
 * cover-in-plan / defer-to-program) maps to ≥1 plan task <scope> or a consumer-coverage
 * entry (covered-by / deferral-target). Reads the sibling spec via host-supplied specText.
 */
function lintConsumerCoverage(planRoot: XmlNode, verdict: LintVerdict, specText: string | undefined): void {
  if (specText === undefined) return
  let spec: XmlNode
  try {
    spec = parseXmlLite(specText)
  } catch {
    return
  }
  const impact = childrenNamed(spec, 'impact')[0]
  if (impact === undefined) return
  const consumerScopes: string[] = []
  for (const scopeNode of impact.children.filter((child) => /^S-/.test(child.name))) {
    const disposition = (childrenNamed(scopeNode, 'disposition')[0]?.text ?? '').trim()
    if (disposition === 'cover-in-plan' || disposition === 'defer-to-program') consumerScopes.push(normScope(scopeNode.name))
  }
  if (consumerScopes.length === 0) return

  const taskScopes = new Set<string>()
  for (const task of collect(planRoot, /^T-\d{3}$/)) {
    const scope = (childrenNamed(task, 'scope')[0]?.text ?? '').trim()
    if (scope !== '') taskScopes.add(normScope(scope))
  }
  const coveredScopes = new Set<string>()
  const coverage = childrenNamed(planRoot, 'consumer-coverage')[0]
  if (coverage !== undefined) {
    for (const entry of coverage.children.filter((child) => /^CC-/.test(child.name))) {
      const scope = (childrenNamed(entry, 'scope')[0]?.text ?? '').trim()
      const hasDisposition = childrenNamed(entry, 'covered-by').length > 0 || childrenNamed(entry, 'deferral-target').length > 0
      if (scope !== '' && hasDisposition) coveredScopes.add(normScope(scope))
    }
  }
  for (const scope of consumerScopes) {
    if (!taskScopes.has(scope) && !coveredScopes.has(scope)) {
      verdict.errors.push({ rule: 'consumer-coverage', message: `spec impact consumer scope ${scope} is not covered by any plan task <scope> or consumer-coverage deferral` })
    }
  }
}

/**
 * cascade-concentration (PLAN lint): a single task must not concentrate a large
 * shared-surface deletion/rename (the CURRICULUM T-023 anti-pattern). Counts D-NNN
 * paths + R-NNN from-paths matching a shared surface per task. Threshold provisional
 * (pending archive calibration).
 */
const CASCADE_CONCENTRATION_THRESHOLD = 5
function lintCascadeConcentration(planRoot: XmlNode, verdict: LintVerdict, threshold: number = CASCADE_CONCENTRATION_THRESHOLD): void {
  for (const task of collect(planRoot, /^T-\d{3}$/)) {
    let count = 0
    for (const entry of collect(task, /^D-\d+$/)) {
      const path = (childrenNamed(entry, 'path')[0]?.text ?? '').trim()
      if (path !== '' && SHARED_SURFACE_RE.test(path)) count += 1
    }
    for (const entry of collect(task, /^R-\d+$/)) {
      const from = (childrenNamed(entry, 'from')[0]?.text ?? '').trim()
      if (from !== '' && SHARED_SURFACE_RE.test(from)) count += 1
    }
    if (count >= threshold) {
      verdict.errors.push({ rule: 'cascade-concentration', message: `task ${task.name} concentrates ${count} shared-surface deletions/renames (≥${threshold}); split across tasks/waves or declare a program` })
    }
  }
}

/**
 * program-dag (PROGRAM lint): the package DAG is acyclic, every dep-P ref resolves to
 * a declared P node, and every charter component is owned by exactly one package.
 */
export function lintProgram(text: string, options: SpecLintOptions = {}): LintVerdict {
  const verdict: LintVerdict = { errors: [], warnings: [] }
  let root: XmlNode
  try {
    root = parseXmlLite(text)
  } catch (error) {
    return malformed(verdict, error)
  }
  if (root.name !== 'program') verdict.errors.push({ rule: 'root', message: `root element must be <program>, found <${root.name}>` })
  const status = lifecycleStatus(root, options.status)
  if (!STATUSES.has(status)) verdict.errors.push({ rule: 'status', message: `status must be draft|approved|applied, found "${status}"` })
  checkApproval(verdict, 'program.xml', status, options)

  const packagesEl = childrenNamed(root, 'packages')[0]
  const packages = packagesEl === undefined ? [] : packagesEl.children.filter((child) => /^P-/.test(child.name))
  const packageIds = new Set(packages.map((pkg) => pkg.name))

  const edges = new Map<string, string[]>()
  for (const pkg of packages) {
    const deps: string[] = []
    for (const dep of collect(pkg, /^dep-P-/)) {
      const ref = dep.name.replace(/^dep-/, '')
      if (!packageIds.has(ref)) verdict.errors.push({ rule: 'reference', message: `package ${pkg.name} depends on unknown package ${ref}` })
      deps.push(ref)
    }
    edges.set(pkg.name, deps)
  }
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const visit = (id: string): string[] | undefined => {
    if (visiting.has(id)) return [id]
    if (visited.has(id)) return undefined
    visiting.add(id)
    for (const dep of edges.get(id) ?? []) {
      if (!packageIds.has(dep)) continue
      const cycle = visit(dep)
      if (cycle !== undefined) return [id, ...cycle]
    }
    visiting.delete(id)
    visited.add(id)
    return undefined
  }
  for (const id of edges.keys()) {
    const cycle = visit(id)
    if (cycle !== undefined) {
      verdict.errors.push({ rule: 'program-dag', message: `package dependency cycle: ${cycle.join(' -> ')}` })
      break
    }
  }

  const ownedBy = new Map<string, string>()
  for (const pkg of packages) {
    const owns = (childrenNamed(pkg, 'owns-components')[0]?.text ?? '').trim()
    for (const component of owns.split(',').map((item) => item.trim()).filter((item) => item !== '')) {
      const prior = ownedBy.get(component)
      if (prior !== undefined) verdict.errors.push({ rule: 'program-dag', message: `component ${component} owned by both ${prior} and ${pkg.name}` })
      else ownedBy.set(component, pkg.name)
    }
  }
  return verdict
}

// ── P4 addendum read-side (unresolved-addendum) ───────────────────────────────

/** Terminal addendum statuses (§12.2); anything else blocks execution. */
const ADDENDUM_TERMINAL = new Set(['resolved', 'resolved-deferred', 'resolved-spawned'])

/**
 * unresolved-addendum (P4 read-side): any ADD-NNN whose status is not terminal blocks
 * validate-plan. An addendum recorded by a dead executor must not rot silently — the
 * next invocation sees it here. Host reads impact-addendum.xml and passes the text in.
 */
export function lintAddendum(text: string, _options: SpecLintOptions = {}): LintVerdict {
  const verdict: LintVerdict = { errors: [], warnings: [] }
  let root: XmlNode
  try {
    root = parseXmlLite(text)
  } catch (error) {
    return malformed(verdict, error)
  }
  if (root.name !== 'impact-addendum') verdict.errors.push({ rule: 'root', message: `root element must be <impact-addendum>, found <${root.name}>` })
  for (const entry of root.children.filter((child) => /^ADD-/.test(child.name))) {
    const status = (childrenNamed(entry, 'status')[0]?.text ?? '').trim()
    if (!ADDENDUM_TERMINAL.has(status)) {
      verdict.errors.push({ rule: 'unresolved-addendum', message: `${entry.name} status "${status || 'missing'}" is not terminal (resolved/resolved-deferred/resolved-spawned); resolve before executing` })
    }
  }
  return verdict
}

// ── invariant-verification read-side (unverified-invariant) ──────────────────

/** Discharged invariant-verification statuses; anything else is a pending obligation. */
const INVARIANT_DISCHARGED = new Set(['verified', 'waived'])

/**
 * unverified-invariant: any IV-NNN in invariant-verification.xml whose status is not
 * discharged (verified/waived) blocks plan-close. A behavioral GRACE invariant surfaced as
 * at-risk becomes a tracked obligation; it cannot be silently ignored. Pure text check.
 */
/** Cap on blocking pending obligations; the rest are reported without stopping the close. */
export const DEFAULT_MAX_BLOCKING_OBLIGATIONS = 5

/**
 * unverified-invariant with a BLOCKING BUDGET.
 *
 * The first version made every pending obligation a hard error. That is correct per-item and
 * wrong in aggregate: one change to a shared symbol surfaced 33 behavioral invariants in the
 * real corpus, and 3675 behavioral invariants exist repo-wide. A gate that stops work on all
 * of them gets bypassed, so the budget keeps the signal (a handful of genuinely load-bearing
 * obligations must be discharged) while the remainder are listed as warnings with their ids —
 * visible, not silently dropped. `maxBlocking` is host-configurable; 0 disables blocking.
 */
export function lintInvariantVerification(
  text: string,
  options: SpecLintOptions & { maxBlocking?: number } = {},
): LintVerdict {
  const verdict: LintVerdict = { errors: [], warnings: [] }
  let root: XmlNode
  try {
    root = parseXmlLite(text)
  } catch (error) {
    return malformed(verdict, error)
  }
  if (root.name !== 'invariant-verification') verdict.errors.push({ rule: 'root', message: `root element must be <invariant-verification>, found <${root.name}>` })
  const maxBlocking = options.maxBlocking ?? DEFAULT_MAX_BLOCKING_OBLIGATIONS
  const pending: string[] = []
  const pendingDetail: string[] = []
  for (const entry of root.children.filter((child) => /^IV-/.test(child.name))) {
    const status = (childrenNamed(entry, 'status')[0]?.text ?? '').trim()
    if (INVARIANT_DISCHARGED.has(status)) continue
    const invariant = (childrenNamed(entry, 'invariant')[0]?.text ?? '').trim()
    pending.push(entry.name)
    pendingDetail.push(`${entry.name} (${invariant.slice(0, 80)})`)
  }
  for (const [index, id] of pending.entries()) {
    if (index < maxBlocking) {
      verdict.errors.push({ rule: 'unverified-invariant', message: `${id} is not discharged (verified/waived); the behavioral invariant needs an executable test or an explicit waiver` })
    } else {
      verdict.warnings.push({ rule: 'unverified-invariant-budget', message: `${id} is pending beyond the blocking budget of ${maxBlocking}; tracked but not blocking plan-close` })
    }
  }
  if (pending.length > maxBlocking) {
    verdict.warnings.push({
      rule: 'invariant-budget-exceeded',
      message: `${pending.length} pending obligations exceed the blocking budget (${maxBlocking}); ${pending.length - maxBlocking} are tracked without blocking. Discharge the load-bearing ones or split the change.`,
    })
  }
  if (pending.length > 0 && maxBlocking === 0) {
    verdict.warnings.push({ rule: 'unverified-invariant-advisory', message: `${pending.length} pending obligations are advisory only (maxBlocking=0): ${pending.slice(0, 10).join(', ')}` })
  }
  return verdict
}

// ── §N Plan risk classifier ──────────────────────────────────────────────────

/** Fixed risk-category order (hive's five categories, vv-adapted). */
export const PLAN_RISK_CATEGORIES = [
  'auth_secrets_permissions',
  'destructive_data_schema',
  'public_compatibility',
  'concurrency_recovery_ownership',
  'deployment_release_supply_chain',
] as const

/** One of the five §N risk categories. */
export type PlanRiskCategory = (typeof PLAN_RISK_CATEGORIES)[number]

/** One confirmed risk signal. */
export interface PlanRiskReason {
  category: PlanRiskCategory
  /** Short evidence: matched path, matched keyword + line, or a secret literal. */
  evidence: string
}

/** §N risk classification, surfaced by spec_guard_lint as an extra output line. */
export interface PlanRiskResult {
  level: 'standard' | 'mandatory'
  reasons: PlanRiskReason[]
  /** Set when classification had to degrade because the plan XML is unparsable. */
  note?: string
}

interface PathRiskRule {
  category: PlanRiskCategory
  re: RegExp
}

interface KeywordRiskRule {
  category: PlanRiskCategory
  re: RegExp
}

interface LiteralRiskRule {
  label: string
  re: RegExp
}

/** Protected path globs (signal a), matched against declared/plain path tokens. */
const PATH_RISK_RULES: PathRiskRule[] = [
  // Destructive data / schema work.
  { category: 'destructive_data_schema', re: /migration/i },
  { category: 'destructive_data_schema', re: /\.sql$/i },
  { category: 'destructive_data_schema', re: /(?:^|\/)drizzle(?:\/|$)/i },
  // Auth, secrets, permissions.
  { category: 'auth_secrets_permissions', re: /(?:^|\/)auth/i },
  { category: 'auth_secrets_permissions', re: /(?:^|\/)secret/i },
  { category: 'auth_secrets_permissions', re: /permission/i },
  { category: 'auth_secrets_permissions', re: /(?:^|\/)\.env/i },
  // CI, deployment/release, supply chain.
  { category: 'deployment_release_supply_chain', re: /\.github\/workflows\//i },
  { category: 'deployment_release_supply_chain', re: /(?:^|\/)gitlab-ci\.ya?ml$/i },
  { category: 'deployment_release_supply_chain', re: /(?:^|\/)(?:pnpm-lock\.yaml|package-lock\.json|yarn\.lock|gemfile\.lock)$/i },
  { category: 'deployment_release_supply_chain', re: /(?:^|\/)dockerfile/i },
  { category: 'deployment_release_supply_chain', re: /deploy/i },
  { category: 'deployment_release_supply_chain', re: /release/i },
]

/**
 * Category keywords (signal b), scanned over the whole plan text.
 *
 * A keyword hit is suppressed when the same line contains a preceding negation
 * token (`no`, `not`, `without`, `zero`, `never`) — see hasNegationBefore.
 * v1 limitation: there is no sentence parsing and no cross-line negation, so a
 * negation in an earlier clause of the same line can suppress a genuine
 * signal, and a negation on the previous line does not suppress anything.
 */
const KEYWORD_RISK_RULES: KeywordRiskRule[] = [
  {
    category: 'auth_secrets_permissions',
    re: /\b(?:auth|authenticate[sd]?|authentication|authorize[sd]?|authorization|permissions?|roles?|tokens?|passwords?|credentials?|secrets?|oauth|jwt|rbac|access control|login|sign-?in|api keys?|private keys?)\b/gi,
  },
  {
    category: 'destructive_data_schema',
    re: /\b(?:drops?|dropped|dropping|deletes?|deleted|deleting|truncates?|truncated|truncating|migrate[sd]?|migrating|migrations?|schema changes?|schema migrations?|alter table|data loss|destructive|wipes?|wiped|purg(?:e|es|ed|ing))\b/gi,
  },
  {
    category: 'public_compatibility',
    re: /\b(?:breaking changes?|public api|public interface|deprecat(?:e|es|ed|ing|ion|ions)|export changes?|backwards?[- ]compatib\w*|backwards?[- ]incompatible|semver|version bumps?)\b/gi,
  },
  {
    category: 'concurrency_recovery_ownership',
    re: /\b(?:race conditions?|races?|deadlocks?|mutex(?:es)?|(?<![-.\w])lock(?:s|ed|ing)?|queues?|retr(?:y|ies|ied)|ownership|leases?|concurren\w+|idempoten\w+|transactions?|recovery|failover|heartbeats?|workers?)\b/gi,
  },
  {
    category: 'deployment_release_supply_chain',
    re: /\b(?:dependenc(?:y|ies)|deploy(?:s|ed|ing|ment|ments)?|publish(?:es|ed|ing)?|releases?|supply chain|lockfiles?|upgrade packages?|package upgrades?|ci pipelines?)\b/gi,
  },
]

/** Literal secret material anywhere in the plan (signal c). */
const LITERAL_RISK_RULES: LiteralRiskRule[] = [
  { label: 'AKIA access key', re: /AKIA[0-9A-Z]{16}/g },
  { label: 'ghp_ token', re: /ghp_[A-Za-z0-9]{20,}/g },
  { label: 'private key block', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
]

/**
 * Path-like token shapes: slash paths, file names with source/data extensions,
 * Dockerfile, and dotenv files. Used both to collect protected-path signals and
 * to mask path tokens out of the keyword scan (so `src/auth/x.ts` reports one
 * path signal instead of also echoing the keyword `auth`).
 */
const PATH_TOKEN_RES: RegExp[] = [
  /[A-Za-z0-9_.@~-]+(?:\/[A-Za-z0-9_.@~-]+)+/g,
  /[A-Za-z0-9_-]+\.(?:sql|ya?ml|json|tsx?|jsx?|rb|py|go|rs|toml|env)\b/g,
  /\bDockerfile\b/g,
  /\.env(?:\.[A-Za-z0-9_-]+)?/g,
]

interface PathTokenMatch {
  token: string
  start: number
  end: number
}

function pathTokenMatches(text: string): PathTokenMatch[] {
  const found: PathTokenMatch[] = []
  for (const re of PATH_TOKEN_RES) {
    for (const match of text.matchAll(re)) {
      const start = match.index ?? 0
      found.push({ token: match[0], start, end: start + match[0].length })
    }
  }
  return found
}

/** Distinct path-like tokens in the plan text. */
function extractPathTokens(text: string): string[] {
  return [...new Set(pathTokenMatches(text).map((match) => match.token))]
}

/** Replace path-like tokens with spaces, preserving line numbers for the scan. */
function maskPathTokens(text: string): string {
  const ranges = pathTokenMatches(text)
    .map(({ start, end }) => ({ start, end }))
    .sort((left, right) => left.start - right.start)
  if (ranges.length === 0) return text
  let masked = ''
  let cursor = 0
  for (const range of ranges) {
    const start = Math.max(range.start, cursor)
    if (start >= range.end) continue
    masked += text.slice(cursor, start) + ' '.repeat(range.end - start)
    cursor = range.end
  }
  return masked + text.slice(cursor)
}

/** Keep evidence short in the one-line verdict. */
function shortenEvidence(value: string, max = 80): string {
  const trimmed = value.trim()
  if (trimmed.length <= max) return trimmed
  return `…${trimmed.slice(trimmed.length - (max - 1))}`
}

const NEGATION_PREFIX_RE = /(?:^|[^A-Za-z0-9_])(?:no|not|without|zero|never)\s+/i

/**
 * §N v1 negation guard: a signal is suppressed when a negation token appears
 * earlier on the SAME line. Deliberately simple — no sentence splitting, no
 * cross-line negation, and a negation from an earlier clause on the line can
 * suppress a genuine signal (documented limitation, see KEYWORD_RISK_RULES).
 */
function hasNegationBefore(line: string, index: number): boolean {
  return NEGATION_PREFIX_RE.test(line.slice(0, index))
}

/** 1-based line number of a character offset. */
function lineNumberAt(text: string, index: number): number {
  let line = 1
  for (let cursor = 0; cursor < index; cursor += 1) {
    if (text.charCodeAt(cursor) === 10) line += 1
  }
  return line
}

/**
 * §N: classify a plan's review risk from its raw text.
 *
 * Pure and deterministic: the host passes the plan.xml text it already read,
 * and declared `<file>`/`<path>` values plus path-like tokens are matched
 * against the protected globs. A single confirmed signal in any category makes
 * the plan `mandatory` (adversarial lens required, safetyist triage default);
 * zero signals make it `standard`. Unparsable plan text degrades to `standard`
 * with a note because the declared-path extraction cannot be trusted.
 */
export function classifyPlanRisk(text: string): PlanRiskResult {
  let root: XmlNode
  try {
    root = parseXmlLite(text)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { level: 'standard', reasons: [], note: `unparsable plan XML (${message}); risk classification skipped` }
  }

  const reasons: PlanRiskReason[] = []
  const seen = new Set<string>()
  const addReason = (category: PlanRiskCategory, evidence: string): void => {
    const key = `${category}\u0000${evidence}`
    if (seen.has(key)) return
    seen.add(key)
    reasons.push({ category, evidence })
  }

  // Signal (a): declared <file>/<path> values and plain path-like tokens.
  const tokens = new Set<string>()
  for (const node of collect(root, /^(?:file|path)$/)) {
    const value = (node.text ?? '').trim()
    if (value !== '') tokens.add(value)
  }
  for (const token of extractPathTokens(text)) tokens.add(token)
  for (const token of tokens) {
    for (const rule of PATH_RISK_RULES) {
      if (rule.re.test(token)) addReason(rule.category, shortenEvidence(token))
    }
  }

  // Signal (b): category keywords, with the same-line negation guard. Path
  // tokens are masked so a path signal does not also echo inside as a keyword.
  const maskedLines = maskPathTokens(text).split('\n')
  for (const rule of KEYWORD_RISK_RULES) {
    for (let index = 0; index < maskedLines.length; index += 1) {
      const line = maskedLines[index]
      for (const match of line.matchAll(rule.re)) {
        if (hasNegationBefore(line, match.index ?? 0)) continue
        addReason(rule.category, `keyword "${match[0]}" line ${index + 1}`)
      }
    }
  }

  // Signal (c): literal secret material anywhere in the plan.
  for (const rule of LITERAL_RISK_RULES) {
    for (const match of text.matchAll(rule.re)) {
      addReason('auth_secrets_permissions', `literal ${rule.label} line ${lineNumberAt(text, match.index ?? 0)}`)
    }
  }

  reasons.sort((left, right) => PLAN_RISK_CATEGORIES.indexOf(left.category) - PLAN_RISK_CATEGORIES.indexOf(right.category))
  return { level: reasons.length === 0 ? 'standard' : 'mandatory', reasons }
}

// ── Regression-prevention gates (overlay <vv-quality-gates>) ─────────────────
//
// A delivered package broke two critical paths (the acting actor did not survive a reload; a
// cold private deep link fell to /dashboard) while every unit test was green and an e2e
// scenario that asserted the reload behavior already existed. The gates below close each hole
// that let it through: grandfathering by format, scenarios with no machine link to the code
// they guard, happy-path-only scenarios, persisted-format changes without a compatibility
// requirement, prose e2e reports instead of receipts, coverage gaps buried in evidence tables,
// and lessons with no executable check.

/** Lifecycle perturbations a client-state / routing / session change must answer for. */
export const DEFAULT_LIFECYCLE_VARIANTS: readonly string[] = ['reload', 'deep-link', 'new-tab', 'relogin', 'history', 'token-expiry']
export const DEFAULT_SCENARIO_DIRS: readonly string[] = ['.agents/e2e/scenarios']
export const DEFAULT_PERSISTED_STATE_APIS: readonly string[] = ['localStorage', 'sessionStorage', 'indexedDB', 'document.cookie', 'useLocalStorage', 'useSessionStorage', 'useStorage']

/** The repo's regression-prevention policy, parsed from the overlay <vv-quality-gates>. */
export interface QualityGates {
  /** Packages dated on/after this YYYY-MM-DD get the v2 and regression gates as errors. */
  v2Since?: string
  scenarioDirs: string[]
  /** Globs of client-state, routing, guard and session code: a spec touching them needs <lifecycle>. */
  lifecycleSurfaces: string[]
  lifecycleVariants: string[]
  persistedStateApis: string[]
}

/** One e2e scenario file and its <scenario-guards> header (guarded: false when it has none). */
export interface ScenarioIndexEntry {
  /** Repo-relative path. */
  path: string
  guarded: boolean
  /** Globs of the code the scenario guards: a plan touching them must run it. */
  guards: string[]
  /** Critical path: run on the baseline and at HEAD; a baseline-green / HEAD-red run blocks close. */
  critical: boolean
  /** Package ids or paths whose escaped regression this scenario was written for. */
  regressionOf: string[]
  /** Lifecycle variants the scenario exercises (reload, deep-link, …). */
  lifecycle: string[]
  /** Phrases in the steps that leave the acting account to the runner ("any actor", "the kind that can see it"). */
  vagueActor?: string[]
}

/** One reviews/coverage-gaps.xml GAP-NNN: a declared hole in the evidence, accepted by the operator. */
export interface CoverageGap {
  id: string
  evidence: string
  quote: string
  scenario: string
  reason: string
  acceptedBy: string
}

const splitList = (value: string): string[] => value.split(/[\s,]+/).map((entry) => entry.trim()).filter((entry) => entry !== '')

/** Parse the overlay <vv-quality-gates> section; undefined when the overlay has none. */
export function parseQualityGates(overlayText: string): QualityGates | undefined {
  const xml = sectionText(overlayText, 'vv-quality-gates')
  if (xml === undefined) return undefined
  let root: XmlNode
  try {
    root = parseXmlLite(xml)
  } catch {
    return undefined
  }
  const v2Since = childText(root, 'v2-since')
  const list = (name: string, fallback: readonly string[], split = splitList): string[] => {
    const values = split(childText(root, name))
    return values.length > 0 ? values : [...fallback]
  }
  return {
    ...(/^\d{4}-\d{2}-\d{2}$/.test(v2Since) ? { v2Since } : {}),
    // Paths and globs split on whitespace only: a comma is glob alternation ({a,b}).
    scenarioDirs: list('scenario-dirs', DEFAULT_SCENARIO_DIRS, splitGlobs),
    lifecycleSurfaces: splitGlobs(childText(root, 'lifecycle-surfaces')),
    lifecycleVariants: list('lifecycle-variants', DEFAULT_LIFECYCLE_VARIANTS),
    persistedStateApis: list('persisted-state-apis', DEFAULT_PERSISTED_STATE_APIS),
  }
}

/**
 * Phrases that let the runner choose who acts: a permissive actor makes a denial or a route
 * decision pass vacuously. Matched in the scenario body before its Notes / Out of scope sections.
 */
const VAGUE_ACTOR_RE = /\b(?:(?:with|by|as|for|using|use|pick|choose|take|sign(?:ed)? in as|signed-in) (?:any|some|a suitable|an appropriate|whichever|whatever) (?:acting )?(?:actor|account|user|role|kind|persona|principal)s?|(?:the|an?) (?:acting )?(?:kind|actor|account|user|role) (?:that|which|who) (?:can|could|may) (?:see|access|open|reach|view|use) (?:it|this|that|them|the (?:page|route|url))|an? (?:actor|account|user|role) (?:that|who|with) (?:has|have|can get) (?:access|permission|rights)|(?:a|any) (?:privileged|permitted|eligible|authori[sz]ed) (?:actor|account|user|role)|whichever (?:actor|account|user|role|kind))\b/gi

function vagueActorPhrases(text: string): string[] {
  const body = text.split(/\n#{1,3} *(?:Out[- ]of[- ]scope|Notes)\b/i)[0]
  return [...new Set([...body.matchAll(VAGUE_ACTOR_RE)].map((match) => match[0]))]
}

/** Parse a scenario markdown file's <scenario-guards> block into an index entry. */
export function parseScenarioGuards(path: string, text: string): ScenarioIndexEntry {
  const entry: ScenarioIndexEntry = { path: normalizeRepoPath(path), guarded: false, guards: [], critical: false, regressionOf: [], lifecycle: [], vagueActor: vagueActorPhrases(text) }
  const xml = sectionText(text, 'scenario-guards')
  if (xml === undefined) return entry
  let root: XmlNode
  try {
    root = parseXmlLite(xml)
  } catch {
    return entry
  }
  entry.guards = splitGlobs(childText(root, 'paths'))
  entry.guarded = entry.guards.length > 0
  entry.critical = /^(?:yes|true)$/i.test(childText(root, 'critical'))
  entry.regressionOf = splitList(childText(root, 'regression-of'))
  entry.lifecycle = splitList(childText(root, 'lifecycle')).map((value) => value.toLowerCase())
  return entry
}

/** Parse reviews/coverage-gaps.xml; problems are returned, never thrown. */
export function parseCoverageGaps(text: string): { gaps: CoverageGap[]; problems: string[] } {
  let root: XmlNode
  try {
    root = parseXmlLite(text)
  } catch (error) {
    return { gaps: [], problems: [`reviews/coverage-gaps.xml is malformed (${error instanceof Error ? error.message : String(error)})`] }
  }
  const gaps: CoverageGap[] = []
  const problems: string[] = []
  for (const child of root.children) {
    if (!/^GAP-\d{3}$/.test(child.name)) {
      problems.push(`<coverage-gaps> child <${child.name}> is not a GAP-NNN`)
      continue
    }
    const gap: CoverageGap = {
      id: child.name,
      evidence: normalizeRepoPath(childText(child, 'evidence')),
      quote: childText(child, 'quote'),
      scenario: normalizeRepoPath(childText(child, 'scenario')),
      reason: childText(child, 'reason'),
      acceptedBy: childText(child, 'accepted-by'),
    }
    const missing = (['reason', 'accepted-by'] as const).filter((name) => childText(child, name) === '')
    if (gap.evidence === '' && gap.scenario === '') missing.push('evidence or scenario' as never)
    if (gap.evidence !== '' && gap.quote === '') missing.push('quote' as never)
    if (missing.length > 0) problems.push(`<${child.name}> has no ${missing.map((name) => `<${name}>`).join(', ')}`)
    gaps.push(gap)
  }
  return { gaps, problems }
}

function isNewPackage(options: QualityGateOptions): boolean {
  if (options.firstApproval === true) return true
  const since = options.qualityGates?.v2Since
  return since !== undefined && options.packageDate !== undefined && options.packageDate >= since
}

/** The v2 enforcement predicate shared by the schema and the regression gates of a unique-tag spec. */
function specEnforced(root: XmlNode, status: string, isNew: boolean): boolean {
  return isV2Tier(childrenNamed(root, 'tier')[0]) || childrenNamed(root, 'requirements')[0] !== undefined || status === 'draft' || isNew
}

function push(verdict: LintVerdict, asError: boolean, rule: string, message: string): void {
  if (asError) verdict.errors.push({ rule, message })
  else verdict.warnings.push({ rule, message: `${message} (grandfathered package: warning only)` })
}

const SURFACE_RE = /\b(?:client-state|persisted-state|routing|navigation|session|auth|guard)\b/i

/** Why a spec owes a lifecycle matrix: a path on a lifecycle surface, or a REQ <surface> tag. */
function lifecycleTriggers(root: XmlNode, gates: QualityGates | undefined): string[] {
  const out: string[] = []
  const patterns = (gates?.lifecycleSurfaces ?? []).map(globToRegExp)
  if (patterns.length > 0) {
    const hit = specPathEntries(root).map((entry) => normalizeRepoPath(entry.path)).find((path) => patterns.some((pattern) => pattern.test(path)))
    if (hit !== undefined) out.push(`path ${hit} is a lifecycle surface`)
  }
  for (const req of childrenOf(childAt(root, 'requirements')).filter((child) => REQUIREMENT_RE.test(child.name))) {
    const surface = childText(req, 'surface')
    if (SURFACE_RE.test(surface)) out.push(`${req.name} <surface> ${surface}`)
  }
  return out
}

function scenarioListOf(node: XmlNode | undefined): string[] {
  return node === undefined ? [] : splitGlobs(childText(node, 'covered-by')).map(normalizeRepoPath)
}

/**
 * A spec may name a scenario vv-plan has not written yet (scenario-first happens while planning,
 * after spec approval), so a missing file is a warning here; spec_guard_approve refuses the PLAN
 * while any scenario it names is missing, and scenario-unplanned makes the plan name it.
 */
function checkScenarioRefs(verdict: LintVerdict, where: string, paths: string[], index: ScenarioIndexEntry[] | undefined, rule: string): void {
  if (index === undefined) return
  const known = new Set(index.map((entry) => entry.path))
  for (const path of paths) {
    if (!known.has(path)) verdict.warnings.push({ rule, message: `${where} names scenario ${path}, which does not exist yet — vv-plan writes it before plan approval (scenario-first); check the path if it should exist already` })
  }
}

/**
 * lifecycle-matrix: a spec on a lifecycle surface (client state, routing, guards, session)
 * answers every lifecycle variant — reload, cold deep link, new tab, sign-out/in, history,
 * token expiry — with the scenario that exercises it (<covered-by>) or an explicit
 * <excluded> reason the operator approves with the spec. Happy-path AC never surface these.
 */
function lintLifecycleMatrix(root: XmlNode, verdict: LintVerdict, enforce: boolean, options: SpecLintOptions): void {
  const triggers = lifecycleTriggers(root, options.qualityGates)
  const section = childAt(root, 'lifecycle')
  if (triggers.length === 0 && section === undefined) return
  const variants = options.qualityGates?.lifecycleVariants ?? [...DEFAULT_LIFECYCLE_VARIANTS]
  if (section === undefined) {
    push(verdict, enforce, 'lifecycle-matrix', `spec has no <lifecycle> but ${triggers.slice(0, 2).join('; ')} — answer ${variants.map((variant) => `<LC-${variant}>`).join(', ')} with <covered-by> scenario paths or an <excluded> reason`)
    return
  }
  for (const child of section.children) {
    if (!/^LC-[a-z][a-z0-9-]*$/.test(child.name)) verdict.errors.push({ rule: 'lifecycle-matrix', message: `<lifecycle> child <${child.name}> is not LC-<variant>` })
  }
  const index = options.scenarioIndex
  for (const variant of variants) {
    const entry = childAt(section, `LC-${variant}`)
    const covered = scenarioListOf(entry)
    const excluded = entry === undefined ? '' : childText(entry, 'excluded')
    if (entry === undefined || (covered.length === 0 && excluded === '')) {
      push(verdict, enforce, 'lifecycle-matrix', `<lifecycle> does not answer <LC-${variant}>: name the scenario that exercises it in <covered-by> or give an <excluded> reason`)
      continue
    }
    if (covered.length === 0 && childText(entry, 'proof') === '' && (childText(entry, 'accepted-by') === '' || childText(entry, 'revisit') === '')) {
      push(verdict, enforce, 'lifecycle-exclusion-unproven', `<LC-${variant}> is excluded by argument only ("${excluded.slice(0, 80)}") — add <proof> (the test or probe that shows the variant cannot change the outcome; the plan must run it) or record the accepted risk with <accepted-by> and a <revisit> trigger`)
    }
    checkScenarioRefs(verdict, `<LC-${variant}>`, covered, index, 'lifecycle-matrix')
    for (const path of covered) {
      const scenario = index?.find((candidate) => candidate.path === path)
      if (scenario !== undefined && scenario.guarded && !scenario.lifecycle.includes(variant)) {
        verdict.warnings.push({ rule: 'lifecycle-matrix', message: `<LC-${variant}> names ${path}, whose <scenario-guards><lifecycle> does not list ${variant} — make sure its steps really perform it` })
      }
    }
  }
}

/**
 * persisted-state: a spec whose files read or write persisted client state (localStorage,
 * sessionStorage, cookies, IndexedDB) declares each key it touches. A key whose stored format
 * changes is a migration: it needs <compat> (how values written by the previous build are read
 * or migrated) and a <covered-by> scenario that starts from storage in the previous format.
 */
function lintPersistedState(root: XmlNode, verdict: LintVerdict, enforce: boolean, options: SpecLintOptions): void {
  const files = options.persistedStateFiles ?? []
  const section = childAt(root, 'persisted-state')
  if (files.length === 0 && section === undefined) return
  if (section === undefined) {
    push(verdict, enforce, 'persisted-state', `spec paths touch persisted client state (${files.slice(0, 3).join(', ')}${files.length > 3 ? ', …' : ''}) but the spec has no <persisted-state> — declare each key (PS-NNN with <key>, <store>, <format-change>) or <unchanged> with the reason`)
    return
  }
  const entries = section.children.filter((child) => /^PS-\d{3}$/.test(child.name))
  for (const child of section.children) {
    if (!/^PS-\d{3}$/.test(child.name) && child.name !== 'unchanged') verdict.errors.push({ rule: 'persisted-state', message: `<persisted-state> child <${child.name}> is not a PS-NNN or <unchanged>` })
  }
  if (entries.length === 0 && childText(section, 'unchanged') === '') {
    push(verdict, enforce, 'persisted-state', '<persisted-state> is empty: list PS-NNN keys or give <unchanged> with the reason no stored format changes')
  }
  for (const entry of entries) {
    const missing = ['key', 'store', 'format-change'].filter((name) => childText(entry, name) === '')
    if (missing.length > 0) {
      push(verdict, enforce, 'persisted-state', `<${entry.name}> has no ${missing.map((name) => `<${name}>`).join(', ')}`)
      continue
    }
    if (!/^(?:yes|no)$/i.test(childText(entry, 'format-change'))) {
      verdict.errors.push({ rule: 'persisted-state', message: `<${entry.name}><format-change> must be yes or no` })
      continue
    }
    if (/^yes$/i.test(childText(entry, 'format-change'))) {
      const covered = scenarioListOf(entry)
      if (childText(entry, 'compat') === '') push(verdict, enforce, 'persisted-state', `<${entry.name}> changes the stored format of ${childText(entry, 'key')} but has no <compat>: values written by the previous build must be read or migrated, not silently replaced`)
      if (covered.length === 0) push(verdict, enforce, 'persisted-state', `<${entry.name}> changes the stored format of ${childText(entry, 'key')} but no <covered-by> scenario starts from storage in the previous format`)
      checkScenarioRefs(verdict, `<${entry.name}>`, covered, options.scenarioIndex, 'persisted-state')
    }
  }
}

/** regression-lesson-missing: a fix for an escaped regression records the lesson with it. */
function lintRegressionOf(root: XmlNode, verdict: LintVerdict, enforce: boolean): void {
  const regression = childText(root, 'regression-of')
  if (regression === '') return
  if (lessonRefsOf(root).length === 0) {
    push(verdict, enforce, 'regression-lesson-missing', `spec fixes a regression of ${regression} but references no lesson — vv-reflect records it in .vvoc/lessons (with <guard-scenario>) and <lessons> refs it`)
  }
}

function matchesAny(globs: string[], paths: string[]): string | undefined {
  const patterns = globs.map(globToRegExp)
  return paths.find((path) => patterns.some((pattern) => pattern.test(path)))
}

/** The scenario paths the spec obliges the plan to run (lifecycle, persisted state). */
function specScenarioObligations(spec: XmlNode): Array<{ path: string; why: string }> {
  const out: Array<{ path: string; why: string }> = []
  for (const entry of childrenOf(childAt(spec, 'lifecycle'))) {
    for (const path of scenarioListOf(entry)) out.push({ path, why: `spec <${entry.name}>` })
  }
  for (const entry of childrenOf(childAt(spec, 'persisted-state')).filter((child) => /^PS-\d{3}$/.test(child.name))) {
    for (const path of scenarioListOf(entry)) out.push({ path, why: `spec <${entry.name}>` })
  }
  return out
}

/** Test or scenario paths in a lifecycle <proof>: the plan must run them. */
const PROOF_PATH_RE = /[\w@.-]+(?:\/[\w@.-]+)*\.(?:test|spec|e2e)\.[cm]?[jt]sx?|[\w@.-]+(?:\/[\w@.-]+)+\.md/g

function packageIdOf(value: string): string {
  return value.replace(/\/+$/, '').split('/').pop() ?? value
}

/** All text of an element and its descendants, space-joined. */
function allText(node: XmlNode): string {
  return [node.text ?? '', ...node.children.map(allText)].filter((part) => part !== '').join(' ')
}

const GAP_PHRASE_RE = /\b(?:no hard[- ]reload|without (?:a )?(?:hard[- ])?reload|no reload|not (?:re-?)?run|never (?:re-?)?run|not tested|untested|not covered|not exercised|not verified|(?<![0-9] )skipped)\b/i

/**
 * The plan side of the regression gates:
 * - scenario-carry: every guarded scenario whose <scenario-guards><paths> match the plan's task
 *   files or the spec paths is in the plan (pinned at approval, receipted at close).
 * - scenario-unplanned / lesson-guard-unplanned / regression-scenario-missing: the scenarios the
 *   spec lifecycle and persisted-state entries, the referenced lessons, and the spec
 *   <regression-of> name are in the plan.
 * - At close: scenario-unrun / scenario-red (each plan scenario has a passing e2e/probe receipt
 *   at HEAD, or a GAP the operator accepted), scenario-regression (baseline green, HEAD red —
 *   never waivable), critical-baseline-missing, evidence-gap-unrecorded, e2e-report-unreceipted
 *   and coverage-gap-record.
 */
function lintPlanRegressionGates(root: XmlNode, verdict: LintVerdict, status: string, closing: boolean, options: PlanLintOptions): void {
  const strict = status === 'draft' || isNewPackage(options)
  const spec = parseSpecText(options.specText)
  const planned = new Set(scenarioPathsOf(root))
  const index = options.scenarioIndex
  const regressionOf = spec === undefined ? '' : childText(spec, 'regression-of')
  // The plan's regression scenarios: planned scenarios whose header names the package this spec fixes.
  const regressionScenarios = regressionOf === '' || index === undefined ? [] : index.filter((entry) => planned.has(entry.path)
    && entry.regressionOf.some((value) => value.includes(packageIdOf(regressionOf)) || packageIdOf(regressionOf).includes(packageIdOf(value)))).map((entry) => entry.path)
  // Scenarios that prove this package's own claims (spec obligations, regression scenarios): the critical ones get a blind replay.
  const ownClaims = new Set([...(spec === undefined ? [] : specScenarioObligations(spec).map((entry) => entry.path)), ...regressionScenarios])
  const taskFiles = [...taskFilesOf(root).values()].flat()
  const specPaths = spec === undefined ? [] : specPathEntries(spec).map((entry) => normalizeRepoPath(entry.path))

  if (index !== undefined) {
    const missing: string[] = []
    for (const scenario of index.filter((entry) => entry.guarded && !planned.has(entry.path))) {
      const hit = matchesAny(scenario.guards, [...taskFiles, ...specPaths])
      if (hit !== undefined) missing.push(`${scenario.path}${scenario.critical ? ' (critical)' : ''} via ${hit}`)
    }
    if (missing.length > 0) {
      push(verdict, strict, 'scenario-carry', `the plan touches code that existing scenarios guard but does not run them: ${missing.join('; ')} — add them to the closeout regression task's <verification><scenario>`)
    }
  }

  if (spec !== undefined) {
    for (const obligation of specScenarioObligations(spec)) {
      if (!planned.has(obligation.path)) push(verdict, strict, 'scenario-unplanned', `${obligation.why} is covered by ${obligation.path}, which no plan task names in <verification><scenario>`)
    }
    const regression = childText(spec, 'regression-of')
    if (regression !== '' && index !== undefined && regressionScenarios.length === 0) {
      push(verdict, strict, 'regression-scenario-missing', `spec fixes a regression of ${regression} but no plan scenario declares <scenario-guards><regression-of>${packageIdOf(regression)}</regression-of> — the escaped scenario must become an executable gate`)
    }
    const planText = allText(root)
    for (const entry of childrenOf(childAt(spec, 'lifecycle'))) {
      const proof = childText(entry, 'proof')
      for (const token of proof.match(PROOF_PATH_RE) ?? []) {
        if (!planText.includes(normalizeRepoPath(token))) push(verdict, strict, 'lifecycle-proof-unplanned', `spec <${entry.name}><proof> names ${token}, which no plan task runs — an exclusion proof that never runs proves nothing`)
      }
    }
  }

  for (const scenario of (index ?? []).filter((entry) => planned.has(entry.path) && (entry.vagueActor ?? []).length > 0)) {
    const message = `scenario ${scenario.path} leaves the acting account to the runner (${(scenario.vagueActor ?? []).slice(0, 3).map((phrase) => `"${phrase}"`).join(', ')}) — name the exact actor and account per step or URL; a more permissive actor makes a route or denial check pass vacuously`
    if (scenario.critical) push(verdict, strict, 'scenario-vague-actor', message)
    else verdict.warnings.push({ rule: 'scenario-vague-actor', message })
  }

  if (options.lessonIndex !== undefined) {
    const refs = new Set([...lessonRefsOf(root), ...(spec === undefined ? [] : lessonRefsOf(spec))])
    for (const lesson of options.lessonIndex.filter((entry) => refs.has(entry.slug))) {
      for (const path of (lesson.guardScenarios ?? []).map(normalizeRepoPath)) {
        if (!planned.has(path)) push(verdict, strict, 'lesson-guard-unplanned', `lesson ${lesson.slug} is guarded by ${path}, which the plan does not run`)
      }
    }
  }

  if (!closing) return
  const receipts = options.receipts ?? []
  const actor = receipts.filter((receipt) => ['e2e', 'probe'].includes((receipt.kind ?? '').toLowerCase()))
  const parsedGaps = options.coverageGapsText === undefined ? { gaps: [], problems: [] } : parseCoverageGaps(options.coverageGapsText)
  for (const problem of parsedGaps.problems) verdict.errors.push({ rule: 'coverage-gap-record', message: problem })
  const gaps = parsedGaps.gaps

  const owners = new Map<string, string[]>()
  for (const task of collect(root, /^T-\d{3}$/)) {
    for (const verification of collect(task, /^verification$/)) {
      for (const scenario of childrenNamed(verification, 'scenario')) {
        const path = normalizeRepoPath(scenario.text ?? '')
        if (path !== '') owners.set(path, [...(owners.get(path) ?? []), task.name])
      }
    }
  }
  const baseline = options.baselineOid?.trim().toLowerCase() ?? ''
  for (const path of planned) {
    const runs = actor.filter((receipt) => (receipt.scenario !== undefined && normalizeRepoPath(receipt.scenario) === path)
      || (receipt.scenario === undefined && receipt.task_id !== undefined && (owners.get(path) ?? []).includes(receipt.task_id)))
    // A baseline run is marked by the executor (baseline: true, run before its first code commit) or
    // ran exactly at the plan approval commit; sibling sessions move the branch, so the flag is the norm.
    const isBaseline = (receipt: ReceiptLike): boolean => receipt.baseline === true || (baseline !== '' && (receipt.head_oid ?? '').trim().toLowerCase() === baseline)
    const atHead = runs.filter((receipt) => !isBaseline(receipt))
    const atBaseline = runs.filter(isBaseline)
    const lastHead = atHead[atHead.length - 1]
    const lastBaseline = atBaseline[atBaseline.length - 1]
    const critical = index?.find((entry) => entry.path === path)?.critical === true
    if (regressionScenarios.includes(path)) {
      if (lastBaseline === undefined) push(verdict, strict, 'regression-baseline-missing', `regression scenario ${path} has no baseline run — run it on the unfixed code (receipt with baseline: true) and show it fails: a scenario never seen red has not been shown to catch the regression`)
      else if (lastBaseline.exit_code === 0) push(verdict, strict, 'regression-not-reproduced', `regression scenario ${path} passed on the baseline, where the defect still is — it does not catch the regression; strengthen the scenario until it fails on the unfixed code, then fix the code`)
    }
    const lastExecutor = [...atHead].reverse().find((receipt) => receipt.replay !== true)
    const lastReplay = [...atHead].reverse().find((receipt) => receipt.replay === true)
    if (critical && ownClaims.has(path)) {
      if (lastReplay === undefined) {
        push(verdict, strict, 'scenario-replay-missing', `critical scenario ${path} proves this package's own claim but has no blind replay — a reviewer runs it from the scenario, the app URL and the account alone (not the executor's report) and appends a receipt with "replay": true and "observed"`)
      } else {
        const disagreement: string[] = []
        if (lastExecutor !== undefined && (lastExecutor.exit_code === 0) !== (lastReplay.exit_code === 0)) disagreement.push(`verdicts differ (executor exit ${lastExecutor.exit_code}, replay exit ${lastReplay.exit_code})`)
        const mine = lastExecutor?.observed
        const theirs = lastReplay.observed
        if (mine === undefined || theirs === undefined) disagreement.push(`${mine === undefined ? 'the executor' : 'the replay'} receipt has no "observed" values to compare`)
        else {
          for (const key of Object.keys(mine).filter((name) => name in theirs && mine[name] !== theirs[name])) disagreement.push(`${key}: executor "${mine[key]}" vs replay "${theirs[key]}"`)
        }
        if (disagreement.length > 0) push(verdict, strict, 'scenario-replay-mismatch', `scenario ${path}: the blind replay does not confirm the executor's run — ${disagreement.slice(0, 4).join('; ')}; one of the runs did not do what the scenario says`)
      }
    }
    for (const receipt of [lastExecutor, lastReplay]) {
      if (receipt === undefined || (receipt.kind ?? '').toLowerCase() !== 'e2e') continue
      const who = receipt.replay === true ? 'replay' : 'run'
      if (typeof receipt.console_errors !== 'number' || typeof receipt.unexpected_http !== 'number') {
        push(verdict, strict, 'e2e-receipt-incomplete', `the last e2e ${who} of ${path} records no console_errors / unexpected_http counts — every browser run captures the console and the network and reports both, 0 included`)
      } else if (receipt.exit_code === 0 && (receipt.console_errors > 0 || receipt.unexpected_http > 0) && (receipt.noise_accepted ?? '').trim() === '') {
        push(verdict, strict, 'e2e-run-noise', `the last e2e ${who} of ${path} passed with ${receipt.console_errors} console errors and ${receipt.unexpected_http} unexpected HTTP failures — explain each in noise_accepted (pre-existing, asserted elsewhere) or treat the run as failed`)
      }
    }
    if (critical && atBaseline.length === 0) {
      verdict.warnings.push({ rule: 'critical-baseline-missing', message: `critical scenario ${path} has no baseline run (receipt with baseline: true, before the package's first code commit) — a HEAD failure cannot be told apart from a pre-existing one` })
    }
    if (lastHead !== undefined && lastHead.exit_code === 0) continue
    if (lastHead !== undefined && lastBaseline !== undefined && lastBaseline.exit_code === 0) {
      verdict.errors.push({ rule: 'scenario-regression', message: `scenario ${path} passed on the baseline (pre-change code) and fails at HEAD — this package broke it; a coverage gap cannot waive a regression` })
      continue
    }
    if (gaps.some((gap) => gap.scenario === path)) continue
    if (lastHead === undefined) push(verdict, strict || critical, 'scenario-unrun', `scenario ${path} has no e2e/probe receipt at HEAD — run it (receipt kind e2e with scenario) or record a GAP in reviews/coverage-gaps.xml the operator accepts`)
    else push(verdict, strict || critical, 'scenario-red', `scenario ${path} fails at HEAD (last receipt exit ${lastHead.exit_code}) — fix the code, or if it also fails at the baseline record a GAP the operator accepts`)
  }

  const unrecorded: string[] = []
  for (const review of options.reviewTexts ?? []) {
    const reviewPath = normalizeRepoPath(review.path)
    review.text.split('\n').forEach((line, offset) => {
      const match = GAP_PHRASE_RE.exec(line)
      if (match === null) return
      const covered = gaps.some((gap) => gap.evidence === reviewPath && gap.quote !== '' && line.toLowerCase().includes(gap.quote.toLowerCase()))
      if (!covered) unrecorded.push(`${reviewPath}:${offset + 1} "${match[0]}"`)
    })
  }
  if (unrecorded.length > 0) {
    push(verdict, strict, 'evidence-gap-unrecorded', `evidence declares coverage gaps no GAP records: ${unrecorded.slice(0, 5).join(', ')}${unrecorded.length > 5 ? ` (+${unrecorded.length - 5} more)` : ''} — record each in reviews/coverage-gaps.xml (<evidence>, <quote>, <reason>, <accepted-by>) and get the operator's acceptance, or run what was skipped`)
  }
  const e2eReports = (options.reviewTexts ?? []).filter((review) => /(?:^|\/)[^/]*(?:e2e|actor-run|browser)[^/]*\.md$/i.test(review.path))
  if (e2eReports.length > 0 && actor.length === 0) {
    push(verdict, strict, 'e2e-report-unreceipted', `${e2eReports.map((review) => review.path).join(', ')} reports actor runs but receipts.jsonl has no kind e2e/probe receipt — a prose report is not evidence; append one receipt per scenario run (kind, scenario, head_oid, exit_code)`)
  }
}
