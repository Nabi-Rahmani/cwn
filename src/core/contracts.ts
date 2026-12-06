/**
 * Shared immutable TypeScript contracts for CWN CLI v1.6.0.
 * Zero runtime dependencies; discriminated unions for state-dependent results.
 */

import type { FailureCategory } from './errors.js';

// ---------------------------------------------------------------------------
// 1. CLI Commands & Providers
// ---------------------------------------------------------------------------

export type CliCommandName =
  | 'install'
  | 'update'
  | 'uninstall'
  | 'rollback'
  | 'doctor'
  | 'list'
  | 'init'
  | 'check'
  | 'runtime'
  | 'perf'
  | 'review';

export type ToolId = 'claude' | 'codex' | 'opencode' | 'gemini';
export type InstallScope = 'project' | 'global';

export interface ProviderAdapter {
  readonly id: ToolId;
  readonly label: string;
  readonly agentFormat: 'claude-markdown' | 'codex-toml' | 'opencode-markdown' | 'skill-router';
  readonly supportsNativeAgents: boolean;
  readonly agents: Readonly<Record<InstallScope, string | null>>;
  readonly skills: Readonly<Record<InstallScope, string>>;
  readonly rulesFiles: readonly string[];
}

// ---------------------------------------------------------------------------
// 2. Canonical Manifest, Config, Receipts & Snapshots
// ---------------------------------------------------------------------------

export interface CanonicalManifest {
  readonly schemaVersion: number;
  readonly system: string;
  readonly version: string;
  readonly standards: readonly string[];
  readonly agents: readonly string[];
  readonly skills: readonly string[];
  readonly references: readonly string[];
  readonly templates: readonly string[];
  readonly adapters?: readonly string[];
}

export interface ProjectCwnConfig {
  readonly schemaVersion: 1;
  readonly system: string;
  readonly initializedWithVersion: string;
  readonly projectName: string;
  readonly architecture: {
    readonly maxLines: number;
    readonly strictWarnings: boolean;
  };
}

export interface ReceiptEntry {
  readonly path: string;
  readonly sha256: string;
  readonly kind: 'agent' | 'skill';
  readonly name: string;
  readonly tools: readonly ToolId[];
  readonly source: string;
  readonly generated: boolean;
}

export interface InstallReceipt {
  readonly schemaVersion: number;
  readonly system: string;
  readonly systemVersion: string;
  readonly sourceCommit: string | null;
  readonly installedAt: string;
  readonly scope: InstallScope;
  readonly tools: readonly ToolId[];
  readonly entries: readonly ReceiptEntry[];
}

export interface SnapshotBackedUpFile {
  readonly path: string;
  readonly sha256: string;
}

export interface BackupSnapshot {
  readonly schemaVersion: number;
  readonly snapshotId: string;
  readonly action: string;
  readonly createdAt: string;
  readonly previousReceipt: InstallReceipt | null;
  readonly backedUp: readonly SnapshotBackedUpFile[];
  readonly createdPaths: readonly string[];
}

export interface RollbackResult {
  readonly action: 'rollback';
  readonly snapshotId: string;
  readonly dryRun: boolean;
  readonly restoredFiles: readonly string[];
  readonly removedFiles: readonly string[];
  readonly receiptRestored: boolean;
}

export interface DoctorReport {
  readonly ok: boolean;
  readonly scope: InstallScope;
  readonly baseDir: string;
  readonly repoVersion: string;
  readonly installed: boolean;
  readonly installedVersion: string | null;
  readonly installedTools: readonly ToolId[];
  readonly versionDrift: boolean;
  readonly healthyManaged: number;
  readonly missingManaged: readonly string[];
  readonly modifiedManaged: readonly string[];
  readonly brokenSymlinks: readonly string[];
  readonly snapshotsCount: number;
  readonly latestSnapshot: string | null;
  readonly upstreamActVersion: string | null;
}

// ---------------------------------------------------------------------------
// 3. Architecture Guardrail Contracts
// ---------------------------------------------------------------------------

export interface ArchitectureCheckOptions {
  readonly root?: string;
  readonly maxLines?: number | null;
  readonly strictWarnings?: boolean;
  readonly strictLayers?: boolean | null;
  readonly singleFeature?: string | null;
  readonly featuresDir?: string | null;
  readonly compositionRoot?: string | null;
}

export interface ArchitectureCheckResult {
  readonly ok: boolean;
  readonly featuresChecked: number;
  readonly libFilesChecked: number;
  readonly testFilesChecked: number;
  readonly maxLines: number;
  readonly violations: readonly string[];
  readonly warnings: readonly string[];
}

