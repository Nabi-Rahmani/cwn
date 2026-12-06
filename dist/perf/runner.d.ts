#!/usr/bin/env node
/**
 * Thin, zero-dependency performance benchmarking orchestrator.
 * Reuses runtime platforms & runner for safety preflight, target locking,
 * readiness validation, and Darwin caffeinate lifecycle.
 */
import type { PerfVerdict } from '../core/contracts.js';
import type { FailureCategory } from '../core/errors.js';
import type { DescriptiveStats, PerfBundleProvenance, PerfBundleStructuralMetrics, ProvenanceCompatibility } from './analyzer.js';
export type PerfModeCapability = {
    readonly supported: true;
} | {
    readonly supported: false;
    readonly code: string;
    readonly reason: string;
};
export interface PerfBenchmarkOptions {
    readonly suite?: string;
    readonly runId?: string;
    readonly appDir?: string;
    readonly target?: string;
    readonly platform?: string | null;
    readonly mode?: string;
    readonly appId?: string | null;
    readonly driverScript?: string;
    readonly testPath?: string;
    readonly benchSource?: string;
    readonly schema?: string;
    readonly queries?: string;
    readonly pgImage?: string;
    readonly pgHost?: string;
    readonly runs?: number;
    readonly warmup?: number;
    readonly workloadId?: string;
    readonly datasetSize?: number;
    readonly baseline?: string;
    readonly candidate?: string;
    readonly budget?: string;
    readonly evidenceDir?: string;
    readonly lockDir?: string;
    readonly out?: string;
    readonly dartDefines?: readonly string[];
    readonly flavor?: string | null;
    readonly allowPhysicalDevice?: boolean;
    readonly allowPhysicalHardware?: boolean;
    readonly traceToFile?: boolean;
    readonly caffeinate?: boolean;
    readonly skipReadinessCheck?: boolean;
}
export interface PerfSuiteOutput {
    readonly schemaVersion: 1;
    readonly system: string;
    readonly runId: string;
    readonly suite: string;
    readonly verdict: PerfVerdict;
    readonly failureCode?: string | null;
    readonly failureCategory?: FailureCategory | null;
    readonly failureDetail?: string | null;
    readonly reason?: string;
    readonly evidenceDir?: string;
    readonly provenance?: PerfBundleProvenance | ProvenanceCompatibility;
    readonly baselinePath?: string;
    readonly candidatePath?: string;
    readonly baselineProvenance?: PerfBundleProvenance | null;
    readonly candidateProvenance?: PerfBundleProvenance | null;
    readonly structuralMetrics?: PerfBundleStructuralMetrics;
    readonly timingMetrics?: Readonly<Record<string, DescriptiveStats>>;
    readonly [key: string]: unknown;
}
export declare function validatePerfModeAndPlatform({ suite, platform, buildMode, }: {
    readonly suite: string;
    readonly platform: string;
    readonly buildMode: string;
}): PerfModeCapability;
export interface PostgresSuiteOptions {
    readonly schemaPath: string;
    readonly queriesPath: string;
    readonly pgImage?: string;
    readonly pgHost?: string;
    readonly runs?: number;
    readonly warmup?: number;
    readonly workloadId?: string;
    readonly datasetSize?: number;
    readonly evidenceDir: string;
    readonly runId: string;
}
export declare function runPostgresSuite({ schemaPath, queriesPath, pgImage, pgHost, runs, warmup, workloadId, datasetSize, evidenceDir, runId, }: PostgresSuiteOptions): Promise<{
    verdict: PerfVerdict;
    failureCode: string | null;
    failureCategory: FailureCategory | null;
    suite: string;
    provenance: PerfBundleProvenance;
    postgresConfig: {
        image: string;
        version: string;
        sharedBuffers: string;
        workMem: string;
        ephemeralPort: number;
    };
    overhead: {
        seedSeconds: number;
        warmupIterationsDiscarded: number;
        measuredRunsPerQuery: number;
    };
    queryPlans: Record<string, unknown>;
    structuralMetrics: {
        unexpectedSeqScans: number;
    };
    timingMetrics: Record<string, DescriptiveStats>;
}>;
export declare function runPerfBenchmark(rawOpts?: PerfBenchmarkOptions): Promise<PerfSuiteOutput>;
export declare function runPerfCli(argv: readonly string[]): Promise<number>;
