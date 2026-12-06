/**
 * Zero-dependency git diff analyzer, behavior- & impact-based risk tier classifier,
 * security/dependency/weakened-test diff scanner, and Acceptance Criteria parser.
 */
import type { RiskTier } from '../core/contracts.js';
export interface DiffLineEntry {
    readonly line: number;
    readonly text: string;
}
export interface CollectedDiffFile {
    readonly path: string;
    readonly status: string;
    readonly previousPath: string | null;
    additions: number;
    deletions: number;
    readonly addedLines: DiffLineEntry[];
    readonly removedLines: DiffLineEntry[];
}
export interface GitDiffCollection {
    readonly branch: string;
    readonly baseCommitFull: string;
    readonly baseCommitShort: string;
    readonly candidateCommitFull: string;
    readonly candidateCommitShort: string;
    readonly dirtyCount: number;
    readonly dirtyFiles: readonly string[];
    readonly files: readonly CollectedDiffFile[];
    readonly summary: {
        readonly filesChanged: number;
        readonly additions: number;
        readonly deletions: number;
    };
}
export interface ParsedAcceptanceCriterion {
    readonly id: string;
    readonly text: string;
}
export interface SecurityDiffFinding {
    readonly code: 'SECURITY_REGRESSION';
    readonly rule: string;
    readonly severity: 'critical' | 'high';
    readonly file: string;
    readonly line: number;
    readonly message: string;
}
export interface DependencyDiffFinding {
    readonly file: string;
    readonly line: number;
    readonly package: string;
    readonly scope: 'runtime' | 'dev';
    readonly severity: 'high' | 'medium';
    readonly message: string;
}
export interface WeakenedVerificationDiffFinding {
    readonly code: 'WEAKENED_VERIFICATION';
    readonly rule: string;
    readonly severity: 'critical' | 'high';
    readonly file: string;
    readonly line: number;
    readonly message: string;
}
export type TierOverrideRecord = {
    readonly type: 'escalated';
    readonly from: RiskTier;
    readonly to: RiskTier;
} | {
    readonly type: 'downgraded_with_approval';
    readonly from: RiskTier;
    readonly to: RiskTier;
    readonly reason: string;
    readonly approvedBy: string;
};
export interface RiskAnalysisResult {
    readonly computedTier: RiskTier;
    readonly effectiveTier: RiskTier;
    readonly tierName: string;
    readonly tierOverride: TierOverrideRecord | null;
    readonly downgradeError: {
        readonly code: 'DOWNGRADE_REFUSED';
        readonly message: string;
    } | null;
    readonly riskReasons: readonly string[];
    readonly docsOrCosmeticOnly: boolean;
    readonly surfaces: {
        readonly dartCodeTouch: boolean;
        readonly executableCodeTouch: boolean;
        readonly databaseTouch: boolean;
        readonly uiRuntimeTouch: boolean;
        readonly perfHotPathTouch: boolean;
    };
    readonly specialistLenses: readonly string[];
    readonly approvalGatesTriggered: readonly string[];
    readonly securityFindings: readonly SecurityDiffFinding[];
    readonly dependencyFindings: readonly DependencyDiffFinding[];
    readonly weakenedVerificationFindings: readonly WeakenedVerificationDiffFinding[];
}
export declare function collectGitDiff({ repoRoot, baseRef, headRef, }: {
    readonly repoRoot: string;
    readonly baseRef?: string;
    readonly headRef?: string;
}): GitDiffCollection;
export declare function parseAcceptanceCriteria(specText: string | null | undefined): ParsedAcceptanceCriterion[];
export declare function classifyRiskAndAnalyzeDiff({ files, escalateTier, downgradeTier, downgradeReason, downgradeApprovedBy, }: {
    readonly files: readonly CollectedDiffFile[];
    readonly escalateTier?: number | null;
    readonly downgradeTier?: number | null;
    readonly downgradeReason?: string;
    readonly downgradeApprovedBy?: string;
}): RiskAnalysisResult;
