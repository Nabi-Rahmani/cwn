#!/usr/bin/env node
/**
 * Deterministic, provider-independent Flutter & Maestro Runtime Verification Orchestrator.
 */
import type { ContinuousRecordingMetadata, IsolationMode, IsolationVerificationResult, ReelRecordingMetadata, RuntimeVerdict, ScreenshotSummary, SqliteVerificationResult } from '../core/contracts.js';
import type { FailureCategory } from '../core/errors.js';
import { RuntimeSafetyError, classifyFailure } from '../core/errors.js';
import { CANONICAL_PLATFORMS, probeVideoFile, resolveTargetPlatform } from './platforms.js';
import type { AndroidSandboxPullResult, CustomContinuousRecorder } from './platforms.js';
export { CANONICAL_PLATFORMS, RuntimeSafetyError, classifyFailure, probeVideoFile, resolveTargetPlatform };
export interface SafetyPreflightOptions {
    readonly appDir: string;
    readonly flavor?: string | null;
    readonly dartDefines?: readonly string[];
    readonly dataDir?: string | null;
    readonly allowPhysicalHardware?: boolean;
}
export interface StaleLockRecovery {
    readonly staleRunId: string;
    readonly stalePid: number | null;
    readonly recoveredAtUtc: string;
}
export type SandboxBridgeFn = (input: {
    readonly deviceId: string;
    readonly appId: string;
    readonly runId: string;
    readonly destDir: string;
}) => Promise<AndroidSandboxPullResult>;
export interface RuntimeVerificationOptions {
    readonly runId?: string;
    readonly appDir?: string;
    readonly target?: string;
    readonly platform?: string | null;
    readonly driver?: 'flutter-test' | 'maestro' | string;
    readonly testPath?: string;
    readonly flowPath?: string | null;
    readonly appId?: string | null;
    readonly buildApp?: boolean;
    readonly isolationMode?: 'auto' | IsolationMode | string;
    readonly fixtureId?: string;
    readonly specId?: string | null;
    readonly acceptanceCriteria?: readonly string[];
    readonly flavor?: string | null;
    readonly dataDir?: string | null;
    readonly evidenceDir?: string;
    readonly lockDir?: string;
    readonly timeoutSec?: number;
    readonly startupTimeoutSec?: number;
    readonly requireScreenshots?: number;
    readonly requireIsolation?: boolean;
    readonly recordReel?: boolean;
    readonly recordContinuous?: boolean;
    readonly verifySqlite?: boolean;
    readonly uninstallAfter?: boolean;
    readonly caffeinate?: boolean;
    readonly skipReadinessCheck?: boolean;
    readonly allowPhysicalHardware?: boolean;
    readonly allowPhysicalDevice?: boolean;
    readonly dartDefines?: readonly string[];
    readonly customCommand?: readonly string[] | null;
    readonly customContinuousRecorder?: CustomContinuousRecorder | null;
    readonly sandboxBridge?: SandboxBridgeFn | null;
}
export interface RuntimeVerificationMeta {
    readonly schemaVersion: 2;
    readonly system: string;
    readonly runId: string;
    readonly startedAtUtc: string;
    readonly durationSeconds: number;
    readonly verdict: RuntimeVerdict;
    readonly failureCode: string | null;
    readonly failureCategory: FailureCategory | null;
    readonly failureDetail: string | null;
    readonly processExitCode: number | null;
    readonly platform: string;
    readonly deviceId: string;
    readonly target: string;
    readonly device: {
        readonly model: string;
        readonly osVersion: string | null;
        readonly simctlDisplayArg: string | null;
    };
    readonly driver: string;
    readonly isolationMode: IsolationMode;
    readonly appId: string | null;
    readonly fixtureId: string;
    readonly specId: string | null;
    readonly acceptanceCriteria: readonly string[];
    readonly virtualHardware: boolean;
    readonly appDir: string;
    readonly evidenceDir: string;
    readonly buildCommandDisplay: string | null;
    readonly commandDisplay: string;
    readonly git: {
        readonly commit: string | null;
        readonly commitFull: string | null;
        readonly branch: string | null;
        readonly dirtyCount: number | null;
    };
    readonly environment: {
        readonly os: string;
        readonly flutterVersion: string | null;
        readonly dartVersion: string | null;
        readonly maestroVersion: string | null;
    };
    readonly caffeinate: {
        readonly enabled: boolean;
        readonly active: boolean;
        readonly pid: number | null;
        readonly cleanedUp: boolean;
    };
    readonly isolation: IsolationVerificationResult;
    readonly sqliteVerification: SqliteVerificationResult;
    readonly recoveredStaleLock: StaleLockRecovery | null;
    readonly screenshots: ScreenshotSummary;
    readonly continuousRecording: ContinuousRecordingMetadata;
    readonly recording: ReelRecordingMetadata;
    readonly cleanup: {
        readonly dataDirRemoved: boolean;
        readonly dataDirReason: string;
        readonly lockReleased: boolean;
        readonly caffeinateStopped?: boolean;
    };
    readonly unverifiedPlatforms: readonly string[];
}
export declare function validateSafetyPreflight(opts: SafetyPreflightOptions): Promise<void>;
export declare function acquireTargetLock({ lockDir, target, runId, }: {
    readonly lockDir: string;
    readonly target: string;
    readonly runId: string;
}): Promise<{
    readonly lockPath: string;
    readonly recoveredStaleLock: StaleLockRecovery | null;
}>;
export declare function releaseOwnedLock({ lockPath, runId, }: {
    readonly lockPath: string | null | undefined;
    readonly runId: string;
}): Promise<boolean>;
export declare function runRuntimeVerification(rawOpts?: RuntimeVerificationOptions): Promise<RuntimeVerificationMeta>;
export declare function runRuntimeCli(argv: readonly string[]): Promise<number>;
