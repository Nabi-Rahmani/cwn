#!/usr/bin/env node
/**
 * Unified cross-platform CLI entrypoint for CWN CLI (@codewithnabi/cwn).
 * Dispatches in-process via lazy dynamic imports using a prototype-safe command registry.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { CliCommandName } from '../core/contracts.js';
import { getErrorMessage } from '../core/errors.js';
import { isDirectRun, resolvePackageRoot } from '../core/fs-utils.js';
import { parseJsonText, validatePackageVersion } from '../core/validators.js';

export const PACKAGE_ROOT = resolvePackageRoot(import.meta.url);

function readPackageVersion(): string {
  try {
    const pkgPath = path.join(PACKAGE_ROOT, 'package.json');
    return validatePackageVersion(parseJsonText(readFileSync(pkgPath, 'utf8'), pkgPath), pkgPath);
  } catch {
    return readFileSync(path.join(PACKAGE_ROOT, 'VERSION'), 'utf8').trim();
  }
}

function renderHelp(version: string): string {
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

type CommandHandler = (rest: readonly string[]) => Promise<number>;

const COMMAND_HANDLERS: Readonly<Record<CliCommandName, CommandHandler>> = {
  install: async (rest) => (await import('../installer/engine.js')).runInstallerCli(['install', ...rest]),
  update: async (rest) => (await import('../installer/engine.js')).runInstallerCli(['update', ...rest]),
  doctor: async (rest) => (await import('../installer/engine.js')).runInstallerCli(['doctor', ...rest]),
  rollback: async (rest) => (await import('../installer/engine.js')).runInstallerCli(['rollback', ...rest]),
  uninstall: async (rest) => (await import('../installer/engine.js')).runInstallerCli(['uninstall', ...rest]),
  list: async (rest) => (await import('../installer/engine.js')).runInstallerCli(['list', ...rest]),
  init: async (rest) => (await import('../installer/project-init.js')).runProjectInitCli(rest),
  check: async (rest) => (await import('../architecture/checker.js')).runCheckArchitectureCli(rest),
  runtime: async (rest) => (await import('../runtime/runner.js')).runRuntimeCli(rest),
  perf: async (rest) => (await import('../perf/runner.js')).runPerfCli(rest),
  review: async (rest) => (await import('../review/gate.js')).runReviewGateCli(rest),
};

const COMMAND_REGISTRY: ReadonlyMap<string, CommandHandler> = new Map(Object.entries(COMMAND_HANDLERS));

function lookupCommand(name: string): CommandHandler | undefined {
  return COMMAND_REGISTRY.get(name);
}

export async function runCwnCli(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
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
    if (!lookupCommand(sub)) {
      process.stderr.write(`ERROR: Unknown command "${sub}". Run "cwn --help" to see supported commands.\n`);
      return 1;
    }
    return runCwnCli([sub, '--help']);
  }

  const handler = lookupCommand(cmd);
  if (!handler) {
    process.stderr.write(`ERROR: Unknown command "${cmd}". Run "cwn --help" to see supported commands.\n`);
    return 1;
  }

  try {
    return await handler(rest);
  } catch (err: unknown) {
    process.stderr.write(`ERROR: Failed to invoke "${cmd}": ${getErrorMessage(err)}\n`);
    return 1;
  }
}

if (isDirectRun(import.meta.url)) {
  const code = await runCwnCli(process.argv.slice(2));
  if (code !== 0) process.exitCode = code;
}
