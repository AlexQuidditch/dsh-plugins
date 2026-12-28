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
    rule: string;
    /** Human-readable message, Russian. */
    message: string;
}
/** A complete lint verdict. */
export interface LintVerdict {
    errors: LintFinding[];
    warnings: LintFinding[];
}
/** Minimal parsed XML element tree. */
export interface XmlNode {
    name: string;
    attrs: Record<string, string>;
    children: XmlNode[];
    /** Trimmed text directly inside this element (concatenated segments). */
    text?: string;
}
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
export declare function parseXmlLite(text: string): XmlNode;
/** Recorded approval digest for one artifact (last approvals.json entry wins). */
export interface ApprovalRecord {
    /** Lowercase or uppercase SHA-256 hex recorded at approval time (§K). */
    sha256: string;
}
/**
 * Approval-digest options shared by the spec and plan entry points (§K).
 *
 * The host supplies everything: which digest was recorded and what the
 * artifact's current digest is. This engine never touches the filesystem.
 */
export interface LintApprovalOptions {
    /** Sidecar record for this artifact, when approvals.json has one. */
    approval?: ApprovalRecord;
    /** SHA-256 of the artifact's current bytes, computed by the host. */
    currentSha256?: string;
    /** True when a package approvals.json sidecar exists at all. */
    approvalSidecarPresent?: boolean;
}
/**
 * Host-supplied census data for the P1 cross-scope rules (host/engine split): the
 * HOST recomputes the census and passes values in; the pure lint engine only
 * compares. Mirrors the §K host-supplies-digest pattern. When absent, the
 * census-dependent rules degrade to a `census-unavailable` warning (never silent pass).
 */
export interface CensusLintData {
    /** Per-scope hard-edge consumers from the host census (production scopes). */
    perScope?: Array<{
        scope: string;
        hardCount: number;
        edges: Array<{
            kind: string;
            source: string;
            target: string;
        }>;
    }>;
    /** Host re-computed canonical census digest at the pinned ref. */
    outputDigest?: string;
    /** False when the pinned ref is unreachable (shallow clone / GC). */
    refReachable?: boolean;
    /** Declared delete/rename paths that failed resolution at baselineRef. */
    pathUnresolvable?: string[];
    /** The spec-pinned census set for census-incomplete (plan ⊆ spec set). */
    specCensusSet?: {
        symbols: string[];
        paths: string[];
    };
    /** Distinct-production-scope fan-out threshold (overlay-configurable; default 3). */
    fanoutThreshold?: number;
    /** cross-scope-fanout mode: warn (pre-calibration) | error (post-calibration). */
    fanoutMode?: 'warn' | 'error';
    /** cascade-concentration threshold (shared-surface deletes/renames in one task). */
    cascadeThreshold?: number;
    /**
     * Gitlink (submodule) paths at the census ref. A spec <paths> delete entry under one of
     * them cannot be a census input (the census worktree has no submodule files), so
     * census-input-mismatch exempts it.
     */
    submodulePaths?: string[];
}
/**
 * Host-supplied inputs of the regression-prevention gates (overlay <vv-quality-gates>, the
 * e2e scenario index, the package date). All optional: without them the gates stay silent.
 */
