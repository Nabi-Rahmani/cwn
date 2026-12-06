/**
 * Zero-dependency runtime schema validators and CLI flag parsers.
 * Guards every external JSON, config, and CLI trust boundary without unsafe `as` casts.
 */
import { ValidationError } from './errors.js';
const VALID_TOOLS = new Set(['claude', 'codex', 'opencode', 'gemini']);
const VALID_SCOPES = new Set(['project', 'global']);
export function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
export function isNonEmptyString(value) {
    return typeof value === 'string' && value.trim().length > 0;
}
export function isToolId(value) {
    return typeof value === 'string' && VALID_TOOLS.has(value);
}
export function isInstallScope(value) {
    return typeof value === 'string' && VALID_SCOPES.has(value);
}
export function parseJsonText(raw, label) {
    try {
        return JSON.parse(raw);
    }
    catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new ValidationError(`Invalid JSON in ${label}: ${msg}`, 'INVALID_JSON');
    }
}
export function readStringProp(obj, key, label) {
    const val = obj[key];
    if (typeof val !== 'string') {
        throw new ValidationError(`Invalid ${label}: expected string for "${key}".`);
    }
    return val;
}
export function readNonEmptyStringProp(obj, key, label) {
    const val = obj[key];
    if (!isNonEmptyString(val)) {
        throw new ValidationError(`Invalid ${label}: expected non-empty string for "${key}".`);
    }
    return val;
}
export function readStringArrayProp(obj, key, label) {
    const val = obj[key];
    if (!Array.isArray(val) || !val.every((item) => typeof item === 'string')) {
        throw new ValidationError(`Invalid ${label}: expected string[] for "${key}".`);
    }
    return [...val];
}
export function readOptionalStringProp(obj, key) {
    const val = obj[key];
    return typeof val === 'string' ? val : undefined;
}
export function readOptionalNumberProp(obj, key) {
    const val = obj[key];
    return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}