// ---------------------------------------------------------------------------
// 4. Platform & Runtime Verification Contracts
// ---------------------------------------------------------------------------

export type CanonicalPlatform = 'macos' | 'windows' | 'ios-simulator' | 'android-emulator';
export type RuntimeDriver = 'flutter-integration-test' | 'maestro';
export type IsolationMode = 'host' | 'app_sandbox';
export type RuntimeVerdict = 'PASS' | 'FAIL';

export interface TargetResolution {
  readonly rawTarget: string;
  readonly platform: CanonicalPlatform;
  readonly deviceId: string;
  readonly isPhysical: boolean;
}

export interface DeviceReadiness {
  readonly ok: boolean;
  readonly platform: CanonicalPlatform;
  readonly deviceId: string;
  readonly model: string;
  readonly osVersion: string | null;
  readonly simctlDisplayArg?: string | null;
}

export interface TargetLockData {
  readonly system: string;
  readonly target: string;
  readonly runId: string;
  readonly pid: number;
  readonly acquiredAtUtc: string;
}

export interface DisposableStorageMarker {
  readonly system: string;
  readonly runId: string;
  readonly disposable: true;
  readonly ownerPid?: number;
  readonly platform?: CanonicalPlatform;
  readonly target?: string;
  readonly isolationMode?: IsolationMode;
  readonly createdAtUtc?: string;
}

export interface AppIsolationConfirmation {
  readonly runId: string;
  readonly resolvedDataDir: string;
  readonly dbPath?: string;
  readonly isolationMode?: IsolationMode;
  readonly bundleId?: string;
  readonly fixtureId?: string;
  readonly virtualHardware?: boolean;
}

export interface IsolationVerificationResult {
  readonly ok: boolean;
  readonly reason: string;
  readonly data: AppIsolationConfirmation | null;
}

export interface ScreenshotEntry {
  readonly name: string;
  readonly path: string;
  readonly bytes: number;
}

export interface InvalidScreenshotEntry extends ScreenshotEntry {
  readonly reason: string;
}

export interface ScreenshotSummary {
  readonly ok: boolean;
  readonly minRequired: number;
  readonly valid: readonly ScreenshotEntry[];
  readonly invalid: readonly InvalidScreenshotEntry[];
}

export type ReelRecordingMetadata =
  | {
      readonly created: true;
      readonly recordingType: 'screenshot_reel';
      readonly mp4Path: string;
      readonly gifPath: string;
      readonly frameCount: number;
      readonly note: string;
    }
  | {
      readonly created: false;
      readonly recordingType: 'none';
      readonly reason: string;
      readonly mp4Path: null;
      readonly gifPath: null;
    };

export type ContinuousRecordingMetadata =
  | {
      readonly requested: boolean;
      readonly created: true;
      readonly recordingType: 'continuous_screen_recording';
      readonly reason?: undefined;
      readonly mp4Path: string;
      readonly bytes: number;
      readonly codec: string;
      readonly width: number;
      readonly height: number;
      readonly durationSeconds: number;
      readonly frameCount: number | null;
      readonly commandDisplay?: string | null;
      readonly note: string;
    }
  | {
      readonly requested: boolean;
      readonly created: false;
      readonly recordingType: 'none';
      readonly reason: string;
      readonly mp4Path: string | null;
      readonly bytes?: number;
      readonly codec?: string | null;
      readonly width?: number | null;
      readonly height?: number | null;
      readonly durationSeconds?: number;
      readonly frameCount?: number | null;
      readonly commandDisplay?: string | null;
      readonly note?: string;
    };

export interface SqliteVerificationResult {
  readonly checked: boolean;
  readonly ok: boolean;
  readonly reason: string;
  readonly dbPath?: string;
  readonly integrityCheck?: string;
  readonly foreignKeyViolations?: number;
  readonly rowCounts?: Readonly<Record<string, number>>;
}

