#!/usr/bin/env node
/**
 * tool/lib/project-init.mjs
 * Safe, conflict-aware Flutter/Dart project initializer (`cwn init`).
 * Scaffolds AGENTS.md, docs/project-context.md, and .cwn/config.json from canonical templates.
 * Never overwrites existing user files unless --force is explicitly passed.
 */

import { existsSync, realpathSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT, runInstall } from './cli.mjs';

function detectProjectName(projectRoot) {
  return path.basename(path.resolve(projectRoot)) || 'my-flutter-app';
}

export async function runProjectInit(rawOpts = {}) {
  const projectRoot = path.resolve(rawOpts.projectRoot ?? process.cwd());
  const sourceRoot = path.resolve(rawOpts.sourceRoot ?? REPO_ROOT);
  const projectName = rawOpts.projectName?.trim() || detectProjectName(projectRoot);
  const maxLines = Number(rawOpts.maxLines ?? 200);
  const dryRun = Boolean(rawOpts.dryRun);
  const force = Boolean(rawOpts.force);

  const version = (await readFile(path.join(sourceRoot, 'VERSION'), 'utf8')).trim();
  const agentsTemplate = await readFile(path.join(sourceRoot, 'templates', 'project-agents-md.md'), 'utf8');
  const contextTemplate = await readFile(path.join(sourceRoot, 'templates', 'project-context.md'), 'utf8');

  const configContent = `${JSON.stringify(
    {
      schemaVersion: 1,
      system: 'codewithnabi-engineering-system',
      initializedWithVersion: version,
      projectName,
      architecture: {
        maxLines,
        strictWarnings: false,
      },
    },
    null,
    2,
  )}\n`;

  const plannedFiles = [
    {
      relPath: 'AGENTS.md',
      content: agentsTemplate.replaceAll('<Project Name>', projectName),
    },
    {
      relPath: 'docs/project-context.md',
      content: contextTemplate.replaceAll('<Project Name>', projectName),
    },
    {
      relPath: '.cwn/config.json',
      content: configContent,
    },
  ];

  const created = [];
  const overwritten = [];
  const skippedExisting = [];

  for (const file of plannedFiles) {
    const abs = path.join(projectRoot, file.relPath);
    const exists = existsSync(abs);
    if (exists && !force) {
      skippedExisting.push(file.relPath);
      continue;
    }
    if (!dryRun) {
      await mkdir(path.dirname(abs), { recursive: true });
      await writeFile(abs, file.content, 'utf8');
    }
    if (exists) overwritten.push(file.relPath);
    else created.push(file.relPath);
  }

  let installResult = null;
  if (rawOpts.install) {
    const tools = rawOpts.tools?.length ? rawOpts.tools : ['all'];
    installResult = await runInstall({
      sourceRoot,
      scope: 'project',
      projectRoot,
      homeDir: rawOpts.homeDir ?? os.homedir(),
      tools,
      dryRun,
    });
  }

  return {
    ok: true,
    dryRun,
    version,
    projectRoot,
    projectName,
    created,
    overwritten,
    skippedExisting,
    installResult,
  };
}

function parseArgs(argv) {
  const opts = { json: false, dryRun: false, force: false, install: false, tools: [] };
  const next = (flag, idx) => {
    if (idx + 1 >= argv.length) throw new Error(`Missing value for ${flag}`);
    return argv[idx + 1];
  };
  for (let i = 0; i < argv.length; i += 1) {
    const t = argv[i];
    if (t === '-h' || t === '--help') return { help: true };
    if (t === '--root') opts.projectRoot = next(t, i++);
    else if (t === '--home') opts.homeDir = next(t, i++);
    else if (t === '--project-name') opts.projectName = next(t, i++);
    else if (t === '--max-lines') opts.maxLines = Number(next(t, i++));
    else if (t === '--tool') opts.tools.push(...next(t, i++).split(',').filter(Boolean));
    else if (t === '--install') opts.install = true;
    else if (t === '--dry-run') opts.dryRun = true;
    else if (t === '--force') opts.force = true;
    else if (t === '--json') opts.json = true;
    else throw new Error(`Unknown argument: ${t}`);
  }
  return opts;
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
        [
          'Usage: cwn init [--root <dir>] [--project-name <name>] [--max-lines 200] [--install] [--tool all|claude,codex,opencode,gemini] [--dry-run] [--force] [--json]',
          '',
          'Scaffolds AGENTS.md, docs/project-context.md, and .cwn/config.json cleanly without overwriting existing files.',
        ].join('\n'),
      );
      process.exit(0);
    }
    const res = await runProjectInit(opts);
    if (opts.json) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      const prefix = res.dryRun ? '[dry-run] ' : '';
      console.log(`${prefix}Initialized CWN project "${res.projectName}" at ${res.projectRoot}`);
      if (res.created.length) console.log(`  Created: ${res.created.join(', ')}`);
      if (res.overwritten.length) console.log(`  Overwritten: ${res.overwritten.join(', ')}`);
      if (res.skippedExisting.length) console.log(`  Skipped existing (use --force to overwrite): ${res.skippedExisting.join(', ')}`);
      if (res.installResult) {
        console.log(`  Project install: created=${res.installResult.created.length}, updated=${res.installResult.updated.length}`);
      }
    }
  } catch (err) {
    console.error(`ERROR: ${err.message}`);
    process.exitCode = 1;
  }
}