export function readOptionalBooleanProp(obj, key) {
    const val = obj[key];
    return typeof val === 'boolean' ? val : undefined;
}
// ---------------------------------------------------------------------------
// CLI Flag Validation Helpers
// ---------------------------------------------------------------------------
export function requireFlagValue(argv, index, flag) {
    const next = argv[index + 1];
    if (next === undefined || next === '' || next.startsWith('--')) {
        throw new ValidationError(`Missing value for ${flag}`, 'INVALID_CLI_ARGUMENT');
    }
    return next;
}
export function parsePositiveIntFlag(raw, flag) {
    if (!/^\d+$/.test(raw.trim())) {
        throw new ValidationError(`Invalid value for ${flag}: expected a positive integer, got "${raw}".`, 'INVALID_CLI_ARGUMENT');
    }
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value <= 0) {
        throw new ValidationError(`Invalid value for ${flag}: expected integer > 0, got "${raw}".`, 'INVALID_CLI_ARGUMENT');
    }
    return value;
}
export function parseNonNegativeIntFlag(raw, flag) {
    if (!/^\d+$/.test(raw.trim())) {
        throw new ValidationError(`Invalid value for ${flag}: expected a non-negative integer, got "${raw}".`, 'INVALID_CLI_ARGUMENT');
    }
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < 0) {
        throw new ValidationError(`Invalid value for ${flag}: expected integer >= 0, got "${raw}".`, 'INVALID_CLI_ARGUMENT');
    }
    return value;
}
export function parseRiskTierFlag(raw, flag) {
    const n = parsePositiveIntFlag(raw, flag);
    if (n !== 1 && n !== 2 && n !== 3) {
        throw new ValidationError(`Invalid value for ${flag}: expected risk tier 1, 2, or 3, got "${raw}".`, 'INVALID_CLI_ARGUMENT');
    }
    return n;
}
export function validateCustomCommandJson(raw) {
    const parsed = parseJsonText(raw, '--custom-command');
    if (!Array.isArray(parsed) || parsed.length === 0 || !parsed.every((x) => isNonEmptyString(x))) {
        throw new ValidationError('Invalid --custom-command: expected non-empty JSON array of non-empty strings.', 'INVALID_CLI_ARGUMENT');
    }
    return [...parsed];
}
// ---------------------------------------------------------------------------
// Core JSON File Schema Validators
// ---------------------------------------------------------------------------
export function validateManifest(raw, label = 'config/manifest.json') {
    if (!isRecord(raw)) {
        throw new ValidationError(`Invalid ${label}: expected JSON object.`);
    }
    const schemaVersion = raw['schemaVersion'];
    if (typeof schemaVersion !== 'number' || !Number.isInteger(schemaVersion)) {
        throw new ValidationError(`Invalid ${label}: expected integer "schemaVersion".`);
    }
    const base = {
        schemaVersion,
        system: readNonEmptyStringProp(raw, 'system', label),
        version: readNonEmptyStringProp(raw, 'version', label),
        standards: readStringArrayProp(raw, 'standards', label),
        agents: readStringArrayProp(raw, 'agents', label),
        skills: readStringArrayProp(raw, 'skills', label),
        references: readStringArrayProp(raw, 'references', label),
        templates: readStringArrayProp(raw, 'templates', label),
    };
    if (raw['adapters'] !== undefined) {
        return { ...base, adapters: readStringArrayProp(raw, 'adapters', label) };
    }
    return base;
}
function validateReceiptEntry(raw, index, label) {
    if (!isRecord(raw)) {
        throw new ValidationError(`Invalid ${label}: entries[${index}] must be an object.`);
    }
    const kind = raw['kind'];
    if (kind !== 'agent' && kind !== 'skill') {
        throw new ValidationError(`Invalid ${label}: entries[${index}].kind must be "agent" or "skill".`);
    }
    const rawTools = raw['tools'];
    if (!Array.isArray(rawTools) || !rawTools.every(isToolId)) {
        throw new ValidationError(`Invalid ${label}: entries[${index}].tools must be an array of valid tool IDs.`);
    }
    const generated = raw['generated'];
    if (typeof generated !== 'boolean') {
        throw new ValidationError(`Invalid ${label}: entries[${index}].generated must be boolean.`);
    }
    return {
        path: readNonEmptyStringProp(raw, 'path', `${label}.entries[${index}]`),
        sha256: readNonEmptyStringProp(raw, 'sha256', `${label}.entries[${index}]`),
        kind,
        name: readNonEmptyStringProp(raw, 'name', `${label}.entries[${index}]`),
        tools: [...rawTools],
        source: readNonEmptyStringProp(raw, 'source', `${label}.entries[${index}]`),
        generated,
    };
}
export function validateReceipt(raw, expectedSystem, expectedSchemaVersion, label = 'engineering-system-receipt.json') {
    if (!isRecord(raw)) {
        throw new ValidationError(`Invalid receipt at ${label}: expected JSON object.`);
    }
    if (raw['schemaVersion'] !== expectedSchemaVersion || raw['system'] !== expectedSystem) {
        throw new ValidationError(`Invalid or unsupported receipt at ${label}`);
    }
    const scope = raw['scope'];
    if (!isInstallScope(scope)) {
        throw new ValidationError(`Invalid receipt at ${label}: expected scope "project" or "global".`);
    }
    const rawTools = raw['tools'];
    if (!Array.isArray(rawTools) || !rawTools.every(isToolId)) {
        throw new ValidationError(`Invalid receipt at ${label}: expected valid "tools" array.`);
    }
    const rawEntries = raw['entries'];
    if (!Array.isArray(rawEntries)) {
        throw new ValidationError(`Invalid receipt at ${label}: expected "entries" array.`);
    }
    const sourceCommit = raw['sourceCommit'];
    if (sourceCommit !== null && sourceCommit !== undefined && typeof sourceCommit !== 'string') {
        throw new ValidationError(`Invalid receipt at ${label}: expected string or null for "sourceCommit".`);
    }
    return {
        schemaVersion: expectedSchemaVersion,
        system: expectedSystem,
        systemVersion: readNonEmptyStringProp(raw, 'systemVersion', label),
        sourceCommit: sourceCommit ?? null,
        installedAt: readNonEmptyStringProp(raw, 'installedAt', label),
        scope,
        tools: [...rawTools],
        entries: rawEntries.map((item, idx) => validateReceiptEntry(item, idx, label)),
    };
}
export function validateSnapshot(raw, expectedSystem, expectedSchemaVersion, label = 'snapshot.json') {
    if (!isRecord(raw)) {
        throw new ValidationError(`Invalid backup snapshot at ${label}: expected JSON object.`);
    }
    const schemaVersion = raw['schemaVersion'];
    if (schemaVersion !== expectedSchemaVersion) {
        throw new ValidationError(`Unsupported backup snapshot schemaVersion at ${label}.`);
    }
    const rawBackedUp = raw['backedUp'];
    if (!Array.isArray(rawBackedUp)) {
        throw new ValidationError(`Invalid backup snapshot at ${label}: expected "backedUp" array.`);
    }
    const backedUp = rawBackedUp.map((item, idx) => {
        if (!isRecord(item)) {
            throw new ValidationError(`Invalid backup snapshot at ${label}: backedUp[${idx}] must be an object.`);
        }
        return {
            path: readNonEmptyStringProp(item, 'path', `${label}.backedUp[${idx}]`),
            sha256: readNonEmptyStringProp(item, 'sha256', `${label}.backedUp[${idx}]`),
        };
    });
    const createdPaths = readStringArrayProp(raw, 'createdPaths', label);
    const rawPrev = raw['previousReceipt'];
    const previousReceipt = rawPrev === null || rawPrev === undefined
        ? null
        : validateReceipt(rawPrev, expectedSystem, expectedSchemaVersion, `${label}.previousReceipt`);
    return {
        schemaVersion: expectedSchemaVersion,
        snapshotId: readNonEmptyStringProp(raw, 'snapshotId', label),
        action: readNonEmptyStringProp(raw, 'action', label),
        createdAt: readNonEmptyStringProp(raw, 'createdAt', label),
        previousReceipt,
        backedUp,
        createdPaths,
    };
}
export function validateProjectCwnConfig(raw, label = '.cwn/config.json') {
    if (!isRecord(raw)) {
        throw new ValidationError(`Invalid ${label}: expected JSON object.`);
    }
    const arch = raw['architecture'];
    if (!isRecord(arch)) {
        throw new ValidationError(`Invalid ${label}: expected "architecture" object.`);
    }
    const maxLines = arch['maxLines'];
    if (typeof maxLines !== 'number' || !Number.isSafeInteger(maxLines) || maxLines <= 0) {
        throw new ValidationError(`Invalid ${label}: expected positive integer "architecture.maxLines".`);
    }
    const strictWarnings = arch['strictWarnings'];
    if (typeof strictWarnings !== 'boolean') {
        throw new ValidationError(`Invalid ${label}: expected boolean "architecture.strictWarnings".`);
    }
    return {
        schemaVersion: 1,
        system: readNonEmptyStringProp(raw, 'system', label),
        initializedWithVersion: readNonEmptyStringProp(raw, 'initializedWithVersion', label),
        projectName: readNonEmptyStringProp(raw, 'projectName', label),
        architecture: { maxLines, strictWarnings },
    };
}
export function validateTargetLock(raw) {
    if (!isRecord(raw))
        return null;
    if (typeof raw['target'] !== 'string' ||
        typeof raw['runId'] !== 'string' ||
        typeof raw['pid'] !== 'number' ||
        !Number.isInteger(raw['pid'])) {
        return null;
    }
    return {
        system: typeof raw['system'] === 'string' ? raw['system'] : 'codewithnabi-engineering-system',
        target: raw['target'],
        runId: raw['runId'],
        pid: raw['pid'],
        acquiredAtUtc: typeof raw['acquiredAtUtc'] === 'string' ? raw['acquiredAtUtc'] : '',
    };
}
export function validateDisposableMarker(raw) {
    if (!isRecord(raw))
        return null;
    if (raw['disposable'] !== true || typeof raw['runId'] !== 'string' || raw['runId'].length === 0) {
        return null;
    }
    return {
        system: typeof raw['system'] === 'string' ? raw['system'] : 'codewithnabi-engineering-system',
        runId: raw['runId'],
        disposable: true,
        ...(typeof raw['ownerPid'] === 'number' ? { ownerPid: raw['ownerPid'] } : {}),
        ...(typeof raw['target'] === 'string' ? { target: raw['target'] } : {}),
        ...(typeof raw['createdAtUtc'] === 'string' ? { createdAtUtc: raw['createdAtUtc'] } : {}),
    };
}
export function validateAppConfirmation(raw) {
    if (!isRecord(raw))
        return null;
    if (typeof raw['runId'] !== 'string' || typeof raw['resolvedDataDir'] !== 'string') {
        return null;
    }
    const isoMode = raw['isolationMode'];
    return {
        runId: raw['runId'],
        resolvedDataDir: raw['resolvedDataDir'],
        ...(typeof raw['dbPath'] === 'string' ? { dbPath: raw['dbPath'] } : {}),
        ...(isoMode === 'host' || isoMode === 'app_sandbox' ? { isolationMode: isoMode } : {}),
        ...(typeof raw['bundleId'] === 'string' ? { bundleId: raw['bundleId'] } : {}),
        ...(typeof raw['fixtureId'] === 'string' ? { fixtureId: raw['fixtureId'] } : {}),
        ...(typeof raw['virtualHardware'] === 'boolean' ? { virtualHardware: raw['virtualHardware'] } : {}),
    };
}
export function validatePackageVersion(raw, label = 'package.json') {
    if (!isRecord(raw)) {
        throw new ValidationError(`Invalid ${label}: expected JSON object.`);
    }
    return readNonEmptyStringProp(raw, 'version', label);
}
//# sourceMappingURL=validators.js.map