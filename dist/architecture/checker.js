#!/usr/bin/env node
/**
 * High-speed, cross-platform Flutter 4-Layer Architecture & Safety Guardrail.
 * Scans thousands of Dart files in milliseconds with zero external dependencies.
 */
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { ValidationError, getErrorMessage } from '../core/errors.js';
import { isDirectRun, lstatOrNull } from '../core/fs-utils.js';
import { parseJsonText, parsePositiveIntFlag, requireFlagValue, validateProjectCwnConfig, } from '../core/validators.js';
const BANNED_FOLDERS = new Set([
    'helpers',
    'utils',
    'misc',
    'stuff',
    'common',
    'shared',
    'widgets',
]);
const JOB_DIRS_TO_CHECK_DUMP = new Set([
    'controllers',
    'components',
    'local',
    'remote',
]);
/**
 * Strips Dart line comments and block comments (supporting nested block comments)
 * while preserving string literals and newlines.
 */
export function stripDartComments(source) {
    let out = '';
    let i = 0;
    const len = source.length;
    while (i < len) {
        const ch = source.charAt(i);
        const next = source.charAt(i + 1);
        if (ch === '/' && next === '/') {
            i += 2;
            while (i < len && source.charAt(i) !== '\n')
                i += 1;
            continue;
        }
        if (ch === '/' && next === '*') {
            let depth = 1;
            i += 2;
            while (i < len && depth > 0) {
                if (source.charAt(i) === '/' && source.charAt(i + 1) === '*') {
                    depth += 1;
                    i += 2;
                }
                else if (source.charAt(i) === '*' && source.charAt(i + 1) === '/') {
                    depth -= 1;
                    i += 2;
                }
                else {
                    if (source.charAt(i) === '\n')
                        out += '\n';
                    i += 1;
                }
            }
            continue;
        }
        if (ch === 'r' && (next === '"' || next === "'")) {
            const quote = next;
            const isTriple = source.charAt(i + 2) === quote && source.charAt(i + 3) === quote;
            if (isTriple) {
                out += source.slice(i, i + 4);
                i += 4;
                while (i < len &&
                    !(source.charAt(i) === quote &&
                        source.charAt(i + 1) === quote &&
                        source.charAt(i + 2) === quote)) {
                    out += source.charAt(i);
                    i += 1;
                }
                if (i < len) {
                    out += source.slice(i, i + 3);
                    i += 3;
                }
            }
            else {
                out += source.slice(i, i + 2);
                i += 2;
                while (i < len && source.charAt(i) !== quote && source.charAt(i) !== '\n') {
                    out += source.charAt(i);
                    i += 1;
                }
                if (i < len) {
                    out += source.charAt(i);
                    i += 1;
                }
            }
            continue;
        }
        if (ch === '"' || ch === "'") {
            const quote = ch;
            const isTriple = source.charAt(i + 1) === quote && source.charAt(i + 2) === quote;
            if (isTriple) {
                out += source.slice(i, i + 3);
                i += 3;
                while (i < len &&
                    !(source.charAt(i) === quote &&
                        source.charAt(i + 1) === quote &&
                        source.charAt(i + 2) === quote)) {
                    if (source.charAt(i) === '\\' && i + 1 < len) {
                        out += source.slice(i, i + 2);
                        i += 2;
                    }
                    else {
                        out += source.charAt(i);
                        i += 1;
                    }
                }
                if (i < len) {
                    out += source.slice(i, i + 3);
                    i += 3;
                }
            }
            else {
                out += source.charAt(i);
                i += 1;
                while (i < len && source.charAt(i) !== quote && source.charAt(i) !== '\n') {
                    if (source.charAt(i) === '\\' && i + 1 < len) {
                        out += source.slice(i, i + 2);
                        i += 2;
                    }
                    else {
                        out += source.charAt(i);
                        i += 1;
                    }
                }
                if (i < len) {
                    out += source.charAt(i);
                    i += 1;
                }
            }
            continue;
        }
        out += ch;
        i += 1;
    }
    return out;
}
/**
 * Strips Dart comments AND replaces string literal contents with empty quotes
 * (preserving newlines) so neither comments nor string literals can spoof checks.
 */
