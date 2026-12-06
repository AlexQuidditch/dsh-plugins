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
import { type ReceiptLike } from './lint.js';
export interface PackageMetricsInput {
    id: string;
    archived: boolean;
    specText?: string;
    planText?: string;
    receipts: ReceiptLike[];
    addendumText?: string;
    grantsText?: string;
    /** reviews/amendment-* directories found by the host. */
    amendmentDirs: number;
    /** Escaped regressions found after delivery: scenarios and specs naming this package in <regression-of>. */
    regressions?: number;
}
export declare const RECEIPT_CATEGORIES: readonly ["e2e", "probe", "test", "typecheck", "lint", "build", "overlay", "other"];
export type ReceiptCategory = (typeof RECEIPT_CATEGORIES)[number];
export declare const AUTHORITIES: readonly ["safe_auto", "gated_auto", "manual", "emergent", "other"];
export type Authority = (typeof AUTHORITIES)[number];
export interface PackageMetrics {
    id: string;
    archived: boolean;
    tier: string;
    profile: string;
    risk: string;
    requirements: {
        total: number;
        e2e: number;
        probe: number;
        command: number;
    };
    tasks: number;
    waves: number;
    receipts: {
        total: number;
        red: number;
        redBy: Record<ReceiptCategory, number>;
        actorRuns: number;
    };
    addenda: {
        total: number;
        by: Record<Authority, number>;
    };
    grants: number;
    amendGrants: number;
    amendments: number;
    fanout?: number;
    decomposition: string;
    /** First to last receipt, in hours. */
    executionHours?: number;
    /** Escaped regressions found after delivery (the quality outcome the other signals predict). */
    regressions: number;
}
/** Where a receipt was caught: its kind for actor runs, else its command shape. */
export declare function receiptCategory(receipt: ReceiptLike): ReceiptCategory;
export declare function computePackageMetrics(input: PackageMetricsInput): PackageMetrics;
export interface MetricsSummary {
    packages: number;
    withReceipts: number;
    receipts: number;
    red: number;
    redBy: Record<ReceiptCategory, number>;
    actorRuns: number;
    packagesWithActorRuns: number;
    addenda: Record<Authority, number>;
    packagesWithAddenda: number;
    grants: number;
    amendGrants: number;
    amendments: number;
    regressions: number;
    packagesWithRegressions: number;
    byTier: Array<{
        tier: string;
        packages: number;
        addenda: number;
        grants: number;
        amendments: number;
    }>;
    byFanout: Array<{
        bucket: string;
        packages: number;
        withAddenda: number;
        addenda: number;
        grants: number;
        amendments: number;
    }>;
}
export declare function summarizeMetrics(all: PackageMetrics[]): MetricsSummary;
/** Plain-text report: the aggregate first, then one line per package with any execution signal. */
/** Coverage of the e2e scenario index (overlay <vv-quality-gates> scenario dirs). */
export interface ScenarioIndexStats {
    total: number;
    guarded: number;
    critical: number;
    regressionScenarios: number;
}
export declare function renderMetrics(all: PackageMetrics[], summary: MetricsSummary, scenarios?: ScenarioIndexStats): string;