export interface QualityGateOptions {
    /** YYYY-MM-DD from the package directory name (.vvoc/specs/YYYY-MM-DD-<slug>). */
    packageDate?: string;
    /** Parsed overlay <vv-quality-gates>. */
    qualityGates?: QualityGates;
    /** Every e2e scenario file under the gate's scenario dirs, with its <scenario-guards> header. */
    scenarioIndex?: ScenarioIndexEntry[];
    /**
     * spec_guard_approve: no approval was ever recorded for this artifact. A first approval is the
     * draft→approved transition, so it is linted as strictly as a draft or a package dated on/after
     * <v2-since>: grandfathering covers re-approvals of already approved packages only.
     */
    firstApproval?: boolean;
}
/** Options for lintSpec. */
export interface SpecLintOptions extends LintApprovalOptions, QualityGateOptions {
    /** Override the lifecycle status (defaults to the root `status` attribute). */
    status?: string;
    /** P1: host-supplied census data for the cross-scope rules. */
    census?: CensusLintData;
    /** Host-parsed repo overlay policy (tier-signals, verify-profiles); tier-floor is silent without it. */
    tierPolicy?: RepoTierPolicy;
    /** Approved spec.xml digests a later approval replaced (approvals.json `superseded`). */
    supersededSpecDigests?: string[];
    /** Host-read program package node for a spec with <program> + <package-id>. */
    programLink?: ProgramLinkData;
    /** Host-read .vvoc/lessons/index.xml entries (with file existence); lesson rules are silent without it. */
    lessonIndex?: LessonIndexEntry[];
    /** Spec <paths> files (host-scanned) that call a persisted-state API (localStorage, cookies…). */
    persistedStateFiles?: string[];
}
/** One .vvoc/lessons/index.xml entry as the lesson rules need it. */
export interface LessonIndexEntry {
    slug: string;
    path: string;
    /** Repo-relative globs from <applies-to-paths> (empty for a lesson that is not path-bound). */
    appliesToPaths: string[];
    /** Host: the entry's lesson file exists. */
    exists?: boolean;
    /** Host: the lesson file's <guard-scenario> paths (the executable check of the lesson). */
    guardScenarios?: string[];
}
/** What the host found for a spec's <program> / <package-id> link. */
export interface ProgramLinkData {
    /** program.xml was read and parsed. */
    found: boolean;
    /** The P node named by <package-id>, when present in the program. */
    node?: {
        status: string;
        /** False when the node's <spec> names another path; absent when not comparable (archived spec). */
        specPathMatches?: boolean;
        depends: Array<{
            id: string;
            status: string;
        }>;
    };
}
/** One receipts.jsonl line as far as the lint engine needs it (§L). */
export interface ReceiptLike {
    task_id?: string;
    ac_id?: string;
    command?: string;
    exit_code?: number;
    /** Actor-run receipts: e2e | probe. `mutation`: a command run on deliberately broken code. Absent for ordinary command receipts. */
    kind?: string;
    /** `git rev-parse HEAD` when the receipt was written. */
    head_oid?: string;
    /** Actor-run receipts: the scenario file the run executed. */
    scenario?: string;
    /** ISO-8601 time the receipt was written. */
    ts?: string;
    /** Actor-run receipts: a run of the pre-change code (before the package's first code commit). */
    baseline?: boolean;
    /** Actor-run receipts: the blind replay of a reviewer who got only the scenario, the app URL and the account. */
    replay?: boolean;
    /** Actor-run receipts: the values the run observed, keyed by the scenario's case or step id. */
    observed?: Record<string, string>;
    /** e2e receipts: console.error / window.onerror entries the run captured. */
    console_errors?: number;
    /** e2e receipts: 4xx/5xx responses (and failed requests) the scenario does not assert. */
    unexpected_http?: number;
    /** e2e receipts: why non-zero console_errors / unexpected_http are accepted on a passing run. */
    noise_accepted?: string;
}
/** Host-computed approval pin of one plan scenario file (scenario:<path> in approvals.json). */
export interface ScenarioPin {
    /** Repo-relative scenario path as the plan names it. */
    path: string;
    /** Digest recorded by spec_guard_approve; absent when the scenario was never pinned. */
    approvedSha256?: string;
    /** Digest of the file now; absent when the file is missing. */
    currentSha256?: string;
}
/**
 * Host-computed freshness of one task's code: the last commit touching the task's
 * <file> paths and which actor-receipt head_oids descend from it. The engine never
 * runs git; it only intersects these sets.
 */