export interface RuntimeRunMeta {
  readonly schemaVersion: 2;
  readonly system: string;
  readonly runId: string;
  readonly startedAtUtc: string;
  readonly finishedAtUtc: string;
  readonly verdict: RuntimeVerdict;
  readonly failureCode: string | null;
  readonly failureCategory: FailureCategory | null;
  readonly failureDetail: string | null;
  readonly processExitCode: number | null;
  readonly platform: CanonicalPlatform;
  readonly target: string;
  readonly deviceId: string;
  readonly device: DeviceReadiness;
  readonly driver: RuntimeDriver;
  readonly isolationMode: IsolationMode;
  readonly appId: string | null;
  readonly fixtureId: string;
  readonly specId: string | null;
  readonly acceptanceCriteria: readonly string[];
  readonly virtualHardware: boolean;
  readonly allowPhysicalHardware: boolean;
  readonly allowPhysicalDevice: boolean;
  readonly recoveredStaleLock: { readonly stalePid: number; readonly staleRunId: string } | null;
  readonly git: {
    readonly commit: string | null;
    readonly commitFull: string | null;
    readonly branch: string | null;
    readonly dirtyCount: number | null;
  };
  readonly environment: {
    readonly os: string;
    readonly nodeVersion: string;
    readonly flutterVersion: string | null;
    readonly dartVersion: string | null;
  };
  readonly buildCommand: string | null;
  readonly command: string;
  readonly isolation: IsolationVerificationResult;
  readonly sqliteVerification: SqliteVerificationResult;
  readonly screenshots: ScreenshotSummary;
  readonly continuousRecording: ContinuousRecordingMetadata;
  readonly recording: ReelRecordingMetadata;
  readonly caffeinate: {
    readonly enabled: boolean;
    readonly active: boolean;
    readonly pid: number | null;
    readonly cleanedUp: boolean;
  };
  readonly cleanup: {
    readonly dataDirRemoved: boolean;
    readonly dataDirReason: string;
    readonly lockReleased: boolean;
    readonly caffeinateStopped?: boolean;
  };
  readonly unverifiedPlatforms: readonly CanonicalPlatform[];
}

// ---------------------------------------------------------------------------
// 5. Performance Benchmarking Contracts
// ---------------------------------------------------------------------------

export type PerfSuite = 'startup' | 'ui-profile' | 'leaks' | 'size' | 'sqlite' | 'postgres' | 'compare';
export type PerfVerdict = 'PASS' | 'FAIL' | 'INCONCLUSIVE' | 'UNVERIFIED';

export interface SampleStats {
  readonly n: number;
  readonly validForComparison: boolean;
  readonly min: number | null;
  readonly max: number | null;
  readonly mean: number | null;
  readonly median: number | null;
  readonly stddev: number | null;
  readonly cvPct: number | null;
  readonly p95: number | null;
  readonly p99: number | null;
  readonly raw: readonly number[];
}

export interface BenchmarkProvenance {
  readonly schemaVersion?: number;
  readonly platform: string;
  readonly deviceId: string;
  readonly deviceModel: string;
  readonly deviceOs: string;
  readonly hostOs: string;
  readonly cpuModel: string;
  readonly cpuCores: number;
  readonly totalMemoryGb: number;
  readonly flutterVersion: string | null;
  readonly dartVersion: string | null;
  readonly buildMode: string;
  readonly workloadId: string;
  readonly datasetSize: number;
  readonly gitCommit: string | null;
  readonly gitCommitFull?: string | null;
  readonly gitBranch: string | null;
  readonly dirtyCount: number | null;
  readonly runs: number;
  readonly warmupRuns: number;
  readonly scopeCaveat?: string | null;
}

export interface ProvenanceCompatibilityResult {
  readonly compatible: boolean;
  readonly mismatches: readonly string[];
}

export interface PerfPolicyTimingRule {
  readonly maxPct: number;
  readonly minAbs: number;
  readonly mode: 'repeated' | 'percentile' | 'peak';
  readonly minSamples?: number;
  readonly unit?: string;
}

export interface PerfPolicy {
  readonly minRuns: number;
  readonly minFrameSamples: number;
  readonly maxCvPct: number;
  readonly maxRebuildsDelta: number;
  readonly maxLeaksAllowed: number;
  readonly maxBinarySizeIncreasePct: number;
  readonly maxBinarySizeIncreaseBytes: number;
  readonly allowUnexpectedSeqScans: boolean;
  readonly timingRules: Readonly<Record<string, PerfPolicyTimingRule>>;
}

export interface PerfCheckItem {
  readonly metric: string;
  readonly category: 'structural' | 'timing';
  readonly verdict: PerfVerdict;
  readonly baseline: number | null;
  readonly candidate: number | null;
  readonly deltaAbs: number | null;
  readonly deltaPct: number | null;
  readonly reason: string;
}

