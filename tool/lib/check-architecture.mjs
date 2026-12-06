#!/usr/bin/env node
/**
 * tool/lib/check-architecture.mjs
 * High-speed, cross-platform Flutter 4-Layer Architecture & Safety Guardrail (v1.0.1).
 * Scans thousands of Dart files in milliseconds with zero external dependencies.
 *
 * Known static-analysis boundaries (do not overclaim):
 * - Direct import/export rules, line caps, banned dump folders, and banned API tokens
 *   are deterministic static checks on comment-stripped Dart source.
 * - `ref.mounted` detection is an executable-code HEURISTIC (strips comments and string
 *   literals so comments/strings cannot spoof compliance), NOT full AST control-flow
 *   analysis; confirm async lifecycle safety with controller disposal tests and review.
 * - Semantic concerns (SQLite migration correctness, PostgreSQL RLS, runtime timer
 *   disposal, credential storage policy) require specialist tests and review.
 */

import { realpathSync } from 'node:fs';
import { lstat, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BANNED_FOLDERS = new Set([
  'helpers',
  'utils',
  'misc',
  'stuff',
  'common',
  'shared',
  'widgets',
]);

const JOB_DIRS_TO_CHECK_DUMP = new Set(['controllers', 'components', 'local', 'remote']);

/**
 * Strips Dart line comments and block comments (supporting nested block comments)
 * while preserving string literals and newlines (so import/export statements keep
 * their path strings, while commented-out imports are ignored).
 */
export function stripDartComments(source) {
  let out = '';
  let i = 0;
  const len = source.length;

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    // Line comment
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && source[i] !== '\n') i += 1;
      continue;
    }

    // Block comment (Dart supports nested /* ... */)
    if (ch === '/' && next === '*') {
      let depth = 1;
      i += 2;
      while (i < len && depth > 0) {
        if (source[i] === '/' && source[i + 1] === '*') {
          depth += 1;
          i += 2;
        } else if (source[i] === '*' && source[i + 1] === '/') {
          depth -= 1;
          i += 2;
        } else {
          if (source[i] === '\n') out += '\n';
          i += 1;
        }
      }
      continue;
    }

    // Raw string literals: r"""...""", r'''...''', r"...", r'...'
    if (ch === 'r' && (next === '"' || next === "'")) {
      const quote = next;
      const isTriple = source[i + 2] === quote && source[i + 3] === quote;
      if (isTriple) {
        out += source.slice(i, i + 4);
        i += 4;
        while (i < len && !(source[i] === quote && source[i + 1] === quote && source[i + 2] === quote)) {
          out += source[i++];
        }
        if (i < len) {
          out += source.slice(i, i + 3);
          i += 3;
        }
      } else {
        out += source.slice(i, i + 2);
        i += 2;
        while (i < len && source[i] !== quote && source[i] !== '\n') {
          out += source[i++];
        }
        if (i < len) out += source[i++];
      }
      continue;
    }

    // Standard string literals: """...""", '''...''', "...", '...'
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const isTriple = source[i + 1] === quote && source[i + 2] === quote;
      if (isTriple) {
        out += source.slice(i, i + 3);
        i += 3;
        while (i < len && !(source[i] === quote && source[i + 1] === quote && source[i + 2] === quote)) {
          if (source[i] === '\\' && i + 1 < len) {
            out += source.slice(i, i + 2);
            i += 2;
          } else {
            out += source[i++];
          }
        }
        if (i < len) {
          out += source.slice(i, i + 3);
          i += 3;
        }
      } else {
        out += source[i++];
        while (i < len && source[i] !== quote && source[i] !== '\n') {
          if (source[i] === '\\' && i + 1 < len) {
            out += source.slice(i, i + 2);
            i += 2;
          } else {
            out += source[i++];
          }
        }
        if (i < len) out += source[i++];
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
 * (preserving newlines) so neither comments nor string literals can trigger or
 * spoof executable code checks like `ref.mounted`, `Future.delayed`, or `debugPrint`.
 */
export function stripDartCommentsAndStrings(source) {
  let out = '';
  let i = 0;
  const len = source.length;

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    // Line comment
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && source[i] !== '\n') i += 1;
      continue;
    }

    // Nested block comment
    if (ch === '/' && next === '*') {
      let depth = 1;
      i += 2;
      while (i < len && depth > 0) {
        if (source[i] === '/' && source[i + 1] === '*') {
          depth += 1;
          i += 2;
        } else if (source[i] === '*' && source[i + 1] === '/') {
          depth -= 1;
          i += 2;
        } else {
          if (source[i] === '\n') out += '\n';
          i += 1;
        }
      }
      continue;
    }

    // Raw string literals
    if (ch === 'r' && (next === '"' || next === "'")) {
      const quote = next;
      const isTriple = source[i + 2] === quote && source[i + 3] === quote;
      out += '""';
      if (isTriple) {
        i += 4;
        while (i < len && !(source[i] === quote && source[i + 1] === quote && source[i + 2] === quote)) {
          if (source[i] === '\n') out += '\n';
          i += 1;
        }
        if (i < len) i += 3;
      } else {
        i += 2;
        while (i < len && source[i] !== quote && source[i] !== '\n') i += 1;
        if (i < len && source[i] === quote) i += 1;
      }
      continue;
    }

    // Standard string literals
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const isTriple = source[i + 1] === quote && source[i + 2] === quote;
      out += '""';
      if (isTriple) {
        i += 3;
        while (i < len && !(source[i] === quote && source[i + 1] === quote && source[i + 2] === quote)) {
          if (source[i] === '\\' && i + 1 < len) {
            if (source[i + 1] === '\n') out += '\n';
            i += 2;
          } else {
            if (source[i] === '\n') out += '\n';
            i += 1;
          }
        }
        if (i < len) i += 3;
      } else {
        i += 1;
        while (i < len && source[i] !== quote && source[i] !== '\n') {
          if (source[i] === '\\' && i + 1 < len) {
            i += 2;
          } else {
            i += 1;
          }
        }
        if (i < len && source[i] === quote) i += 1;
      }
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

