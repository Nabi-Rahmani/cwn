#!/usr/bin/env node
/**
 * Zero-dependency Automated Review & Evidence-Based Quality Gate Orchestrator.
 * Local report/PR-description/approval-brief generation ONLY (NEVER pushes/merges/deploys).
 */
import type { ReviewVerdict, RiskTier } from '../core/contracts.js';
import type { GitDiffCollection, ParsedAcceptanceCriterion, RiskAnalysisResult } from './classifier.js';
export declare const VERDICT_PRECEDENCE: Readonly<Record<ReviewVerdict, number>>;
export interface FileChecksum {
    readonly path: string;
    readonly bytes: number;
    readonly sha256: string;
}
export interface LocalCommandResult {
    readonly command: string;
    readonly exitCode: number;
    readonly durationMs: number;
    readonly stdoutSha256: string;
    readonly stderrSha256: string;
    readonly stdoutPreview: string;
    readonly stderrPreview: string;
}
export interface EvidenceValidationOutput {
    readonly verdict: ReviewVerdict;
    readonly code: string | null;
    readonly reason: string;
    readonly checksum: FileChecksum;
    readonly config: Readonly<Record<string, unknown>> | null;
}
export interface AcMatrixRow {
    readonly id: string;
    readonly requirement: string;
    readonly verdict: ReviewVerdict;
    readonly evidence: string;
}
export interface IndependentReviewValidationOutput {
    readonly verdict: ReviewVerdict;
    readonly code: string | null;
    readonly reason: string;
    readonly checksum: FileChecksum;
    readonly acMatrix: readonly AcMatrixRow[];
    readonly findings: readonly unknown[];
}
export interface GateCheckEntry {
    readonly name: string;
    readonly verdict: ReviewVerdict;
    readonly code: string | null;
    readonly durationMs: number;
    readonly reason: string;
    readonly findings?: readonly unknown[];
}
export interface ReviewGateExecutionReport {
    readonly schemaVersion: 1;
    readonly system: string;
    readonly version: string;
    readonly runId: string;
    readonly generatedAtUtc: string;
    readonly repoRoot: string;
    readonly git: GitDiffCollection;
    readonly classification: RiskAnalysisResult;
    readonly automatedVerdict: ReviewVerdict;
    readonly humanApprovalStatus: 'PENDING_HUMAN_APPROVAL';
    readonly approvalBriefRequired: boolean;
    readonly checks: readonly GateCheckEntry[];
    readonly acceptanceCriteria: readonly ParsedAcceptanceCriterion[];
    readonly acceptanceCriteriaMatrix: readonly AcMatrixRow[];
    readonly executedCommands: readonly LocalCommandResult[];
    readonly runtimeConfig: Readonly<Record<string, unknown>> | null;
    readonly perfConfig: Readonly<Record<string, unknown>> | null;
    readonly artifactChecksums: readonly FileChecksum[];
    readonly reviewerFindings: readonly unknown[];
    readonly telemetry: {
        readonly totalDurationMs: number;
        readonly tokenTelemetry: unknown;
        readonly tokenTelemetryNote: string;
    };
    readonly safetyBoundary: {
        readonly autoPush: false;
        readonly autoMerge: false;
        readonly autoPublishPr: false;
        readonly autoDeploy: false;
    };
}
export interface RunReviewGateOptions {
    readonly repoRoot?: string;
    readonly baseRef?: string;
    readonly headRef?: string;
    readonly runId?: string;
    readonly specPath?: string;
    readonly analyzeCmd?: string;
    readonly testCmd?: string;
    readonly dbCmd?: string;
    readonly runtimeMetaPath?: string;
    readonly perfEvidencePath?: string;
    readonly independentReviewPath?: string;
    readonly implementerContext?: string | null;
    readonly tokenTelemetryPath?: string;
    readonly escalateTier?: RiskTier | number | null;
    readonly downgradeTier?: RiskTier | number | null;
    readonly downgradeReason?: string;
    readonly downgradeApprovedBy?: string;
    readonly maxLines?: number;
    readonly strictWarnings?: boolean;
    readonly requirePerf?: boolean;
    readonly outDir?: string;
}
export declare function sha256File(filePath: string): Promise<FileChecksum>;
export declare function commitMatches(evidenceSha: string | null | undefined, candidateShort: string | null | undefined, candidateFull: string | null | undefined): boolean;
export declare function validateRuntimeEvidence({ filePath, candidateShort, candidateFull, }: {
    readonly filePath: string;
    readonly candidateShort: string;
    readonly candidateFull: string;
}): Promise<EvidenceValidationOutput>;
export declare function validatePerfEvidence({ filePath, candidateShort, candidateFull, }: {
    readonly filePath: string;
    readonly candidateShort: string;
    readonly candidateFull: string;
}): Promise<EvidenceValidationOutput>;
export declare function validateIndependentReview({ filePath, candidateShort, candidateFull, specCriteria, implementerContext, tier, }: {
    readonly filePath: string;
    readonly candidateShort: string;
    readonly candidateFull: string;
    readonly specCriteria: readonly ParsedAcceptanceCriterion[];
    readonly implementerContext: string | null;
    readonly tier: RiskTier;
}): Promise<IndependentReviewValidationOutput>;
export declare function renderReviewGateMarkdown(report: ReviewGateExecutionReport): string;
export declare function renderPrDescriptionMarkdown(report: ReviewGateExecutionReport): string;
export declare function renderApprovalBriefMarkdown(report: ReviewGateExecutionReport): string;
export declare function runReviewGate(rawOpts?: RunReviewGateOptions): Promise<ReviewGateExecutionReport>;
export declare function runReviewGateCli(argv: readonly string[]): Promise<number>;
