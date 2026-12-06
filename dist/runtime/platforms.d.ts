/**
 * Cross-platform normalization, readiness checks, Darwin caffeinate lifecycle,
 * native continuous video recording + ffprobe validation, and Android app-sandbox bridge.
 */
import type { ChildProcess } from 'node:child_process';
import type { CanonicalPlatform, ContinuousRecordingMetadata, DeviceReadiness, IsolationVerificationResult, SqliteVerificationResult } from '../core/contracts.js';
import { FAILURE_CATEGORIES, classifyFailure } from '../core/errors.js';
export { FAILURE_CATEGORIES, classifyFailure };
export declare const CANONICAL_PLATFORMS: readonly CanonicalPlatform[];
export type SafetyErrorConstructor = new (code: string, message: string) => Error;
export interface QuickExecOptions {
    readonly cwd?: string;
    readonly timeout?: number;
}
export interface CaffeinateHandle {
    readonly enabled: boolean;
    readonly active: boolean;
    readonly pid: number | null;
    readonly proc: ChildProcess | null;
}
export interface CaffeinateStopResult {
    readonly active: boolean;
    readonly pid: number | null;
    readonly cleanedUp: boolean;
}
export interface VideoProbeResult {
    readonly ok: boolean;
    readonly reason: string;
    readonly bytes?: number;
    readonly codec?: string | null;
    readonly width?: number | null;
    readonly height?: number | null;
    readonly durationSeconds?: number | null;
    readonly frameCount?: number | null;
}
export interface CustomContinuousRecorderInput {
    readonly mp4Path: string;
    readonly logPath: string;
    readonly platform: string;
    readonly deviceId: string;
    readonly runId: string;
}
export type CustomContinuousRecorder = (input: CustomContinuousRecorderInput) => Promise<{
    readonly stop?: () => Promise<void>;
} | null | undefined>;
export type ContinuousRecordingHandle = {
    readonly supported: false;
    readonly platform: string;
    readonly reason: string;
    readonly mp4Path: null;
} | {
    readonly supported: true;
    readonly platform: string;
    readonly deviceId?: string;
    readonly mp4Path: string;
    readonly remotePath?: string;
    readonly logPath: string;
    readonly proc?: ChildProcess;
    readonly chunks?: Buffer[];
    readonly commandDisplay?: string;
    readonly customStop?: () => Promise<void>;
};
export type AndroidSandboxPullResult = {
    readonly ok: true;
    readonly runRoot?: string;
    readonly dataDir: string;
    readonly screenshotsDir: string;
    readonly logsDir: string;
} | {
    readonly ok: false;
    readonly reason: string;
};
export declare function isCanonicalPlatform(value: string): value is CanonicalPlatform;
export declare function validateAppId(appId: string | null | undefined, SafetyErrorClass?: SafetyErrorConstructor): void;
export declare function runQuickExec(bin: string, args: readonly string[], opts?: QuickExecOptions): string;
export declare function safeFirstLine(bin: string, args: readonly string[], cwd?: string): string | null;
export declare function findExecutable(bin: string): string | null;
export declare function killProcessGroup(pid: number | null | undefined, signal?: NodeJS.Signals): void;
export declare function isPidAlive(pid: number | null | undefined): boolean;
export interface ResolveTargetPlatformOptions {
    readonly target?: string | null;
    readonly explicitPlatform?: string | null;
    readonly allowPhysicalDevice?: boolean;
    readonly SafetyErrorClass?: SafetyErrorConstructor;
}
export declare function resolveTargetPlatform({ target, explicitPlatform, allowPhysicalDevice, SafetyErrorClass, }: ResolveTargetPlatformOptions): {
    readonly platform: string;
    readonly deviceId: string;
};
export interface CheckTargetReadinessOptions {
    readonly platform: string;
    readonly deviceId: string;
    readonly SafetyErrorClass?: SafetyErrorConstructor;
}
export declare function checkTargetReadiness({ platform, deviceId, SafetyErrorClass, }: CheckTargetReadinessOptions): Promise<DeviceReadiness>;
export declare function startDarwinCaffeinate({ enabled }?: {
    readonly enabled?: boolean;
}): CaffeinateHandle;
export declare function stopDarwinCaffeinate(handle: CaffeinateHandle | null | undefined): Promise<CaffeinateStopResult>;
export declare function probeVideoFile(mp4Path: string): Promise<VideoProbeResult>;
export interface StartContinuousRecordingOptions {
    readonly platform: string;
    readonly deviceId: string;
    readonly runId: string;
    readonly recordingsDir: string;
    readonly logsDir: string;
    readonly simctlDisplayArg?: string | null;
    readonly timeoutSec?: number;
    readonly customRecorder?: CustomContinuousRecorder | null;
}
export declare function startContinuousRecording({ platform, deviceId, runId, recordingsDir, logsDir, simctlDisplayArg, timeoutSec, customRecorder, }: StartContinuousRecordingOptions): Promise<ContinuousRecordingHandle>;
export declare function stopAndValidateContinuousRecording(handle: ContinuousRecordingHandle | null | undefined): Promise<ContinuousRecordingMetadata>;
export declare function pullAndroidSandboxRun({ deviceId, appId, runId, destDir, }: {
    readonly deviceId: string;
    readonly appId: string;
    readonly runId: string;
    readonly destDir: string;
}): Promise<AndroidSandboxPullResult>;
export declare function cleanupAndroidSandboxRun({ deviceId, appId, runId, uninstall, }: {
    readonly deviceId: string;
    readonly appId: string;
    readonly runId: string;
    readonly uninstall?: boolean;
}): {
    readonly removed: boolean;
    readonly reason: string;
};
export declare function verifyAndroidSandboxConfirmation({ pulledDataDir, appId, runId, }: {
    readonly pulledDataDir: string;
    readonly appId: string;
    readonly runId: string;
}): Promise<IsolationVerificationResult>;
export declare function verifySqliteFile({ dbFilePath, logPath, }: {
    readonly dbFilePath: string;
    readonly logPath?: string;
}): Promise<SqliteVerificationResult>;
export declare function copyFilesIfDirExists(srcDir: string, destDir: string, predicate?: (name: string) => boolean): Promise<number>;
