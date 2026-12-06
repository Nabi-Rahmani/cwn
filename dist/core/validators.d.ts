/**
 * Zero-dependency runtime schema validators and CLI flag parsers.
 * Guards every external JSON, config, and CLI trust boundary without unsafe `as` casts.
 */
import type { AppIsolationConfirmation, BackupSnapshot, CanonicalManifest, DisposableStorageMarker, InstallReceipt, InstallScope, ProjectCwnConfig, RiskTier, TargetLockData, ToolId } from './contracts.js';
export type JsonRecord = Readonly<Record<string, unknown>>;
export declare function isRecord(value: unknown): value is Record<string, unknown>;
export declare function isNonEmptyString(value: unknown): value is string;
export declare function isToolId(value: unknown): value is ToolId;
export declare function isInstallScope(value: unknown): value is InstallScope;
export declare function parseJsonText(raw: string, label: string): unknown;
export declare function readStringProp(obj: Record<string, unknown>, key: string, label: string): string;
export declare function readNonEmptyStringProp(obj: Record<string, unknown>, key: string, label: string): string;
export declare function readStringArrayProp(obj: Record<string, unknown>, key: string, label: string): string[];
export declare function readOptionalStringProp(obj: Record<string, unknown>, key: string): string | undefined;
export declare function readOptionalNumberProp(obj: Record<string, unknown>, key: string): number | undefined;
export declare function readOptionalBooleanProp(obj: Record<string, unknown>, key: string): boolean | undefined;
export declare function requireFlagValue(argv: readonly string[], index: number, flag: string): string;
export declare function parsePositiveIntFlag(raw: string, flag: string): number;
export declare function parseNonNegativeIntFlag(raw: string, flag: string): number;
export declare function parseRiskTierFlag(raw: string, flag: string): RiskTier;
export declare function validateCustomCommandJson(raw: string): string[];
export declare function validateManifest(raw: unknown, label?: string): CanonicalManifest;
export declare function validateReceipt(raw: unknown, expectedSystem: string, expectedSchemaVersion: number, label?: string): InstallReceipt;
export declare function validateSnapshot(raw: unknown, expectedSystem: string, expectedSchemaVersion: number, label?: string): BackupSnapshot;
export declare function validateProjectCwnConfig(raw: unknown, label?: string): ProjectCwnConfig;
export declare function validateTargetLock(raw: unknown): TargetLockData | null;
export declare function validateDisposableMarker(raw: unknown): DisposableStorageMarker | null;
export declare function validateAppConfirmation(raw: unknown): AppIsolationConfirmation | null;
export declare function validatePackageVersion(raw: unknown, label?: string): string;