async function statOrNull(target) {
  try {
    return await lstat(target);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

function isHandWrittenDart(filename) {
  return (
    filename.endsWith('.dart') &&
    !filename.endsWith('.g.dart') &&
    !filename.endsWith('.freezed.dart')
  );
}

async function walkTree(rootDir, baseDir, outFiles, outDirs) {
  const st = await statOrNull(rootDir);
  if (!st || !st.isDirectory()) return;
  const entries = await readdir(rootDir, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isSymbolicLink()) continue;
    const abs = path.join(rootDir, entry.name);
    const rel = path.relative(baseDir, abs).split(path.sep).join('/');
    if (entry.isDirectory()) {
      outDirs.push({ abs, rel, name: entry.name });
      await walkTree(abs, baseDir, outFiles, outDirs);
    } else if (entry.isFile() && isHandWrittenDart(entry.name)) {
      outFiles.push({ abs, rel, name: entry.name });
    }
  }
}

async function directHandWrittenDartCount(dirAbs) {
  const st = await statOrNull(dirAbs);
  if (!st || !st.isDirectory()) return 0;
  const entries = await readdir(dirAbs, { withFileTypes: true });
  return entries.filter((e) => e.isFile() && isHandWrittenDart(e.name)).length;
}

function parseArgs(argv) {
  const opts = {
    root: '.',
    featuresDir: null,
    maxLines: null,
    compositionRoot: null,
    strictLayers: null,
    strictWarnings: false,
    singleFeature: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '--root') {
      opts.root = argv[++i];
    } else if (arg === '--features-dir') {
      opts.featuresDir = argv[++i];
    } else if (arg === '--max-lines') {
      opts.maxLines = Number(argv[++i]);
    } else if (arg === '--composition-root') {
      opts.compositionRoot = argv[++i];
    } else if (arg === '--strict-layers') {
      opts.strictLayers = true;
    } else if (arg === '--strict-warnings') {
      opts.strictWarnings = true;
    } else if (arg === '--feature') {
      opts.singleFeature = argv[++i];
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

async function loadProjectConfig(rootAbs) {
  const confPath = path.join(rootAbs, '.cwn-arch.conf');
  const st = await statOrNull(confPath);
  if (!st || !st.isFile()) return {};
  const conf = {};
  const raw = await readFile(confPath, 'utf8');
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf('=');
    if (idx === -1) continue;
    conf[trimmed.slice(0, idx).trim()] = trimmed.slice(idx + 1).trim();
  }
  return conf;
}

const IMPORT_DATA_RE = /^\s*(?:import|export)\s+['"][^'"]*\/data\//m;
const IMPORT_PRES_RE = /^\s*(?:import|export)\s+['"][^'"]*\/presentation\//m;
const PRESENTATION_INFRA_SDK_RE =
  /^\s*(?:import|export)\s+['"]package:(?:supabase_flutter|drift|drift_flutter|shared_preferences|flutter_secure_storage|sqflite|sqlite3|dio|shelf|shelf_router)\//m;
const DOMAIN_FORBIDDEN_RE =
  /^\s*(?:import|export)\s+['"](?:package:flutter\/|package:flutter_riverpod\/|package:riverpod|package:drift\/|package:drift_flutter\/|package:supabase_flutter\/|package:shared_preferences\/|dart:ui|[^'"]*(?:app_localizations|translations\.g\.dart))/m;
const BYPASS_RE = /(?:ServiceProvider|RepositoryProvider|serviceProvider|repositoryProvider)/;
const LEGACY_RIVERPOD_RE =
  /\b(?:AutoDisposeAsyncNotifier|AutoDisposeNotifier|StateProvider)\b|\.valueOrNull\b/;
const DEBUG_PRINT_RE = /\bdebugPrint\s*\(/;
const RAW_ERR_UI_RE = /ErrorMessageWidget\s*\([^)]*\.toString\(\)/;
const NOTIFIER_CLASS_RE = /\bextends\s+(?:AsyncNotifier|Notifier|_\$[A-Z][A-Za-z0-9_]*)\b/;
const ASYNC_GUARD_ASSIGN_RE = /\bstate\s*=\s*await\s+AsyncValue\.guard\b/;
const AWAIT_THEN_STATE_RE = /\bawait\b[\s\S]*?\bstate\s*=/;
const REF_MOUNTED_RE = /\bref\.mounted\b/;
const FUTURE_DELAYED_RE = /\bFuture\.delayed\s*\(/;

export async function checkArchitecture(rawOpts) {
  const rootAbs = path.resolve(rawOpts.root ?? '.');
  const conf = await loadProjectConfig(rootAbs);

  let cwnJsonConf = null;
  const cwnJsonPath = path.join(rootAbs, '.cwn', 'config.json');
  if (await statOrNull(cwnJsonPath)) {
    try {
      cwnJsonConf = JSON.parse(await readFile(cwnJsonPath, 'utf8'));
    } catch {
      cwnJsonConf = null;
    }
  }

  const maxLines =
    rawOpts.maxLines ??
    (conf.MAX_LINES ? Number(conf.MAX_LINES) : cwnJsonConf?.architecture?.maxLines ?? 230);
  const compositionRoot = rawOpts.compositionRoot ?? conf.COMPOSITION_ROOT ?? 'providers';
  const strictLayers = rawOpts.strictLayers ?? conf.STRICT_LAYERS === 'true';
  const strictWarnings = Boolean(rawOpts.strictWarnings ?? cwnJsonConf?.architecture?.strictWarnings);

  let featuresDir = rawOpts.featuresDir ?? conf.FEATURES_DIR ?? null;
  if (featuresDir) {
    featuresDir = String(featuresDir).replaceAll('\\', '/').replace(/\/+$/, '');
  }
  if (!featuresDir) {
    for (const candidate of ['lib/features', 'lib/src/feature', 'lib/src/features']) {
      const st = await statOrNull(path.join(rootAbs, candidate));
      if (st?.isDirectory()) {
        featuresDir = candidate;
        break;
      }
    }
  }

  const violations = [];
  const warnings = [];
  let featuresChecked = 0;

  // 1. Feature structural & boundary checks
  if (featuresDir) {
    const featRootAbs = path.join(rootAbs, featuresDir);
    const featRootStat = await statOrNull(featRootAbs);
    if (featRootStat?.isDirectory()) {
      let featureNames;
      if (rawOpts.singleFeature) {
        const singleSt = await statOrNull(path.join(featRootAbs, rawOpts.singleFeature));
        if (!singleSt?.isDirectory()) {
          throw new Error(`Unknown feature: ${rawOpts.singleFeature}`);
        }
        featureNames = [rawOpts.singleFeature];
      } else {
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
            const st = await statOrNull(path.join(featAbs, layer));
            if (!st?.isDirectory()) {
              violations.push(`${feat}: missing required layer ${layer}/`);
            }
          }
        }

        const featFiles = [];
        const featDirs = [];
        await walkTree(featAbs, rootAbs, featFiles, featDirs);

        // Banned dump folders & 4-file job-dir flat dumps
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

        // 4-file flat dump check on layer roots
        for (const layer of ['domain', 'data', 'application', 'presentation']) {
          const count = await directHandWrittenDartCount(path.join(featAbs, layer));
          if (count >= 4) {
            violations.push(`${feat}: flat dump (${count} hand-written files >= 4) in ${layer}/`);
          }
        }

        // Layer import/export boundary checks (comment-stripped so commented imports never false-positive)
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
            if (
              PRESENTATION_INFRA_SDK_RE.test(noComments) &&
              !rawText.includes('cwn-allow: presentation-sdk')
            ) {
              violations.push(
                `${feat}: presentation imports infrastructure SDK directly (route via application/domain/data): ${file.rel}`,
              );
            }
            if (
              !sub.includes('/controllers/') &&
              !sub.startsWith('controllers/') &&
              BYPASS_RE.test(codeOnly)
            ) {
              warnings.push(`${feat}: possible widget->service/repository bypass (review): ${file.rel}`);
            }
          } else if (layer === 'application') {
            const inCompositionRoot =
              sub.startsWith(`${compositionRoot}/`) || sub.includes(`/${compositionRoot}/`);
            if (!inCompositionRoot && IMPORT_DATA_RE.test(noComments)) {
              violations.push(
                `${feat}: application imports/exports data layer outside ${compositionRoot}/: ${file.rel}`,
              );
            }
            if (IMPORT_PRES_RE.test(noComments)) {
              violations.push(`${feat}: application imports/exports presentation layer: ${file.rel}`);
            }
          } else if (layer === 'domain') {
            if (DOMAIN_FORBIDDEN_RE.test(noComments)) {
              violations.push(
                `${feat}: domain purity violation (framework/SDK/l10n import): ${file.rel}`,
              );
            }
          } else if (layer === 'data') {
            if (IMPORT_PRES_RE.test(noComments)) {
              violations.push(`${feat}: data imports/exports presentation layer: ${file.rel}`);
            }
          }
        }
      }
    }
  }

  // 2. Line-cap & Riverpod / UI safety checks across lib/
  const libFiles = [];
  const libDirs = [];
  await walkTree(path.join(rootAbs, 'lib'), rootAbs, libFiles, libDirs);
  for (const file of libFiles) {
    const rawText = await readFile(file.abs, 'utf8');
    const codeOnly = stripDartCommentsAndStrings(rawText);
    const lineCount =
      rawText.length === 0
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

    // Heuristic warning: async state assignment in Notifier/AsyncNotifier without executable ref.mounted check
    // Comments and string literals are stripped so `// TODO: if (!ref.mounted) return;` cannot bypass this warning.
    const hasAsyncStateMutation =
      ASYNC_GUARD_ASSIGN_RE.test(codeOnly) ||
      (NOTIFIER_CLASS_RE.test(codeOnly) && AWAIT_THEN_STATE_RE.test(codeOnly));
    if (hasAsyncStateMutation && !REF_MOUNTED_RE.test(codeOnly)) {
      warnings.push(
        `heuristic: async state assignment without executable ref.mounted guard (verify control flow): ${file.rel}`,
      );
    }
  }

  // 3. Deterministic test checks across test/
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

function isDirectRun(metaUrl) {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(metaUrl));
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(metaUrl);
  }
}

if (isDirectRun(import.meta.url)) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help) {
      console.log(
        'Usage: check_architecture.sh [--root <dir>] [--features-dir <rel>] [--max-lines <N>] [--composition-root <dir>] [--strict-layers] [--strict-warnings] [--feature <name>]',
      );
      process.exit(0);
    }
    const res = await checkArchitecture(opts);
    for (const v of res.violations) console.log(`[VIOLATION] ${v}`);
    for (const w of res.warnings) console.log(`[WARNING]   ${w}`);
    console.log('----');
    console.log(
      `features checked: ${res.featuresChecked} | lib files: ${res.libFilesChecked} | test files: ${res.testFilesChecked} | max_lines: ${res.maxLines} | violations: ${res.violations.length} | warnings: ${res.warnings.length}`,
    );
    if (!res.ok) process.exitCode = 1;
  } catch (err) {
    console.error(`ERROR: ${err.message}`);
    process.exitCode = 2;
  }
}
