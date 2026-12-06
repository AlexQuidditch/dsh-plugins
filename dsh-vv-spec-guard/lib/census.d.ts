import ts from 'typescript';
export interface CensusInput {
    repoRoot: string;
    baselineRef: string;
    currentRef?: string;
    scopeDir: string;
    ownerScope?: string;
    deletedSymbols: string[];
    deletedPaths: string[];
    renamedSymbols?: {
        from: string;
        to: string;
    }[];
    renamedPaths?: {
        from: string;
        to: string;
    }[];
    /** Follow-up #4 (v2): opt-in transitive consumer depth (0 = direct-only, default). */
    transitiveDepth?: number;
    /**
     * Gitlink (submodule) handling. Default ON: every gitlink at the baseline is listed and,
     * when the submodule is populated in `repoRoot`, text-probed at its pinned OID (see
     * CensusSubmodule). `false` opts out, and the output then says the gitlinks went unscanned.
     */
    includeSubmodules?: boolean;
}
export type EdgeKind = 'runtime-import' | 'type-import' | 'schema-barrel' | 'contract-barrel';
export interface CensusEdge {
    id: string;
    kind: EdgeKind;
    source: string;
    target: string;
    displayLine?: number;
}
export interface CensusScope {
    scope: string;
    files: string[];
    edges: CensusEdge[];
    hardCount: number;
}
export interface CensusOutput {
    resolvedOid: string;
    analyzer: {
        name: 'typescript';
        version: string;
    };
    resolutionStrategy: string;
    perScope: CensusScope[];
    advisory: CensusEdge[];
    outputDigest: string;
    /**
     * Non-fatal coverage caveats the caller MUST surface rather than swallow. Today: an SFC
     * whose <script> block could not be masked into a TS program still counts as an unscanned
     * file, so a zero-fanout answer is not silently treated as proof of no consumers.
     */
    coverage: string[];
    /** Follow-up #4: edge-weighted fan-out (shared barrels weigh more). Supplementary, not digested. */
    weightedFanout: number;
    /** Follow-up #4: opt-in transitive consumer edges (importers of direct consumers). */
    transitive: CensusEdge[];
    /** Gitlink (submodule) paths at the baseline; empty only when includeSubmodules is false. */
    submodules: string[];
    /** Per-gitlink probe result (see CensusSubmodule). Supplementary, not digested. */
    submoduleScan: CensusSubmodule[];
}
/** One fixed-string occurrence of a probed symbol inside a submodule at its pinned OID. */
export interface CensusSubmoduleHit {
    /** Path relative to the submodule root. */
    file: string;
    line: number;
    symbol: string;
    /** Test or generated file (same rule as the TS census advisory partition). */
    advisory: boolean;
}
/**
 * A gitlink at the census baseline. The census worktree never populates submodules, so the
 * TS program cannot see their files: without this probe a product consumer reads as "0
 * consumers" when it was simply not scanned. The probe is a word-bounded fixed-string
 * `git grep` at the pinned OID — text evidence, not a typed edge. It is reported next to
 * perScope, never merged into it, and never digested.
 *
 *   scanned      grep ran at `oid` (hits may be empty)
 *   unpopulated  the submodule has no checkout under repoRoot — NOT scanned
 *   oid-missing  the checkout exists but lacks the pinned commit (fetch it) — NOT scanned
 *   not-probed   no symbol to probe (e.g. deletedPaths with no resolvable exports)
 *   grep-failed  git grep exited with an error — NOT scanned
 */
export interface CensusSubmodule {
    path: string;
    oid: string;
    status: 'scanned' | 'unpopulated' | 'oid-missing' | 'not-probed' | 'grep-failed';
    hits: CensusSubmoduleHit[];
    /** Hits were capped at SUBMODULE_HIT_CAP. */
    truncated: boolean;
}
export type CensusResult = {
    ok: true;
    output: CensusOutput;
} | {
    ok: false;
    rule: string;
    message: string;
};
export declare function runCensus(input: CensusInput): Promise<CensusResult>;
/**
 * Cached + per-repo-locked census. Identical inputs reuse the result (repeat lint /
 * pre-flight is cheap); concurrent runs on the same repo+scope are serialized so
 * worktree create/cleanup cannot race or leave leftovers. Errors are not cached.
 */
/** Build a TS program + checker for a scope on a given root (live repo or worktree).
 * Reuses the injected workspace resolver so @foundation/* and barrels resolve. Exported
 * for follow-up #2 GRACE MODULE_MAP factual surface extraction. */
export declare function createScopeProgram(root: string, scopeDir: string): {
    program: ts.Program;
    checker: ts.TypeChecker;
};
export declare function runCensusCached(input: CensusInput): Promise<CensusResult>;