export interface ActorRunFreshness {
    task_id: string;
    /** Last commit touching the task's files; absent when none (unresolved or uncommitted). */
    last_change_oid?: string;
    /** Distinct actor-receipt head_oids at or after last_change_oid. */
    fresh_heads: string[];
}
/** Options for lintPlan. */
export interface PlanLintOptions extends LintApprovalOptions, QualityGateOptions {
    /** Override the lifecycle status (defaults to the root `status` attribute). */
    status?: string;
    /** Sibling spec.xml text, for the architecture component-subset check. */
    specText?: string;
    /** Parsed receipts.jsonl lines (host-provided, malformed lines already dropped). */
    receipts?: ReceiptLike[];
    /** Require receipt coverage even when the plan status is not `applied`. */
    checkReceipts?: boolean;
    /** P1: host-supplied census data (spec-pinned set) for census-incomplete. */
    census?: CensusLintData;
    /** Approval pins of every scenario the plan names (host-computed). */
    scenarioPins?: ScenarioPin[];
    /** Per-task code freshness for actor-run receipts (host-computed from git). */
    actorRunFreshness?: ActorRunFreshness[];
    /** Host-read .vvoc/lessons/index.xml entries (with file existence). */
    lessonIndex?: LessonIndexEntry[];
    /** approvals.json baseline_oid of plan.xml: receipts with this head_oid are baseline runs. */
    baselineOid?: string;
    /** Package reviews/**\/*.md texts (package-relative paths), for declared coverage gaps. */
    reviewTexts?: Array<{
        path: string;
        text: string;
    }>;
    /** reviews/coverage-gaps.xml text, when present. */
    coverageGapsText?: string;
    /** Spec <paths> files that call a persisted-state API (host-scanned), for the spec side only. */
    persistedStateFiles?: string[];
    /** Host-parsed repo overlay policy (passed through to lintSpec by lintFile). */
    tierPolicy?: RepoTierPolicy;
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
export declare function lintSpec(text: string, options?: SpecLintOptions): LintVerdict;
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
export declare function lintPlan(text: string, options?: PlanLintOptions): LintVerdict;
/** One path signal from the repo overlay: paths matching its globs raise the tier floor. */
export interface TierSignal {
    id: string;
    floor: number;
    label: string;
    /** Verify profile a spec must pin when this signal fires ('' when the signal implies none). */
    profile: string;
    globs: string[];
    patterns: RegExp[];
}
/** The repo's tier and verify-profile policy, parsed from .dsh/overlays/repo-runtime.md. */
export interface RepoTierPolicy {
    signals: TierSignal[];
    exclude: RegExp[];
    allowedProfiles: string[];
}
/** verify-overlay.sh profiles when the overlay does not list them. */
export declare const DEFAULT_VERIFY_PROFILES: readonly string[];
/**
 * Repo-relative glob → anchored RegExp. `**` spans directories (`**\/` also matches
 * zero directories), `*` and `?` stay inside one segment, `{a,b}` is alternation.
 */
export declare function globToRegExp(glob: string): RegExp;
/**
 * Parse the overlay's <tier-signals> (signal-* entries with floor, label, optional
 * profile and newline-separated globs; a shared <exclude>) and <verify-profiles>
 * (<allowed-profiles>, comma-separated). Undefined when the overlay has no
 * <tier-signals>: the tier-floor rule then stays silent rather than guessing.
 */
export declare function parseRepoTierPolicy(overlayText: string): RepoTierPolicy | undefined;
/** Parse .vvoc/lessons/index.xml into entries (empty for an unparsable index). */
export declare function parseLessonIndex(text: string): LessonIndexEntry[];
/** Host helper: the scenario paths a plan names (empty for an unparsable plan). */
export declare function planScenarioPaths(planText: string): string[];
/** Host helper: each task's <file> paths (empty for an unparsable plan). */
export declare function planTaskFiles(planText: string): Map<string, string[]>;
/**
 * program-dag (PROGRAM lint): the package DAG is acyclic, every dep-P ref resolves to
 * a declared P node, and every charter component is owned by exactly one package.
 */
export declare function lintProgram(text: string, options?: SpecLintOptions): LintVerdict;
/**
 * unresolved-addendum (P4 read-side): any ADD-NNN whose status is not terminal blocks
 * validate-plan. An addendum recorded by a dead executor must not rot silently — the
 * next invocation sees it here. Host reads impact-addendum.xml and passes the text in.
 */
export declare function lintAddendum(text: string, _options?: SpecLintOptions): LintVerdict;
/**
 * unverified-invariant: any IV-NNN in invariant-verification.xml whose status is not
 * discharged (verified/waived) blocks plan-close. A behavioral GRACE invariant surfaced as
 * at-risk becomes a tracked obligation; it cannot be silently ignored. Pure text check.
 */
/** Cap on blocking pending obligations; the rest are reported without stopping the close. */
export declare const DEFAULT_MAX_BLOCKING_OBLIGATIONS = 5;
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
export declare function lintInvariantVerification(text: string, options?: SpecLintOptions & {
    maxBlocking?: number;
}): LintVerdict;
/** Fixed risk-category order (hive's five categories, vv-adapted). */
export declare const PLAN_RISK_CATEGORIES: readonly ["auth_secrets_permissions", "destructive_data_schema", "public_compatibility", "concurrency_recovery_ownership", "deployment_release_supply_chain"];
/** One of the five §N risk categories. */
export type PlanRiskCategory = (typeof PLAN_RISK_CATEGORIES)[number];
/** One confirmed risk signal. */
export interface PlanRiskReason {
    category: PlanRiskCategory;
    /** Short evidence: matched path, matched keyword + line, or a secret literal. */
    evidence: string;
}
/** §N risk classification, surfaced by spec_guard_lint as an extra output line. */
export interface PlanRiskResult {
    level: 'standard' | 'mandatory';
    reasons: PlanRiskReason[];
    /** Set when classification had to degrade because the plan XML is unparsable. */
    note?: string;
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
export declare function classifyPlanRisk(text: string): PlanRiskResult;
/** Lifecycle perturbations a client-state / routing / session change must answer for. */
export declare const DEFAULT_LIFECYCLE_VARIANTS: readonly string[];
export declare const DEFAULT_SCENARIO_DIRS: readonly string[];
export declare const DEFAULT_PERSISTED_STATE_APIS: readonly string[];
/** The repo's regression-prevention policy, parsed from the overlay <vv-quality-gates>. */
export interface QualityGates {
    /** Packages dated on/after this YYYY-MM-DD get the v2 and regression gates as errors. */
    v2Since?: string;
    scenarioDirs: string[];
    /** Globs of client-state, routing, guard and session code: a spec touching them needs <lifecycle>. */
    lifecycleSurfaces: string[];
    lifecycleVariants: string[];
    persistedStateApis: string[];
}
/** One e2e scenario file and its <scenario-guards> header (guarded: false when it has none). */
export interface ScenarioIndexEntry {
    /** Repo-relative path. */
    path: string;
    guarded: boolean;
    /** Globs of the code the scenario guards: a plan touching them must run it. */
    guards: string[];
    /** Critical path: run on the baseline and at HEAD; a baseline-green / HEAD-red run blocks close. */
    critical: boolean;
    /** Package ids or paths whose escaped regression this scenario was written for. */
    regressionOf: string[];
    /** Lifecycle variants the scenario exercises (reload, deep-link, …). */
    lifecycle: string[];
    /** Phrases in the steps that leave the acting account to the runner ("any actor", "the kind that can see it"). */
    vagueActor?: string[];
}
/** One reviews/coverage-gaps.xml GAP-NNN: a declared hole in the evidence, accepted by the operator. */
export interface CoverageGap {
    id: string;
    evidence: string;
    quote: string;
    scenario: string;
    reason: string;
    acceptedBy: string;
}
/** Parse the overlay <vv-quality-gates> section; undefined when the overlay has none. */
export declare function parseQualityGates(overlayText: string): QualityGates | undefined;
/** Parse a scenario markdown file's <scenario-guards> block into an index entry. */
export declare function parseScenarioGuards(path: string, text: string): ScenarioIndexEntry;
/** Parse reviews/coverage-gaps.xml; problems are returned, never thrown. */
export declare function parseCoverageGaps(text: string): {
    gaps: CoverageGap[];
    problems: string[];
};