export function stripDartCommentsAndStrings(source) {
    let out = '';
    let i = 0;
    const len = source.length;
    while (i < len) {
        const ch = source.charAt(i);
        const next = source.charAt(i + 1);
        if (ch === '/' && next === '/') {
            i += 2;
            while (i < len && source.charAt(i) !== '\n')
                i += 1;
            continue;
        }
        if (ch === '/' && next === '*') {
            let depth = 1;
            i += 2;
            while (i < len && depth > 0) {
                if (source.charAt(i) === '/' && source.charAt(i + 1) === '*') {
                    depth += 1;
                    i += 2;
                }
                else if (source.charAt(i) === '*' && source.charAt(i + 1) === '/') {
                    depth -= 1;
                    i += 2;
                }
                else {
                    if (source.charAt(i) === '\n')
                        out += '\n';
                    i += 1;
                }
            }
            continue;
        }
        if (ch === 'r' && (next === '"' || next === "'")) {
            const quote = next;
            const isTriple = source.charAt(i + 2) === quote && source.charAt(i + 3) === quote;
            out += '""';
            if (isTriple) {
                i += 4;
                while (i < len &&
                    !(source.charAt(i) === quote &&
                        source.charAt(i + 1) === quote &&
                        source.charAt(i + 2) === quote)) {
                    if (source.charAt(i) === '\n')
                        out += '\n';
                    i += 1;
                }
                if (i < len)
                    i += 3;
            }
            else {
                i += 2;
                while (i < len && source.charAt(i) !== quote && source.charAt(i) !== '\n')
                    i += 1;
                if (i < len && source.charAt(i) === quote)
                    i += 1;
            }
            continue;
        }
        if (ch === '"' || ch === "'") {
            const quote = ch;
            const isTriple = source.charAt(i + 1) === quote && source.charAt(i + 2) === quote;
            out += '""';
            if (isTriple) {
                i += 3;
                while (i < len &&
                    !(source.charAt(i) === quote &&
                        source.charAt(i + 1) === quote &&
                        source.charAt(i + 2) === quote)) {
                    if (source.charAt(i) === '\\' && i + 1 < len) {
                        if (source.charAt(i + 1) === '\n')
                            out += '\n';
                        i += 2;
                    }
                    else {
                        if (source.charAt(i) === '\n')
                            out += '\n';
                        i += 1;
                    }
                }
                if (i < len)
                    i += 3;
            }
            else {
                i += 1;
                while (i < len && source.charAt(i) !== quote && source.charAt(i) !== '\n') {
                    if (source.charAt(i) === '\\' && i + 1 < len) {
                        i += 2;
                    }
                    else {
                        i += 1;
                    }
                }
                if (i < len && source.charAt(i) === quote)
                    i += 1;
            }
            continue;
        }
        out += ch;
        i += 1;
    }
    return out;
}
function isHandWrittenDart(filename) {
    return (filename.endsWith('.dart') &&
        !filename.endsWith('.g.dart') &&
        !filename.endsWith('.freezed.dart'));
}
async function walkTree(rootDir, baseDir, outFiles, outDirs) {
    const st = await lstatOrNull(rootDir);
    if (!st || !st.isDirectory())
        return;
    const entries = await readdir(rootDir, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (entry.isSymbolicLink())
            continue;
        const abs = path.join(rootDir, entry.name);
        const rel = path.relative(baseDir, abs).split(path.sep).join('/');
        if (entry.isDirectory()) {
            outDirs.push({ abs, rel, name: entry.name });
            await walkTree(abs, baseDir, outFiles, outDirs);
        }
        else if (entry.isFile() && isHandWrittenDart(entry.name)) {
            outFiles.push({ abs, rel, name: entry.name });
        }
    }
}
async function directHandWrittenDartCount(dirAbs) {
    const st = await lstatOrNull(dirAbs);
    if (!st || !st.isDirectory())
        return 0;
    const entries = await readdir(dirAbs, { withFileTypes: true });
    return entries.filter((e) => e.isFile() && isHandWrittenDart(e.name)).length;
}
function parseArchArgs(argv) {
    let root = '.';
    let featuresDir = null;
    let maxLines = null;
    let compositionRoot = null;
    let strictLayers = null;
    let strictWarnings = false;
    let singleFeature = null;
    let help = false;
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === undefined)
            continue;
        if (arg === '-h' || arg === '--help') {
            help = true;
        }
        else if (arg === '--root') {
            root = requireFlagValue(argv, i, arg);
            i += 1;
        }
        else if (arg === '--features-dir') {
            featuresDir = requireFlagValue(argv, i, arg);
            i += 1;
        }
        else if (arg === '--max-lines') {
            maxLines = parsePositiveIntFlag(requireFlagValue(argv, i, arg), arg);
            i += 1;
        }
        else if (arg === '--composition-root') {
            compositionRoot = requireFlagValue(argv, i, arg);
            i += 1;
        }
        else if (arg === '--strict-layers') {
            strictLayers = true;
        }
        else if (arg === '--strict-warnings') {
            strictWarnings = true;
        }
        else if (arg === '--feature') {
            singleFeature = requireFlagValue(argv, i, arg);
            i += 1;
        }
        else {
            throw new ValidationError(`Unknown argument: ${arg}`, 'INVALID_CLI_ARGUMENT');
        }
    }
    return {
        help,
        opts: {
            root,
            featuresDir,
            maxLines,
            compositionRoot,
            strictLayers,
            strictWarnings,
            singleFeature,
        },
    };
}
async function loadProjectConfig(rootAbs) {
    const confPath = path.join(rootAbs, '.cwn-arch.conf');
    const st = await lstatOrNull(confPath);
    if (!st || !st.isFile())
        return {};
    const conf = {};
    const raw = await readFile(confPath, 'utf8');
    for (const line of raw.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#'))
            continue;
        const idx = trimmed.indexOf('=');
        if (idx === -1)
            continue;
        conf[trimmed.slice(0, idx).trim()] = trimmed.slice(idx + 1).trim();
    }
    return conf;
}
const IMPORT_DATA_RE = /^\s*(?:import|export)\s+['"][^'"]*\/data\//m;
const IMPORT_PRES_RE = /^\s*(?:import|export)\s+['"][^'"]*\/presentation\//m;
const PRESENTATION_INFRA_SDK_RE = /^\s*(?:import|export)\s+['"]package:(?:supabase_flutter|drift|drift_flutter|shared_preferences|flutter_secure_storage|sqflite|sqlite3|dio|shelf|shelf_router)\//m;
const DOMAIN_FORBIDDEN_RE = /^\s*(?:import|export)\s+['"](?:package:flutter\/|package:flutter_riverpod\/|package:riverpod|package:drift\/|package:drift_flutter\/|package:supabase_flutter\/|package:shared_preferences\/|dart:ui|[^'"]*(?:app_localizations|translations\.g\.dart))/m;
const BYPASS_RE = /(?:ServiceProvider|RepositoryProvider|serviceProvider|repositoryProvider)/;
const LEGACY_RIVERPOD_RE = /\b(?:AutoDisposeAsyncNotifier|AutoDisposeNotifier|StateProvider)\b|\.valueOrNull\b/;
const DEBUG_PRINT_RE = /\bdebugPrint\s*\(/;
const RAW_ERR_UI_RE = /ErrorMessageWidget\s*\([^)]*\.toString\(\)/;
const NOTIFIER_CLASS_RE = /\bextends\s+(?:AsyncNotifier|Notifier|_\$[A-Z][A-Za-z0-9_]*)\b/;
const ASYNC_GUARD_ASSIGN_RE = /\bstate\s*=\s*await\s+AsyncValue\.guard\b/;
const AWAIT_THEN_STATE_RE = /\bawait\b[\s\S]*?\bstate\s*=/;
const REF_MOUNTED_RE = /\bref\.mounted\b/;
const FUTURE_DELAYED_RE = /\bFuture\.delayed\s*\(/;
export async function checkArchitecture(rawOpts = {}) {
    const rootAbs = path.resolve(rawOpts.root ?? '.');
    const conf = await loadProjectConfig(rootAbs);
    let cwnJsonConf = null;
    const cwnJsonPath = path.join(rootAbs, '.cwn', 'config.json');
    if (await lstatOrNull(cwnJsonPath)) {
        try {
            const parsed = parseJsonText(await readFile(cwnJsonPath, 'utf8'), cwnJsonPath);
            cwnJsonConf = validateProjectCwnConfig(parsed, cwnJsonPath);
        }
        catch {
            cwnJsonConf = null;
        }
    }
    let confMaxLines = null;
    if (conf['MAX_LINES'] !== undefined) {
        confMaxLines = parsePositiveIntFlag(conf['MAX_LINES'], 'MAX_LINES (.cwn-arch.conf)');
    }
    const maxLines = rawOpts.maxLines ?? confMaxLines ?? cwnJsonConf?.architecture.maxLines ?? 230;
    if (!Number.isSafeInteger(maxLines) || maxLines <= 0) {
        throw new ValidationError(`Invalid maxLines: expected a positive integer, got ${String(maxLines)}.`, 'INVALID_CLI_ARGUMENT');
    }
    const compositionRoot = rawOpts.compositionRoot ?? conf['COMPOSITION_ROOT'] ?? 'providers';
    const strictLayers = rawOpts.strictLayers ?? conf['STRICT_LAYERS'] === 'true';
    const strictWarnings = Boolean(rawOpts.strictWarnings ?? cwnJsonConf?.architecture.strictWarnings ?? false);
    let featuresDir = rawOpts.featuresDir ?? conf['FEATURES_DIR'] ?? null;
    if (featuresDir) {
        featuresDir = String(featuresDir).replaceAll('\\', '/').replace(/\/+$/, '');
    }
    if (!featuresDir) {
        for (const candidate of ['lib/features', 'lib/src/feature', 'lib/src/features']) {
            const st = await lstatOrNull(path.join(rootAbs, candidate));
            if (st?.isDirectory()) {
                featuresDir = candidate;
                break;
            }
        }
    }
    const violations = [];
    const warnings = [];
    let featuresChecked = 0;
    if (featuresDir) {
        const featRootAbs = path.join(rootAbs, featuresDir);
        const featRootStat = await lstatOrNull(featRootAbs);
        if (featRootStat?.isDirectory()) {
            let featureNames;
            if (rawOpts.singleFeature) {
                const singleSt = await lstatOrNull(path.join(featRootAbs, rawOpts.singleFeature));
                if (!singleSt?.isDirectory()) {
                    throw new Error(`Unknown feature: ${rawOpts.singleFeature}`);
                }
                featureNames = [rawOpts.singleFeature];
            }
            else {
                const entries = await readdir(featRootAbs, { withFileTypes: true });
                featureNames = entries
                    .filter((e) => e.isDirectory())
                    .map((e) => e.name)
                    .sort();
            }
            for (const feat of featureNames) {
                const featAbs = path.join(featRootAbs, feat);
                featuresChecked += 1;
                if (strictLayers) {
                    for (const layer of ['domain', 'data', 'application', 'presentation']) {
                        const st = await lstatOrNull(path.join(featAbs, layer));
                        if (!st?.isDirectory()) {
                            violations.push(`${feat}: missing required layer ${layer}/`);
                        }
                    }
                }
                const featFiles = [];
                const featDirs = [];
                await walkTree(featAbs, rootAbs, featFiles, featDirs);
                for (const dir of featDirs) {
                    if (BANNED_FOLDERS.has(dir.name)) {
                        violations.push(`${feat}: banned dump folder name: ${dir.rel}`);
                    }
                    if (JOB_DIRS_TO_CHECK_DUMP.has(dir.name)) {
                        const count = await directHandWrittenDartCount(dir.abs);
                        if (count >= 4) {
                            violations.push(`${feat}: flat dump (${count} hand-written files >= 4) in ${dir.rel}`);
                        }
                    }
                }
                for (const layer of ['domain', 'data', 'application', 'presentation']) {
                    const count = await directHandWrittenDartCount(path.join(featAbs, layer));
                    if (count >= 4) {
                        violations.push(`${feat}: flat dump (${count} hand-written files >= 4) in ${layer}/`);
                    }
                }
                const featRelPrefix = `${featuresDir}/${feat}/`;
                for (const file of featFiles) {
                    const sub = file.rel.slice(featRelPrefix.length);
                    const layer = sub.split('/')[0];
                    const rawText = await readFile(file.abs, 'utf8');
                    const noComments = stripDartComments(rawText);
                    const codeOnly = stripDartCommentsAndStrings(rawText);
                    if (layer === 'presentation') {
                        if (IMPORT_DATA_RE.test(noComments)) {
                            violations.push(`${feat}: presentation imports/exports data layer: ${file.rel}`);
                        }
                        if (PRESENTATION_INFRA_SDK_RE.test(noComments) &&
                            !rawText.includes('cwn-allow: presentation-sdk')) {
                            violations.push(`${feat}: presentation imports infrastructure SDK directly (route via application/domain/data): ${file.rel}`);
                        }
                        if (!sub.includes('/controllers/') &&
                            !sub.startsWith('controllers/') &&
                            BYPASS_RE.test(codeOnly)) {
                            warnings.push(`${feat}: possible widget->service/repository bypass (review): ${file.rel}`);
                        }
                    }
                    else if (layer === 'application') {
                        const inCompositionRoot = sub.startsWith(`${compositionRoot}/`) || sub.includes(`/${compositionRoot}/`);
                        if (!inCompositionRoot && IMPORT_DATA_RE.test(noComments)) {
                            violations.push(`${feat}: application imports/exports data layer outside ${compositionRoot}/: ${file.rel}`);
                        }
                        if (IMPORT_PRES_RE.test(noComments)) {
                            violations.push(`${feat}: application imports/exports presentation layer: ${file.rel}`);
                        }
                    }
                    else if (layer === 'domain') {
                        if (DOMAIN_FORBIDDEN_RE.test(noComments)) {
                            violations.push(`${feat}: domain purity violation (framework/SDK/l10n import): ${file.rel}`);
                        }
                    }
                    else if (layer === 'data') {
                        if (IMPORT_PRES_RE.test(noComments)) {
                            violations.push(`${feat}: data imports/exports presentation layer: ${file.rel}`);
                        }
                    }
                }
            }
        }
    }
    const libFiles = [];
    const libDirs = [];
    await walkTree(path.join(rootAbs, 'lib'), rootAbs, libFiles, libDirs);
    for (const file of libFiles) {
        const rawText = await readFile(file.abs, 'utf8');
        const codeOnly = stripDartCommentsAndStrings(rawText);
        const lineCount = rawText.length === 0
            ? 0
            : rawText.endsWith('\n')
                ? rawText.split('\n').length - 1
                : rawText.split('\n').length;
        if (lineCount > maxLines) {
            violations.push(`file exceeds ${maxLines} lines (${lineCount}): ${file.rel}`);
        }
        if (LEGACY_RIVERPOD_RE.test(codeOnly) && !rawText.includes('cwn-allow: legacy-riverpod')) {
            violations.push(`removed/legacy Riverpod 2 API detected in ${file.rel}`);
        }
        if (DEBUG_PRINT_RE.test(codeOnly) && !rawText.includes('cwn-allow: debug-print')) {
            violations.push(`debugPrint() in production code (use dart:developer log): ${file.rel}`);
        }
        if (RAW_ERR_UI_RE.test(codeOnly)) {
            violations.push(`raw exception .toString() rendered in UI widget: ${file.rel}`);
        }
        const hasAsyncStateMutation = ASYNC_GUARD_ASSIGN_RE.test(codeOnly) ||
            (NOTIFIER_CLASS_RE.test(codeOnly) && AWAIT_THEN_STATE_RE.test(codeOnly));
        if (hasAsyncStateMutation && !REF_MOUNTED_RE.test(codeOnly)) {
            warnings.push(`heuristic: async state assignment without executable ref.mounted guard (verify control flow): ${file.rel}`);
        }
    }
    const testFiles = [];
    const testDirs = [];
    await walkTree(path.join(rootAbs, 'test'), rootAbs, testFiles, testDirs);
    for (const file of testFiles) {
        const rawText = await readFile(file.abs, 'utf8');
        const codeOnly = stripDartCommentsAndStrings(rawText);
        if (FUTURE_DELAYED_RE.test(codeOnly) && !rawText.includes('cwn-allow: future-delayed')) {
            violations.push(`flaky Future.delayed() in test (use fakeAsync/FakeClock): ${file.rel}`);
        }
    }
    const failed = violations.length > 0 || (strictWarnings && warnings.length > 0);
    return {
        ok: !failed,
        featuresChecked,
        libFilesChecked: libFiles.length,
        testFilesChecked: testFiles.length,
        maxLines,
        violations,
        warnings,
    };
}
export async function runCheckArchitectureCli(argv) {
    try {
        const parsed = parseArchArgs(argv);
        if (parsed.help) {
            console.log('Usage: check_architecture.sh [--root <dir>] [--features-dir <rel>] [--max-lines <N>] [--composition-root <dir>] [--strict-layers] [--strict-warnings] [--feature <name>]');
            return 0;
        }
        const res = await checkArchitecture(parsed.opts);
        for (const v of res.violations)
            console.log(`[VIOLATION] ${v}`);
        for (const w of res.warnings)
            console.log(`[WARNING]   ${w}`);
        console.log('----');
        console.log(`features checked: ${res.featuresChecked} | lib files: ${res.libFilesChecked} | test files: ${res.testFilesChecked} | max_lines: ${res.maxLines} | violations: ${res.violations.length} | warnings: ${res.warnings.length}`);
        return res.ok ? 0 : 1;
    }
    catch (err) {
        console.error(`ERROR: ${getErrorMessage(err)}`);
        return 2;
    }
}
if (isDirectRun(import.meta.url)) {
    const code = await runCheckArchitectureCli(process.argv.slice(2));
    if (code !== 0)
        process.exitCode = code;
}
//# sourceMappingURL=checker.js.map