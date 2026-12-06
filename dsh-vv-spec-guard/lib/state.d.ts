/**
 * vv pipeline state of a spec package, derived from its artifacts only (no git, no census):
 * statuses, approval digests, task progress from receipts, open addenda, amendments,
 * scenario runs and the program node. vv-handoff embeds it as <vv_state> so the next
 * session links the handoff to the package and can tell what changed since.
 *
 * Plan task <status> cannot carry progress (plan.xml is digest-pinned while approved),
 * so progress comes from receipts.jsonl (see taskState).
 */
import { type ReceiptLike } from './lint.js';
/** Inputs the host reads from a package directory. */
export interface PackageStateInput {
    id: string;
    path: string;
    specText?: string;
    planText?: string;
    specSha256?: string;
    planSha256?: string;
    /** Live approvals.json digests per artifact (spec.xml / plan.xml). */
    approved?: {
        spec?: string;
        plan?: string;
    };
    receipts: ReceiptLike[];
    addendumText?: string;
    /** Program node status when the spec links a program. */
    programNodeStatus?: string;
}
export interface TaskState {
    id: string;
    wave: string;
    state: 'pending' | 'failing' | 'verified';
}
export interface PackageState {
    id: string;
    path: string;
    specStatus: string;
    planStatus: string;
    specApproval: 'approved' | 'stale' | 'unverified' | 'none';
    planApproval: 'approved' | 'stale' | 'unverified' | 'none';
    tier: string;
    verifyProfile: string;
    program: string;
    amendments: number;
    tasks: TaskState[];
    currentWave: string;
    openAddenda: string[];
    scenarios: Array<{
        path: string;
        state: 'passed' | 'failed' | 'not-run';
    }>;
    receipts: {
        count: number;
        last: string;
    };
}
export declare function computePackageState(input: PackageStateInput): PackageState;
/** Render package states as the <vv_state> block vv-handoff embeds (unique tags, no attributes). */
export declare function renderVvState(states: PackageState[], meta: {
    capturedAt: string;
    headOid?: string;
}): string;
