/**
 * Zero-dependency statistical analyzer, plan/size parser, provenance validator,
 * and structural-vs-timing regression comparator.
 */
import type { PerfVerdict } from '../core/contracts.js';
export interface TimingRule {
    readonly maxRegressionPct: number;
    readonly minAbsDeltaMs: number;
    readonly hardBudgetMs?: number;
    readonly compareMode: 'repeated' | 'percentile' | 'peak';
    readonly isFrameMetric?: boolean;
}
export interface StructuralRules {
    readonly maxLeakedObjects: number;
    readonly maxRebuildRegressionPct: number;
    readonly allowUnexpectedTableScan: boolean;
    readonly allowUnexpectedSeqScan: boolean;
    readonly maxBinarySizeRegressionPct: number;
    readonly maxBinarySizeAbsBytes: number;
}
export interface PerfPolicyConfig {
    readonly maxCvPct: number;
    readonly minTimingSamples: number;
    readonly minFrameSamples: number;
    readonly timingRules: Readonly<Record<string, TimingRule>>;
    readonly structuralRules: StructuralRules;
}
export interface CustomPerfPolicy {
    readonly maxCvPct?: number;
    readonly minTimingSamples?: number;
    readonly minFrameSamples?: number;
    readonly timingRules?: Readonly<Record<string, TimingRule>>;
    readonly structuralRules?: Partial<StructuralRules>;
}
export interface DescriptiveStats {
    readonly n: number;
    readonly min: number | null;
    readonly median: number | null;
    readonly mean: number | null;
    readonly stddev: number | null;
    readonly iqr: number | null;
    readonly cvPct: number | null;
    readonly p95: number | null;
    readonly p99: number | null;
    readonly max: number | null;
    readonly insufficientSamplesFor: readonly string[];
    readonly rawSamples: readonly (number | null)[];
}
export interface PostgresSeqScan {
    readonly relation: string | null;
    readonly actualRows: number | null;
    readonly filter: string | null;
}
export interface PostgresIndexScan {
    readonly type: string;
    readonly relation: string | null;
    readonly indexName: string | null;
    readonly actualRows: number | null;
}
export interface ParsedExplainAnalyze {
    readonly planningTimeMs: number | null;
    readonly executionTimeMs: number | null;
    readonly totalCost: number | null;
    readonly actualRows: number | null;
    readonly nodeTypes: readonly string[];
    readonly seqScans: readonly PostgresSeqScan[];
    readonly indexScans: readonly PostgresIndexScan[];
    readonly hasSeqScan: boolean;
    readonly hasIndexScan: boolean;
    readonly sharedHitBlocks: number;
    readonly sharedReadBlocks: number;
}
export interface ParsedSqliteExplain {
    readonly hasTableScan: boolean;
    readonly scannedTables: readonly string[];
    readonly indexScans: readonly string[];
    readonly rawLines: readonly string[];
}
export interface ParsedSizeAnalysis {
    readonly treemapBytes: number;
    readonly topPackages: readonly {
        readonly name: string;
        readonly bytes: number;
    }[];
}
export interface PerfBundleProvenance {
    readonly timestampUtc?: string;
    readonly platform?: string;
    readonly deviceModel?: string;
    readonly deviceOs?: string;
    readonly os?: string;
    readonly hardware?: {
        readonly cpu?: string;
        readonly cores?: number;
        readonly memoryBytes?: number;
    };
    readonly flutterVersion?: string | null;
    readonly dartVersion?: string | null;
    readonly buildMode?: string;
    readonly workloadId?: string;
    readonly datasetSize?: number;
    readonly gitCommit?: string | null;
    readonly gitCommitFull?: string | null;
    readonly gitBranch?: string | null;
    readonly dirtyCount?: number | null;
    readonly environmentCaveat?: string | null;
}
export interface PerfBundleStructuralMetrics {
    readonly leakedObjects?: number;
    readonly rebuildCount?: number;
    readonly providerUpdates?: number;
    readonly undisposedProviders?: number;
    readonly unexpectedTableScans?: number;
    readonly unexpectedSeqScans?: number;
    readonly binarySizeBytes?: number;
    readonly treemapBytes?: number;
}
export interface PerfBenchmarkBundle {
    readonly provenance?: PerfBundleProvenance;
    readonly structuralMetrics?: PerfBundleStructuralMetrics;
    readonly timingMetrics?: Readonly<Record<string, DescriptiveStats>>;
}
export interface ProvenanceMismatch {
    readonly field: string;
    readonly baseline: string | number | null;
    readonly candidate: string | number | null;
}
export interface ProvenanceCompatibility {
    readonly compatible: boolean;
    readonly reason: string;
    readonly mismatches: readonly ProvenanceMismatch[];
}
export interface PerfCheckEvaluation {
    readonly metric: string;
    readonly category: 'structural' | 'timing';
    readonly verdict: PerfVerdict;
    readonly reason: string;
    readonly compareMode?: 'repeated' | 'percentile' | 'peak';
    readonly comparedStat?: 'median' | 'p95' | 'peak';
    readonly baselineValue?: number | null;
    readonly candidateValue?: number | null;
    readonly baselineMedian?: number | null;
    readonly candidateMedian?: number | null;
    readonly deltaAbs?: number | null;
    readonly deltaPct?: number | null;
    readonly baselineCvPct?: number;
    readonly candidateCvPct?: number;
    readonly baselineN?: number;
    readonly candidateN?: number;
}
export interface BenchmarkComparison {
    readonly verdict: PerfVerdict;
    readonly failureCode: string | null;
    readonly reason: string;
    readonly provenance: ProvenanceCompatibility;
    readonly policySummary?: {
        readonly maxCvPct: number;
        readonly minTimingSamples: number;
    };
    readonly checks: readonly PerfCheckEvaluation[];
}
export declare const DEFAULT_PERF_POLICY: PerfPolicyConfig;
export declare function computeStats(rawInput: unknown): DescriptiveStats;
export declare function parseExplainAnalyzeJson(jsonInput: unknown): ParsedExplainAnalyze;
export declare function parseSqliteExplainPlan(rawLines: unknown): ParsedSqliteExplain;
export declare function parseFlutterAnalyzeSize(jsonInput: unknown): ParsedSizeAnalysis;
export declare function checkProvenanceCompatibility(baseline: PerfBenchmarkBundle | null | undefined, candidate: PerfBenchmarkBundle | null | undefined): ProvenanceCompatibility;
export declare function compareBenchmarks({ baseline, candidate, policy: customPolicy, }: {
    readonly baseline: PerfBenchmarkBundle;
    readonly candidate: PerfBenchmarkBundle;
    readonly policy?: CustomPerfPolicy;
}): BenchmarkComparison;
export declare function renderPerfComparisonMarkdown(comparison: BenchmarkComparison): string;
