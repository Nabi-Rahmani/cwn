#!/usr/bin/env node
/**
 * bin/cwn.mjs
 * Unified cross-platform CLI entrypoint for CWN CLI (@codewithnabi/cwn).
 * Dispatches cleanly to existing verified tool/lib/*.mjs modules using process.execPath
 * (zero bash/shell dependency; safe with spaces, Unicode paths, non-admin installs, and npm global symlinks).
 */

import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BIN_DIR = path.dirname(fileURLToPath(import.meta.url));
export const PACKAGE_ROOT = path.resolve(BIN_DIR, '..');

function readPackageVersion() {
  try {
    const pkg = JSON.parse(readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'));
    return pkg.version;
  } catch {
    return readFileSync(path.join(PACKAGE_ROOT, 'VERSION'), 'utf8').trim();
  }
}

function renderHelp(version) {
  return [
    `CWN CLI v${version} — AI-assisted Flutter & Dart engineering infrastructure`,
    '',
    'Usage: cwn <command> [options]',
    '',
    'Setup & Lifecycle Commands:',
    '  install     Install CWN agents, skills, standards & templates (--tool all|claude,codex,opencode,gemini --scope project|global)',
    '  update      Update managed CWN files with automatic backup snapshot (--tool ... --scope project|global)',
    '  doctor      Verify installation SHA-256 health, version drift, broken symlinks & optional ACT coexistence',
    '  init        Initialize project AGENTS.md, docs/project-context.md & .cwn/config.json safely',
    '  rollback    Restore latest or named backup snapshot (--snapshot <id> --scope project|global)',
    '  uninstall   Safely remove unchanged managed files while preserving user & ACT files',
    '',
    'Engineering & Verification Commands:',
    '  check       Enforce 4-layer Clean Architecture, domain purity, line caps & Riverpod 3 safety',
    '  runtime     Run isolated Flutter/Maestro runtime verification with screenshots, video & SQLite checks',
    '  perf        Run profile/release performance benchmarks (startup, ui-profile, leaks, sqlite, size, postgres, compare)',
    '  review      Run risk-based automated review & evidence-based quality gates (local reports only)',
    '',
    'General Options:',
    '  -h, --help     Show help (use "cwn <command> --help" for command options)',
    '  -v, --version  Show installed CWN CLI version',
    '',
    'Quick Start:',
    '  cwn install --tool all --scope global --dry-run',
    '  cwn install --tool all --scope global',
    '  cwn doctor --scope global',
    '  cwn init --root .',
    '  cwn check --root .',
    '',
  ].join('\n');
}

const ROUTES = {
  install: { script: 'tool/lib/cli.mjs', prependCommand: true },
  update: { script: 'tool/lib/cli.mjs', prependCommand: true },
  doctor: { script: 'tool/lib/cli.mjs', prependCommand: true },
  rollback: { script: 'tool/lib/cli.mjs', prependCommand: true },
  uninstall: { script: 'tool/lib/cli.mjs', prependCommand: true },
  init: { script: 'tool/lib/project-init.mjs', prependCommand: false },
  check: { script: 'tool/lib/check-architecture.mjs', prependCommand: false },
  runtime: { script: 'tool/lib/runtime-runner.mjs', prependCommand: false },
  perf: { script: 'tool/lib/perf-runner.mjs', prependCommand: false },
  review: { script: 'tool/lib/review-gate.mjs', prependCommand: false },
};

export function runCwnCli(argv = process.argv.slice(2)) {
  const version = readPackageVersion();
  const [cmd, ...rest] = argv;

  if (!cmd || cmd === '-h' || cmd === '--help') {
    process.stdout.write(renderHelp(version));
    return 0;
  }

  if (cmd === '-v' || cmd === '--version' || cmd === 'version') {
    process.stdout.write(`${version}\n`);
    return 0;
  }

  if (cmd === 'help') {
    const sub = rest[0];
    if (!sub) {
      process.stdout.write(renderHelp(version));
      return 0;
    }
    if (!ROUTES[sub]) {
      process.stderr.write(`ERROR: Unknown command "${sub}". Run "cwn --help" to see supported commands.\n`);
      return 1;
    }
    return runCwnCli([sub, '--help']);
  }

  const route = ROUTES[cmd];
  if (!route) {
    process.stderr.write(`ERROR: Unknown command "${cmd}". Run "cwn --help" to see supported commands.\n`);
    return 1;
  }

  const scriptAbs = path.join(PACKAGE_ROOT, route.script);
  const childArgs = route.prependCommand ? [scriptAbs, cmd, ...rest] : [scriptAbs, ...rest];
  const res = spawnSync(process.execPath, childArgs, {
    stdio: 'inherit',
    env: process.env,
  });

  if (res.error) {
    process.stderr.write(`ERROR: Failed to invoke "${cmd}": ${res.error.message}\n`);
    return 1;
  }
  return res.status ?? 1;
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
  process.exitCode = runCwnCli(process.argv.slice(2));
}
