#!/usr/bin/env node
/**
 * Canonical repository validator for codewithnabi-engineering-system.
 * Checks version consistency, manifest completeness, agent/skill frontmatter & size caps,
 * denylist terms, dead internal references, unsafe Dart code blocks, and adapter generation.
 */
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { getErrorMessage } from './errors.js';
import { isDirectRun, lstatOrNull, readVersionFile, resolvePackageRoot } from './fs-utils.js';
import { parseJsonText, validateManifest, validatePackageVersion } from './validators.js';
import { parseFrontmatter, renderClaudeAgent, renderCodexAgent, renderOpenCodeAgent, renderSpecialistsRouterSkill, } from '../installer/frontmatter.js';
export const REPO_ROOT = resolvePackageRoot(import.meta.url);
const MAX_AGENT_LINES = 140;
const MAX_SKILL_LINES = 140;
async function walkMarkdown(dir, rootDir) {
    const results = [];
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        const abs = path.join(dir, entry.name);
        if (entry.isSymbolicLink()) {
            throw new Error(`Canonical repo must not contain symlinks: ${path.relative(rootDir, abs)}`);
        }
        if (entry.isDirectory()) {
            results.push(...(await walkMarkdown(abs, rootDir)));
        }
        else if (entry.isFile() && entry.name.endsWith('.md')) {
            results.push({ abs, rel: path.relative(rootDir, abs).split(path.sep).join('/') });
        }
    }
    return results;
}
function extractDartCodeBlocks(markdown) {
    const blocks = [];
    const regex = /```dart\r?\n([\s\S]*?)```/g;
    let match;
    while ((match = regex.exec(markdown)) !== null) {
        if (match[1] !== undefined) {
            blocks.push(match[1]);
        }
    }
    return blocks;
}
export async function validateRepository(rootDir = REPO_ROOT) {
    const errors = [];
    const stats = {
        agents: 0,
        skills: 0,
        standards: 0,
        references: 0,
        templates: 0,
        totalAgentLines: 0,
    };
    // 1. Version parity
    const version = await readVersionFile(rootDir);
    const pkgPath = path.join(rootDir, 'package.json');
    const pkgVersion = validatePackageVersion(parseJsonText(await readFile(pkgPath, 'utf8'), pkgPath), pkgPath);
    const manifestPath = path.join(rootDir, 'config', 'manifest.json');
    const manifest = validateManifest(parseJsonText(await readFile(manifestPath, 'utf8'), manifestPath), manifestPath);
    if (pkgVersion !== version) {
        errors.push(`package.json version (${pkgVersion}) != VERSION (${version})`);
    }
    if (manifest.version !== version) {
        errors.push(`config/manifest.json version (${manifest.version}) != VERSION (${version})`);
    }
    // 2. Agents parity + frontmatter + size cap + adapter render check
    const agentFiles = (await readdir(path.join(rootDir, 'agents'), { withFileTypes: true }))
        .filter((e) => e.isFile() && e.name.endsWith('.md'))
        .map((e) => e.name.replace(/\.md$/, ''))
        .sort();
    const declaredAgents = [...manifest.agents].sort();
    if (JSON.stringify(agentFiles) !== JSON.stringify(declaredAgents)) {
        errors.push(`agents/ mismatch with config/manifest.json.\n  On disk:  ${agentFiles.join(', ')}\n  Manifest: ${declaredAgents.join(', ')}`);
    }
    if (declaredAgents.length !== 17) {
        errors.push(`Expected 17 canonical specialist agents, found ${declaredAgents.length}`);
    }
    const parsedAgents = [];
    for (const name of declaredAgents) {
        const rel = `agents/${name}.md`;
        const abs = path.join(rootDir, rel);
        const st = await lstatOrNull(abs);
        if (!st || !st.isFile() || st.isSymbolicLink()) {
            errors.push(`Missing or non-regular agent file: ${rel}`);
            continue;
        }
        const content = await readFile(abs, 'utf8');
        const lineCount = content.split('\n').length;
        stats.totalAgentLines += lineCount;
        stats.agents += 1;
        if (lineCount > MAX_AGENT_LINES) {
            errors.push(`${rel} exceeds ${MAX_AGENT_LINES} lines (${lineCount} lines)`);
        }
        try {
            const parsed = parseFrontmatter(content, rel);
            if (parsed.name !== name) {
                errors.push(`${rel}: frontmatter name "${parsed.name}" != filename "${name}"`);
            }
            if ('model' in parsed.metadata) {
                errors.push(`${rel}: canonical agent must not hardcode "model:" in frontmatter`);
            }
            if ('color' in parsed.metadata) {
                errors.push(`${rel}: canonical agent must not include Claude-only "color:" in frontmatter`);
            }
            const claudeOut = renderClaudeAgent(content, rel, version);
            parseFrontmatter(claudeOut, `claude:${rel}`);
            if (!claudeOut.includes(`CWN-MANAGED: codewithnabi-engineering-system v${version}`)) {
                errors.push(`Claude render missing ownership/version marker for ${rel}`);
            }
            const opencodeOut = renderOpenCodeAgent(content, rel, version);
            if (!opencodeOut.includes('mode: subagent') ||
                !opencodeOut.includes(`CWN-MANAGED: codewithnabi-engineering-system v${version}`)) {
                errors.push(`OpenCode render missing "mode: subagent" or ownership/version marker for ${rel}`);
            }
            const codexOut = renderCodexAgent(content, rel, version);
            const tripleQuoteCount = (codexOut.match(/"""/g) ?? []).length;
            if (!codexOut.includes(`name = ${JSON.stringify(name)}`) ||
                !codexOut.includes('developer_instructions = """') ||
                tripleQuoteCount !== 2) {
                errors.push(`Codex TOML render invalid for ${rel}`);
            }
            parsedAgents.push({ name, filename: `${name}.md`, description: parsed.description });
        }
        catch (err) {
            errors.push(getErrorMessage(err));
        }
    }
    // 3. Skills parity + frontmatter + size cap
    const skillDirs = (await readdir(path.join(rootDir, 'skills'), { withFileTypes: true }))
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort();
    const declaredSkills = [...manifest.skills].sort();
    if (JSON.stringify(skillDirs) !== JSON.stringify(declaredSkills)) {
        errors.push(`skills/ mismatch with config/manifest.json.\n  On disk:  ${skillDirs.join(', ')}\n  Manifest: ${declaredSkills.join(', ')}`);
    }
    for (const skillName of declaredSkills) {
        const rel = `skills/${skillName}/SKILL.md`;
        const abs = path.join(rootDir, rel);
        const st = await lstatOrNull(abs);
        if (!st || !st.isFile() || st.isSymbolicLink()) {
            errors.push(`Missing skill file: ${rel}`);
            continue;
        }
        const content = await readFile(abs, 'utf8');
        const lineCount = content.split('\n').length;
        stats.skills += 1;
        if (lineCount > MAX_SKILL_LINES) {
            errors.push(`${rel} exceeds ${MAX_SKILL_LINES} lines (${lineCount} lines)`);
        }
        try {
            const parsed = parseFrontmatter(content, rel);
            if (parsed.name !== skillName) {
                errors.push(`${rel}: frontmatter name "${parsed.name}" != directory "${skillName}"`);
            }
        }
        catch (err) {
            errors.push(getErrorMessage(err));
        }
    }
    // 4. Standards, references, templates existence
    const assetGroups = [
        ['standards', manifest.standards],
        ['references', manifest.references],
        ['templates', manifest.templates],
    ];
    for (const [key, list] of assetGroups) {
        for (const rel of list) {
            const st = await lstatOrNull(path.join(rootDir, rel));
            if (!st || !st.isFile() || st.isSymbolicLink()) {
                errors.push(`Missing manifest ${key} file: ${rel}`);
            }
            else {
                stats[key] += 1;
            }
        }
    }
    // Verify router skill generation succeeds
    const routerSkill = renderSpecialistsRouterSkill({
        agents: parsedAgents,
        standards: manifest.standards,
        references: manifest.references,
        templates: manifest.templates,
        systemVersion: version,
    });
    parseFrontmatter(routerSkill, 'generated:cwn-specialists/SKILL.md');
    // 5. Denylist scan on canonical portable directories
    const denylistRaw = await readFile(path.join(rootDir, 'config', 'denylist.txt'), 'utf8');
    let localDenylistRaw = '';
    const localDenyPath = path.join(rootDir, 'config', 'denylist.local.txt');
    if (await lstatOrNull(localDenyPath)) {
        localDenylistRaw = await readFile(localDenyPath, 'utf8');
    }
    const denyTerms = `${denylistRaw}\n${localDenylistRaw}`
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#'));
    const portableDocs = [];
    for (const dir of ['standards', 'agents', 'skills', 'references']) {
        portableDocs.push(...(await walkMarkdown(path.join(rootDir, dir), rootDir)));
    }
    const codingProhibitionExemptions = new Set([
        'AutoDisposeAsyncNotifier',
        'valueOrNull',
        'StateProvider',
    ]);
    for (const doc of portableDocs) {
        const content = await readFile(doc.abs, 'utf8');
        for (const term of denyTerms) {
            if (codingProhibitionExemptions.has(term) &&
                (doc.rel === 'standards/coding.md' || doc.rel === 'agents/riverpod-expert.md')) {
                continue;
            }
            if (content.includes(term)) {
                errors.push(`Denylist violation in ${doc.rel}: contains forbidden term "${term}"`);
            }
        }
        // 6. Dead internal path reference check
        const refRegex = /`((?:standards|agents|skills|references|templates)\/[A-Za-z0-9_./-]+\.md)`/g;
        let refMatch;
        while ((refMatch = refRegex.exec(content)) !== null) {
            const targetRel = refMatch[1];
            if (targetRel === undefined)
                continue;
            const st = await lstatOrNull(path.join(rootDir, targetRel));
            if (!st || !st.isFile()) {
                errors.push(`Dead internal reference in ${doc.rel}: "${targetRel}" does not exist`);
            }
        }
        // 7. Unsafe / legacy Dart patterns inside code blocks
        const dartBlocks = extractDartCodeBlocks(content);
        for (const block of dartBlocks) {
            if (/LoginAction\s*\(/.test(block)) {
                errors.push(`Unsafe offline password queue example in ${doc.rel}`);
            }
            if (/AutoDispose(?:Async)?Notifier/.test(block)) {
                errors.push(`Removed Riverpod 2 AutoDisposeNotifier in Dart block of ${doc.rel}`);
            }
            if (/\.valueOrNull\b/.test(block)) {
                errors.push(`Removed Riverpod 2 .valueOrNull in Dart block of ${doc.rel}`);
            }
            if (/\bStateProvider\b/.test(block)) {
                errors.push(`Legacy Riverpod StateProvider in Dart block of ${doc.rel}`);
            }
            if (/\bFuture\.delayed\s*\(/.test(block)) {
                errors.push(`Flaky Future.delayed in Dart block of ${doc.rel}`);
            }
            if (/Widget\s+_build[A-Z]/.test(block)) {
                errors.push(`Disallowed Widget _build* helper method in Dart block of ${doc.rel}`);
            }
            if (/ErrorMessageWidget\s*\(\s*\w+\.toString\(\)/.test(block)) {
                errors.push(`Raw e.toString() rendered in UI in Dart block of ${doc.rel}`);
            }
            if (/static\s+late\s+\w+\s+instance/.test(block)) {
                errors.push(`Global mutable singleton pattern in Dart block of ${doc.rel}`);
            }
            if (/\b(?!WidgetRef\b)[A-Z][A-Za-z0-9_]*Ref\s+ref\b/.test(block)) {
                errors.push(`Removed Riverpod 2 generated *Ref subclass in Dart block of ${doc.rel}`);
            }
            if (/@freezed\s*\n\s*class\s+/.test(block)) {
                errors.push(`Outdated Freezed 2 non-abstract class in Dart block of ${doc.rel}`);
            }
        }
    }
    return { ok: errors.length === 0, version, stats, errors };
}
export async function runValidateCli() {
    const report = await validateRepository(REPO_ROOT);
    if (report.ok) {
        console.log(`OK: codewithnabi-engineering-system v${report.version} validated ` +
            `(${report.stats.agents} agents [${report.stats.totalAgentLines} total lines], ` +
            `${report.stats.skills} skills, ${report.stats.standards} standards, ` +
            `${report.stats.references} references, ${report.stats.templates} templates).`);
        return 0;
    }
    console.error(`VALIDATION FAILED (${report.errors.length} error(s)):`);
    for (const err of report.errors) {
        console.error(`  - ${err}`);
    }
    return 1;
}
if (isDirectRun(import.meta.url)) {
    const code = await runValidateCli();
    if (code !== 0)
        process.exitCode = code;
}
//# sourceMappingURL=validate.js.map