export interface PerfComparisonResult {
  readonly schemaVersion: 1;
  readonly verdict: PerfVerdict;
  readonly code: string;
  readonly reason: string;
  readonly suite: string | null;
  readonly platform: string | null;
  readonly scopeCaveat: string | null;
  readonly provenanceCheck: ProvenanceCompatibilityResult;
  readonly checks: readonly PerfCheckItem[];
  readonly policySummary?: {
    readonly minRuns: number;
    readonly maxCvPct: number;
    readonly maxBinarySizeIncreasePct: number;
    readonly maxBinarySizeIncreaseBytes: number;
    readonly allowUnexpectedSeqScans: boolean;
  };
  readonly baselinePath?: string;
  readonly candidatePath?: string;
  readonly baselineProvenance?: BenchmarkProvenance | null;
  readonly candidateProvenance?: BenchmarkProvenance | null;
}

// ---------------------------------------------------------------------------
// 6. Automated Review & Quality Gate Contracts
// ---------------------------------------------------------------------------

export type RiskTier = 1 | 2 | 3;
export type ReviewVerdict = 'PASS' | 'FAIL' | 'INCONCLUSIVE' | 'UNVERIFIED' | 'NOT_APPLICABLE';

export interface DiffAddedLine {
  readonly line: number;
  readonly text: string;
}

export interface DiffRemovedLine {
  readonly text: string;
}

export interface DiffFileEntry {
  readonly path: string;
  readonly oldPath: string | null;
  readonly status: string;
  readonly additions: number;
  readonly deletions: number;
  readonly addedLines: readonly DiffAddedLine[];
  readonly removedLines: readonly DiffRemovedLine[];
}

export interface AcceptanceCriterion {
  readonly id: string;
  readonly description: string;
}

export interface ClassifierFinding {
  readonly id: string;
  readonly severity: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
  readonly file: string;
  readonly line: number | null;
  readonly detail: string;
}

export interface RiskClassificationResult {
  readonly baseTier: RiskTier;
  readonly effectiveTier: RiskTier;
  readonly tierLabel: string;
  readonly reasons: readonly string[];
  readonly downgraded: boolean;
  readonly downgradeRefused: boolean;
  readonly downgradeError: string | null;
  readonly downgradeAudit: {
    readonly from: RiskTier;
    readonly to: RiskTier;
    readonly reason: string;
    readonly approvedBy: string;
  } | null;
  readonly highRiskDomains: readonly string[];
  readonly securityFindings: readonly ClassifierFinding[];
  readonly dependencyChanges: readonly { readonly file: string; readonly line: number | null; readonly name: string }[];
  readonly weakenedVerificationFindings: readonly ClassifierFinding[];
  readonly requiredChecks: {
    readonly architecture: boolean;
    readonly unitTests: boolean;
    readonly securityDiff: boolean;
    readonly runtimeVerification: boolean;
    readonly performanceVerification: boolean;
    readonly databaseIntegrity: boolean;
    readonly independentReview: boolean;
    readonly humanApproval: boolean;
  };
  readonly summary: {
    readonly filesChanged: number;
    readonly additions: number;
    readonly deletions: number;
    readonly docsOrCosmeticOnly: boolean;
  };
}

export interface ReviewGateCheck {
  readonly name: string;
  readonly verdict: ReviewVerdict;
  readonly code: string;
  readonly durationMs: number;
  readonly reason: string;
  readonly findings?: readonly ClassifierFinding[];
}

export interface AcTraceabilityItem {
  readonly id: string;
  readonly description: string;
  readonly verdict: ReviewVerdict;
  readonly evidence: string;
}

export interface ReviewGateReport {
  readonly schemaVersion: 1;
  readonly system: string;
  readonly systemVersion: string;
  readonly timestampUtc: string;
  readonly repoRoot: string;
  readonly git: {
    readonly baseRef: string;
    readonly headRef: string;
    readonly commit: string;
    readonly commitFull: string;
    readonly branch: string;
    readonly dirtyCount: number;
  };
  readonly risk: RiskClassificationResult;
  readonly overallVerdict: Exclude<ReviewVerdict, 'NOT_APPLICABLE'>;
  readonly failureCodes: readonly string[];
  readonly approvalStatus: 'PENDING_HUMAN_APPROVAL' | 'BLOCKED_FIX_REQUIRED';
  readonly humanApprovalRequired: boolean;
  readonly checks: readonly ReviewGateCheck[];
  readonly acTraceability: readonly AcTraceabilityItem[];
  readonly artifacts: readonly { readonly kind: string; readonly path: string; readonly sha256: string }[];
  readonly telemetry: {
    readonly totalDurationMs: number;
    readonly perCheckDurationMs: Readonly<Record<string, number>>;
    readonly tokenTelemetry: Readonly<Record<string, unknown>> | null;
  };
  readonly reviewSummary: string | null;
  readonly unverifiedScope: readonly string[];
}
