#!/usr/bin/env node
/**
 * Safe, conflict-aware Flutter/Dart project initializer (`cwn init`).
 * Scaffolds AGENTS.md, docs/project-context.md, and .cwn/config.json from canonical templates.
 * Never overwrites existing user files unless --force is explicitly passed.
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ValidationError, getErrorMessage } from '../core/errors.js';
import { isDirectRun, readVersionFile } from '../core/fs-utils.js';
import { parsePositiveIntFlag, requireFlagValue } from '../core/validators.js';
import { REPO_ROOT, runInstall } from './engine.js';
function detectProjectName(projectRoot) {
    return path.basename(path.resolve(projectRoot)) || 'my-flutter-app';
}
export async function runProjectInit(rawOpts = {}) {
    const projectRoot = path.resolve(rawOpts.projectRoot ?? process.cwd());
    const sourceRoot = path.resolve(rawOpts.sourceRoot ?? REPO_ROOT);
    const projectName = rawOpts.projectName?.trim() || detectProjectName(projectRoot);
    const maxLines = rawOpts.maxLines ?? 200;
    if (!Number.isSafeInteger(maxLines) || maxLines <= 0) {
        throw new ValidationError(`Invalid maxLines: expected a positive integer, got ${String(maxLines)}.`, 'INVALID_CLI_ARGUMENT');
    }
    const dryRun = Boolean(rawOpts.dryRun);
    const force = Boolean(rawOpts.force);
    const version = await readVersionFile(sourceRoot);
    const agentsTemplate = await readFile(path.join(sourceRoot, 'templates', 'project-agents-md.md'), 'utf8');
    const contextTemplate = await readFile(path.join(sourceRoot, 'templates', 'project-context.md'), 'utf8');
    const configObj = {
        schemaVersion: 1,
        system: 'codewithnabi-engineering-system',
        initializedWithVersion: version,
        projectName,
        architecture: {
            maxLines,
            strictWarnings: false,
        },
    };
    const configContent = `${JSON.stringify(configObj, null, 2)}\n`;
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
        if (exists)
            overwritten.push(file.relPath);
        else
            created.push(file.relPath);
    }
    let installResult = null;
    if (rawOpts.install) {
        const tools = rawOpts.tools && rawOpts.tools.length > 0 ? rawOpts.tools : ['all'];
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
function parseInitArgs(argv) {
    let json = false;
    let dryRun = false;
    let force = false;
    let install = false;
    const tools = [];
    let projectRoot;
    let homeDir;
    let projectName;
    let maxLines;
    for (let i = 0; i < argv.length; i += 1) {
        const t = argv[i];
        if (t === undefined)
            continue;
        if (t === '-h' || t === '--help')
            return { help: true };
        if (t === '--root') {
            projectRoot = requireFlagValue(argv, i, t);
            i += 1;
        }
        else if (t === '--home') {
            homeDir = requireFlagValue(argv, i, t);
            i += 1;
        }
        else if (t === '--project-name') {
            projectName = requireFlagValue(argv, i, t);
            i += 1;
        }
        else if (t === '--max-lines') {
            maxLines = parsePositiveIntFlag(requireFlagValue(argv, i, t), t);
            i += 1;
        }
        else if (t === '--tool') {
            tools.push(...requireFlagValue(argv, i, t).split(',').filter(Boolean));
            i += 1;
        }
        else if (t === '--install') {
            install = true;
        }
        else if (t === '--dry-run') {
            dryRun = true;
        }
        else if (t === '--force') {
            force = true;
        }
        else if (t === '--json') {
            json = true;
        }
        else {
            throw new ValidationError(`Unknown argument: ${t}`, 'INVALID_CLI_ARGUMENT');
        }
    }
    const opts = {
        dryRun,
        force,
        install,
        tools,
        ...(projectRoot !== undefined ? { projectRoot } : {}),
        ...(homeDir !== undefined ? { homeDir } : {}),
        ...(projectName !== undefined ? { projectName } : {}),
        ...(maxLines !== undefined ? { maxLines } : {}),
    };
    return { help: false, json, opts };
}
export async function runProjectInitCli(argv) {
    try {
        const parsed = parseInitArgs(argv);
        if (parsed.help) {
            console.log([
                'Usage: cwn init [--root <dir>] [--project-name <name>] [--max-lines 200] [--install] [--tool all|claude,codex,opencode,gemini] [--dry-run] [--force] [--json]',
                '',
                'Scaffolds AGENTS.md, docs/project-context.md, and .cwn/config.json cleanly without overwriting existing files.',
            ].join('\n'));
            return 0;
        }
        const res = await runProjectInit(parsed.opts);
        if (parsed.json) {
            console.log(JSON.stringify(res, null, 2));
        }
        else {
            const prefix = res.dryRun ? '[dry-run] ' : '';
            console.log(`${prefix}Initialized CWN project "${res.projectName}" at ${res.projectRoot}`);
            if (res.created.length)
                console.log(`  Created: ${res.created.join(', ')}`);
            if (res.overwritten.length)
                console.log(`  Overwritten: ${res.overwritten.join(', ')}`);
            if (res.skippedExisting.length) {
                console.log(`  Skipped existing (use --force to overwrite): ${res.skippedExisting.join(', ')}`);
            }
            if (res.installResult) {
                console.log(`  Project install: created=${res.installResult.created.length}, updated=${res.installResult.updated.length}`);
            }
        }
        return 0;
    }
    catch (err) {
        console.error(`ERROR: ${getErrorMessage(err)}`);
        return 1;
    }
}
if (isDirectRun(import.meta.url)) {
    const code = await runProjectInitCli(process.argv.slice(2));
    if (code !== 0)
        process.exitCode = code;
}
//# sourceMappingURL=project-init.js.map