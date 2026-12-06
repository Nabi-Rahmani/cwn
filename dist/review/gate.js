#!/usr/bin/env node
/**
 * Zero-dependency Automated Review & Evidence-Based Quality Gate Orchestrator.
 * Local report/PR-description/approval-brief generation ONLY (NEVER pushes/merges/deploys).
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { checkArchitecture } from '../architecture/checker.js';
import { ValidationError, getErrorMessage } from '../core/errors.js';
import { isDirectRun, resolvePackageRoot } from '../core/fs-utils.js';
import { isRecord, parseJsonText, parsePositiveIntFlag, parseRiskTierFlag, requireFlagValue, } from '../core/validators.js';
import { classifyRiskAndAnalyzeDiff, collectGitDiff, parseAcceptanceCriteria } from './classifier.js';
const REVIEW_GATE_VERSION = (() => {
    try {
        return readFileSync(path.join(resolvePackageRoot(import.meta.url), 'VERSION'), 'utf8').trim();
    }
    catch {
        return '1.6.0';
    }
})();
export const VERDICT_PRECEDENCE = {
    FAIL: 4,
    INCONCLUSIVE: 3,
    UNVERIFIED: 2,
    PASS: 1,
    NOT_APPLICABLE: 0,
};
export async function sha256File(filePath) {
    const abs = path.resolve(filePath);
    const buf = await readFile(abs);
    const st = await stat(abs);
    return {
        path: abs,
        bytes: st.size,
        sha256: createHash('sha256').update(buf).digest('hex'),
    };
}
export function commitMatches(evidenceSha, candidateShort, candidateFull) {
    if (!evidenceSha || typeof evidenceSha !== 'string')
        return false;
    const clean = evidenceSha.trim().toLowerCase();
    if (!/^[0-9a-f]{7,40}$/.test(clean))
        return false;
    const full = String(candidateFull ?? '').toLowerCase();
    if (full.length === 40)
        return full.startsWith(clean);
    const short = String(candidateShort ?? '').toLowerCase();
    return short.length >= 7 && short === clean;
}
function runLocalCommand(commandStr, cwd, timeoutMs = 180000) {
    const started = Date.now();
    const res = spawnSync(commandStr, {
        cwd,
        shell: true,
        encoding: 'utf8',
        timeout: timeoutMs,
        maxBuffer: 10 * 1024 * 1024,
    });
    const durationMs = Date.now() - started;
    const stdout = res.stdout ?? '';
    const stderr = res.stderr ?? '';
    const exitCode = res.status ?? (res.error ? 1 : 0);
    return {
        command: commandStr,
        exitCode,
        durationMs,
        stdoutSha256: createHash('sha256').update(stdout).digest('hex'),
        stderrSha256: createHash('sha256').update(stderr).digest('hex'),
        stdoutPreview: stdout.trim().split('\n').slice(-12).join('\n'),
        stderrPreview: stderr.trim().split('\n').slice(-12).join('\n'),
    };
}
function optString(obj, key) {
    const v = obj[key];
    return typeof v === 'string' ? v : null;
}
export async function validateRuntimeEvidence({ filePath, candidateShort, candidateFull, }) {
    const checksum = await sha256File(filePath);
    let data;
    try {
        data = parseJsonText(await readFile(checksum.path, 'utf8'), checksum.path);
    }
    catch (err) {
        return {
            verdict: 'FAIL',
            code: 'MALFORMED_EVIDENCE',
            reason: `Runtime evidence JSON is malformed: ${getErrorMessage(err)}`,
            checksum,
            config: null,
        };
    }
    if (!isRecord(data)) {
        return {
            verdict: 'FAIL',
            code: 'MALFORMED_EVIDENCE',
            reason: 'Runtime evidence JSON must be an object.',
            checksum,
            config: null,
        };
    }
    const isolation = isRecord(data['isolation']) ? data['isolation'] : null;
    const isolationConfirmed = isolation !== null && (isolation['ok'] === true || isolation['confirmed'] === true);
    const runId = optString(data, 'runId');
    const platform = optString(data, 'platform');
    const driver = optString(data, 'driver');
    const commandDisplay = optString(data, 'commandDisplay');
    const processExitCode = typeof data['processExitCode'] === 'number' ? data['processExitCode'] : null;
    const hasTelemetry = runId !== null &&
        runId.length > 0 &&
        platform !== null &&
        platform.trim().length > 0 &&
        (commandDisplay !== null || driver !== null) &&
        processExitCode !== null &&
        isolation !== null;
    if (!hasTelemetry) {
        return {
            verdict: 'FAIL',
            code: 'FORGED_EVIDENCE',
            reason: 'Runtime evidence rejected: missing required execution telemetry (runId, platform, commandDisplay/driver, processExitCode, isolation). Bare agent-authored PASS claims are not accepted.',
            checksum,
            config: null,
        };
    }
    const isolationMode = optString(data, 'isolationMode');
    const baseConfig = { platform, driver, isolationMode };
    if (!isolationConfirmed) {
        return {
            verdict: 'FAIL',
            code: 'FORGED_EVIDENCE',
            reason: 'Runtime evidence rejected: disposable storage isolation was not confirmed (isolation.ok / isolation.confirmed !== true).',
            checksum,
            config: baseConfig,
        };
    }
    const gitObj = isRecord(data['git']) ? data['git'] : null;
    const evidenceSha = (gitObj ? (optString(gitObj, 'commitFull') ?? optString(gitObj, 'commit')) : null) ??
        optString(data, 'gitCommit');
    const dirtyCount = gitObj ? gitObj['dirtyCount'] : undefined;
    if (!commitMatches(evidenceSha, candidateShort, candidateFull)) {
        return {
            verdict: 'UNVERIFIED',
            code: 'STALE_EVIDENCE',
            reason: `Runtime evidence is stale: bound to commit "${evidenceSha ?? 'missing'}" instead of candidate HEAD "${candidateShort}".`,
            checksum,
            config: baseConfig,
        };
    }
    if (dirtyCount !== 0) {
        return {
            verdict: 'UNVERIFIED',
            code: 'STALE_EVIDENCE',
            reason: `Runtime evidence was captured on a dirty or unverified working tree (dirtyCount=${String(dirtyCount ?? 'missing')}).`,
            checksum,
            config: baseConfig,
        };
    }
    const verdict = optString(data, 'verdict');
    if (verdict !== 'PASS' || processExitCode !== 0) {
        return {
            verdict: verdict === 'UNVERIFIED' ? 'UNVERIFIED' : 'FAIL',
            code: optString(data, 'failureCode') ?? 'RUNTIME_VERIFICATION_FAILED',
            reason: optString(data, 'failureDetail') ??
                `Runtime verification returned ${String(verdict)} (exit ${processExitCode}).`,
            checksum,
            config: baseConfig,
        };
    }
    const screenshotsObj = isRecord(data['screenshots']) ? data['screenshots'] : null;
    let screenshotsCaptured = null;
    if (screenshotsObj) {
        if (Array.isArray(screenshotsObj['valid']))
            screenshotsCaptured = screenshotsObj['valid'].length;
        else if (typeof screenshotsObj['count'] === 'number')
            screenshotsCaptured = screenshotsObj['count'];
        else if (Array.isArray(screenshotsObj['files']))
            screenshotsCaptured = screenshotsObj['files'].length;
    }
    return {
        verdict: 'PASS',
        code: null,
        reason: `Verified runtime evidence on ${platform} (driver=${driver ?? 'flutter-test'}, runId=${runId}, commit=${evidenceSha}).`,
        checksum,
        config: {
            ...baseConfig,
            screenshotsCaptured,
        },
    };
}
export async function validatePerfEvidence({ filePath, candidateShort, candidateFull, }) {
    const checksum = await sha256File(filePath);
    let data;
    try {
        data = parseJsonText(await readFile(checksum.path, 'utf8'), checksum.path);
    }
    catch (err) {
        return {
            verdict: 'FAIL',
            code: 'MALFORMED_EVIDENCE',
            reason: `Performance evidence JSON is malformed: ${getErrorMessage(err)}`,
            checksum,
            config: null,
        };
    }
    if (!isRecord(data)) {
        return {
            verdict: 'FAIL',
            code: 'MALFORMED_EVIDENCE',
            reason: 'Performance evidence JSON must be an object.',
            checksum,
            config: null,
        };
    }
    const rawChecks = data['checks'];
    const isCompare = data['suite'] === 'compare' || Array.isArray(rawChecks);
    if (isCompare) {
        const validCheckVerdicts = new Set(['PASS', 'FAIL', 'INCONCLUSIVE', 'UNVERIFIED', 'NOT_APPLICABLE']);
        const provObj = isRecord(data['provenance']) ? data['provenance'] : null;
        const verdictStr = optString(data, 'verdict');
        const checksArr = Array.isArray(rawChecks) ? rawChecks : null;
        const hasStructure = verdictStr !== null &&
            provObj !== null &&
            checksArr !== null &&
            checksArr.every((c) => isRecord(c) &&
                typeof c['metric'] === 'string' &&
                c['metric'].trim().length > 0 &&
                typeof c['verdict'] === 'string' &&
                validCheckVerdicts.has(c['verdict']));
        if (!hasStructure || !checksArr || !provObj || (verdictStr === 'PASS' && checksArr.length === 0)) {
            return {
                verdict: 'FAIL',
                code: 'FORGED_EVIDENCE',
                reason: 'Performance comparison rejected: missing provenance or valid executed checks array. Bare PASS claims without supporting benchmark comparisons are not accepted.',
                checksum,
                config: null,
            };
        }
        const failureCode = optString(data, 'failureCode');
        const reasonStr = optString(data, 'reason');
        if (failureCode === 'INCOMPARABLE_BASELINE' || provObj['compatible'] !== true) {
            return {
                verdict: 'UNVERIFIED',
                code: 'INCOMPARABLE_BASELINE',
                reason: reasonStr ??
                    'Performance comparison lacks verified compatible baseline provenance (provenance.compatible !== true).',
                checksum,
                config: { suite: 'compare', compatible: false },
            };
        }
        if (failureCode === 'DEBUG_MODE_REFUSED') {
            return {
                verdict: 'FAIL',
                code: 'DEBUG_MODE_REFUSED',
                reason: reasonStr ?? 'Refused debug-mode timing claims.',
                checksum,
                config: { suite: 'compare', buildMode: 'debug' },
            };
        }
        let candProv = isRecord(data['candidateProvenance'])
            ? data['candidateProvenance']
            : null;
        const candidatePath = optString(data, 'candidatePath');
        if (!candProv && candidatePath && existsSync(candidatePath)) {
            try {
                const candJson = parseJsonText(await readFile(candidatePath, 'utf8'), candidatePath);
                if (isRecord(candJson) && isRecord(candJson['provenance'])) {
                    candProv = candJson['provenance'];
                }
            }
            catch {
                candProv = null;
            }
        }
        const hasTimingChecks = checksArr.some((c) => isRecord(c) && c['category'] === 'timing');
        const candBuildMode = candProv ? optString(candProv, 'buildMode') : null;
        const candPlatform = candProv ? optString(candProv, 'platform') : null;
        if (candBuildMode === 'debug' && hasTimingChecks) {
            return {
                verdict: 'FAIL',
                code: 'DEBUG_MODE_REFUSED',
                reason: 'Refused debug-mode performance comparison containing timing checks.',
                checksum,
                config: { suite: 'compare', buildMode: 'debug' },
            };
        }
        const evidenceSha = (candProv ? (optString(candProv, 'gitCommitFull') ?? optString(candProv, 'gitCommit')) : null) ??
            optString(data, 'gitCommit');
        const compareConfig = { suite: 'compare', platform: candPlatform, buildMode: candBuildMode };
        if (!commitMatches(evidenceSha, candidateShort, candidateFull)) {
            return {
                verdict: 'UNVERIFIED',
                code: 'STALE_EVIDENCE',
                reason: `Performance evidence is stale or missing candidate commit binding (found "${evidenceSha ?? 'missing'}", expected "${candidateShort}").`,
                checksum,
                config: compareConfig,
            };
        }
        const candDirty = candProv ? candProv['dirtyCount'] : undefined;
        if (candDirty !== 0) {
            return {
                verdict: 'UNVERIFIED',
                code: 'STALE_EVIDENCE',
                reason: `Performance candidate was measured on a dirty or unverified working tree (dirtyCount=${String(candDirty ?? 'missing')}).`,
                checksum,
                config: compareConfig,
            };
        }
        const hasNonPassCheck = checksArr.some((c) => isRecord(c) && c['verdict'] !== 'PASS' && c['verdict'] !== 'NOT_APPLICABLE');
        if (verdictStr === 'PASS' && hasNonPassCheck) {
            return {
                verdict: 'FAIL',
                code: 'FORGED_EVIDENCE',
                reason: 'Performance comparison claims PASS despite containing failing/inconclusive/unverified checks.',
                checksum,
                config: compareConfig,
            };
        }
        if (verdictStr === 'FAIL') {
            return {
                verdict: 'FAIL',
                code: 'PERFORMANCE_REGRESSION',
                reason: reasonStr ?? 'Performance comparison detected regression.',
                checksum,
                config: compareConfig,
            };
        }
        if (verdictStr === 'INCONCLUSIVE' || verdictStr === 'UNVERIFIED') {
            return {
                verdict: verdictStr,
                code: failureCode ?? `PERF_${verdictStr}`,
                reason: reasonStr ?? `Performance comparison returned ${verdictStr}.`,
                checksum,
                config: compareConfig,
            };
        }
        if (verdictStr !== 'PASS') {
            return {
                verdict: 'FAIL',
                code: 'FORGED_EVIDENCE',
                reason: `Performance comparison emitted unrecognized verdict "${verdictStr}".`,
                checksum,
                config: compareConfig,
            };
        }
        return {
            verdict: 'PASS',
            code: null,
            reason: `Performance comparison passed (${checksArr.length} checks, commit=${evidenceSha}, mode=${candBuildMode ?? 'verified'}).`,
            checksum,
            config: compareConfig,
        };
    }
    // Standalone perf-metrics.json bundle
    const prov = isRecord(data['provenance']) ? data['provenance'] : null;
    const suite = optString(data, 'suite');
    const structuralMetrics = isRecord(data['structuralMetrics']) ? data['structuralMetrics'] : null;
    const timingMetrics = isRecord(data['timingMetrics']) ? data['timingMetrics'] : null;
    const hasMetrics = prov !== null &&
        suite !== null &&
        ((structuralMetrics !== null && Object.keys(structuralMetrics).length > 0) ||
            (timingMetrics !== null && Object.keys(timingMetrics).length > 0));
    if (!hasMetrics || !prov || !suite) {
        return {
            verdict: 'FAIL',
            code: 'FORGED_EVIDENCE',
            reason: 'Performance metrics artifact lacks provenance or measured structural/timing metrics.',
            checksum,
            config: null,
        };
    }
    const buildMode = optString(prov, 'buildMode');
    const platform = optString(prov, 'platform');
    if (buildMode === 'debug' && timingMetrics !== null && Object.keys(timingMetrics).length > 0) {
        return {
            verdict: 'FAIL',
            code: 'DEBUG_MODE_REFUSED',
            reason: 'Refusing debug-mode performance timing artifact.',
            checksum,
            config: { suite, buildMode: 'debug' },
        };
    }
    const evidenceSha = optString(prov, 'gitCommitFull') ?? optString(prov, 'gitCommit');
    if (!commitMatches(evidenceSha, candidateShort, candidateFull)) {
        return {
            verdict: 'UNVERIFIED',
            code: 'STALE_EVIDENCE',
            reason: `Performance metrics bound to commit "${evidenceSha ?? 'missing'}" instead of candidate HEAD "${candidateShort}".`,
            checksum,
            config: { suite, platform, buildMode },
        };
    }
    const dirtyCount = typeof prov['dirtyCount'] === 'number' ? prov['dirtyCount'] : 0;
    if (dirtyCount > 0) {
        return {
            verdict: 'UNVERIFIED',
            code: 'STALE_EVIDENCE',
            reason: `Performance metrics captured on dirty tree (${dirtyCount} uncommitted files).`,
            checksum,
            config: { suite, platform, buildMode },
        };
    }
    const rawVerdict = optString(data, 'verdict');
    const mappedVerdict = rawVerdict === 'PASS'
        ? 'PASS'
        : rawVerdict === 'INCONCLUSIVE'
            ? 'INCONCLUSIVE'
            : rawVerdict === 'UNVERIFIED'
                ? 'UNVERIFIED'
                : 'FAIL';
    return {
        verdict: mappedVerdict,
        code: mappedVerdict === 'PASS' ? null : (optString(data, 'failureCode') ?? 'PERFORMANCE_REGRESSION'),
        reason: `Performance suite "${suite}" returned ${String(rawVerdict)} on ${platform ?? 'unknown'} (${buildMode ?? 'unknown'}, commit=${evidenceSha}).`,
        checksum,
        config: { suite, platform, buildMode },
    };
}
export async function validateIndependentReview({ filePath, candidateShort, candidateFull, specCriteria, implementerContext, tier, }) {
    const checksum = await sha256File(filePath);
    let data;
    try {
        data = parseJsonText(await readFile(checksum.path, 'utf8'), checksum.path);
    }
    catch (err) {
        return {
            verdict: 'FAIL',
            code: 'MALFORMED_EVIDENCE',
            reason: `Independent review JSON is malformed: ${getErrorMessage(err)}`,
            checksum,
            acMatrix: [],
            findings: [],
        };
    }
    if (!isRecord(data)) {
        return {
            verdict: 'FAIL',
            code: 'MALFORMED_EVIDENCE',
            reason: 'Independent review JSON must be an object.',
            checksum,
            acMatrix: [],
            findings: [],
        };
    }
    const reviewerContext = optString(data, 'reviewerContext');
    const executedCommands = data['executedCommands'];
    const findings = data['findings'];
    const hasRealReviewData = reviewerContext !== null &&
        reviewerContext.trim().length >= 3 &&
        Array.isArray(executedCommands) &&
        executedCommands.length > 0 &&
        executedCommands.every((c) => isRecord(c) &&
            typeof c['command'] === 'string' &&
            c['command'].trim().length > 0 &&
            typeof c['exitCode'] === 'number') &&
        Array.isArray(findings);
    if (!hasRealReviewData || !reviewerContext || !Array.isArray(findings)) {
        return {
            verdict: 'FAIL',
            code: 'FORGED_EVIDENCE',
            reason: 'Independent review rejected: missing reviewerContext, findings array, or observed executedCommands with exit codes. Bare agent-authored PASS claims are forbidden.',
            checksum,
            acMatrix: [],
            findings: [],
        };
    }
    const reviewer = reviewerContext.trim();
    const impl = (implementerContext ?? optString(data, 'implementerContext') ?? '').trim();
    const isSelfApproved = data['selfApproved'] === true ||
        /^(self|implementer|same)$/i.test(reviewer) ||
        (impl.length > 0 && reviewer.toLowerCase() === impl.toLowerCase());
    if (isSelfApproved && tier >= 2) {
        return {
            verdict: 'FAIL',
            code: 'SELF_APPROVAL_REFUSED',
            reason: `Implementer self-approval refused for Tier ${tier} review (reviewerContext="${reviewer}", implementerContext="${impl || 'self'}"). Fresh-context independent review is mandatory.`,
            checksum,
            acMatrix: [],
            findings,
        };
    }
    const reviewSha = optString(data, 'reReviewedCommitSha') ?? optString(data, 'commitSha') ?? optString(data, 'gitCommit');
    if (!commitMatches(reviewSha, candidateShort, candidateFull)) {
        return {
            verdict: 'UNVERIFIED',
            code: 'STALE_EVIDENCE',
            reason: `Independent review is stale: bound to commit "${reviewSha ?? 'missing'}" instead of final candidate HEAD "${candidateShort}". Re-review after fixes is required.`,
            checksum,
            acMatrix: [],
            findings,
        };
    }
    const acById = new Map();
    const rawAcResults = data['acResults'];
    if (Array.isArray(rawAcResults)) {
        for (const r of rawAcResults) {
            if (isRecord(r) && typeof r['id'] === 'string' && r['id'].trim()) {
                acById.set(r['id'].toUpperCase(), r);
            }
        }
    }
    const acMatrix = [];
    let failedAcCount = 0;
    let unverifiedAcCount = 0;
    for (const ac of specCriteria) {
        const res = acById.get(ac.id);
        if (!res) {
            unverifiedAcCount += 1;
            acMatrix.push({
                id: ac.id,
                requirement: ac.text,
                verdict: 'UNVERIFIED',
                evidence: 'Missing from independent review acResults.',
            });
            continue;
        }
        const rawVerdict = String(res['verdict'] ?? 'UNVERIFIED').toUpperCase();
        const resEvidence = optString(res, 'evidence');
        const hasEvidence = resEvidence !== null && resEvidence.trim().length >= 5;
        if ((rawVerdict === 'PASS' || rawVerdict === 'NOT_APPLICABLE') && !hasEvidence) {
            failedAcCount += 1;
            acMatrix.push({
                id: ac.id,
                requirement: ac.text,
                verdict: 'FAIL',
                evidence: `FORGED_EVIDENCE: AC marked ${rawVerdict} without citing concrete file/command evidence or justification.`,
            });
        }
        else if (rawVerdict === 'FAIL') {
            failedAcCount += 1;
            acMatrix.push({ id: ac.id, requirement: ac.text, verdict: 'FAIL', evidence: resEvidence ?? 'Failed AC' });
        }
        else if (rawVerdict === 'PASS' || rawVerdict === 'NOT_APPLICABLE') {
            acMatrix.push({
                id: ac.id,
                requirement: ac.text,
                verdict: rawVerdict,
                evidence: resEvidence ?? '',
            });
        }
        else {
            unverifiedAcCount += 1;
            acMatrix.push({
                id: ac.id,
                requirement: ac.text,
                verdict: 'UNVERIFIED',
                evidence: resEvidence ?? 'Unverified',
            });
        }
    }
    const openBlockers = findings.filter((f) => isRecord(f) &&
        ['critical', 'high', 'p0', 'p1'].includes(String(f['severity'] ?? '').toLowerCase()) &&
        f['status'] !== 'resolved');
    if (failedAcCount > 0) {
        return {
            verdict: 'FAIL',
            code: 'AC_VERIFICATION_FAILED',
            reason: openBlockers.length > 0
                ? `${failedAcCount} Acceptance Criterion(a) failed AND ${openBlockers.length} unresolved Critical/High finding(s) remain.`
                : `${failedAcCount} Acceptance Criterion(a) failed independent verification (passing unit tests do not override failed ACs).`,
            checksum,
            acMatrix,
            findings,
        };
    }
    if (openBlockers.length > 0) {
        return {
            verdict: 'FAIL',
            code: 'REVIEW_BLOCKERS_OPEN',
            reason: `${openBlockers.length} unresolved Critical/High finding(s) reported by independent reviewer.`,
            checksum,
            acMatrix,
            findings,
        };
    }
    if (unverifiedAcCount > 0) {
        return {
            verdict: 'UNVERIFIED',
            code: 'AC_UNVERIFIED',
            reason: `${unverifiedAcCount} Acceptance Criterion(a) lack independent verification evidence.`,
            checksum,
            acMatrix,
            findings,
        };
    }
    const declaredVerdict = String(data['verdict'] ?? 'UNVERIFIED').toUpperCase();
    if (declaredVerdict !== 'PASS') {
        return {
            verdict: declaredVerdict === 'INCONCLUSIVE'
                ? 'INCONCLUSIVE'
                : declaredVerdict === 'UNVERIFIED'
                    ? 'UNVERIFIED'
                    : 'FAIL',
            code: 'INDEPENDENT_REVIEW_NOT_PASS',
            reason: optString(data, 'summary') ?? `Independent reviewer verdict was ${declaredVerdict}.`,
            checksum,
            acMatrix,
            findings,
        };
    }
    return {
        verdict: 'PASS',
        code: null,
        reason: `Fresh-context independent review passed (reviewer="${reviewer}", commit=${reviewSha}, ACs verified=${acMatrix.length}, findings resolved=${findings.length}).`,
        checksum,
        acMatrix,
        findings,
    };
}
function combineVerdicts(checks) {
    let worst = 'PASS';
    for (const c of checks) {
        if (VERDICT_PRECEDENCE[c.verdict] > VERDICT_PRECEDENCE[worst]) {
            worst = c.verdict;
        }
    }
    return worst;
}
export function renderReviewGateMarkdown(report) {
    const gateRows = report.checks
        .map((c) => `| \`${c.name}\` | **${c.verdict}** | ${c.code ? `\`${c.code}\`` : '—'} | ${c.durationMs ?? 0} ms | ${c.reason.replace(/\|/g, '\\|')} |`)
        .join('\n');
    const acRows = report.acceptanceCriteriaMatrix
        .map((ac) => `| \`${ac.id}\` | ${ac.requirement.replace(/\|/g, '\\|')} | **${ac.verdict}** | ${String(ac.evidence ?? '').replace(/\|/g, '\\|')} |`)
        .join('\n');
    const checksumRows = report.artifactChecksums
        .map((a) => `| \`${path.basename(a.path)}\` | ${a.bytes} B | \`${a.sha256.slice(0, 16)}...\` |`)
        .join('\n');
    return [
        '# Automated Review & Quality Gate Report',
        '',
        `- **Run ID:** \`${report.runId}\``,
        `- **Repository:** \`${report.repoRoot}\` (branch \`${report.git.branch}\`)`,
        `- **Commit Range:** \`${report.git.baseCommitShort}\` → \`${report.git.candidateCommitShort}\` (\`${report.git.candidateCommitFull}\`)`,
        `- **Working Tree Clean:** \`${report.git.dirtyCount === 0}\` (${report.git.dirtyCount} dirty files)`,
        `- **Risk Tier:** **${report.classification.tierName}** (computed Tier ${report.classification.computedTier})`,
        `- **Automated Gate Verdict:** **${report.automatedVerdict}**`,
        `- **Human Approval Status:** **${report.humanApprovalStatus}** *(automated checks never replace human merge approval)*`,
        `- **Total Gate Duration:** ${report.telemetry.totalDurationMs} ms · **Token Telemetry:** ${report.telemetry.tokenTelemetryNote}`,
        '',
        '## 1. Risk Classification Reasons',
        ...report.classification.riskReasons.map((r) => `- ${r}`),
        '',
        '## 2. Verification Gate Matrix',
        '| Check | Verdict | Code | Duration | Reason / Justification |',
        '|---|---|---|---|---|',
        gateRows,
        '',
        ...(acRows
            ? [
                '## 3. Acceptance Criteria Traceability',
                '| AC | Requirement | Verdict | Evidence |',
                '|---|---|---|---|',
                acRows,
                '',
            ]
            : []),
        ...(checksumRows
            ? [
                '## 4. Ingested Evidence Artifact Checksums (SHA-256)',
                '| Artifact | Size | SHA-256 |',
                '|---|---|---|',
                checksumRows,
                '',
            ]
            : []),
        '## 5. Safety & Execution Boundary',
        '- Automated tooling generated local reports only; zero push, merge, PR publication, or deployment actions were executed.',
        '',
    ].join('\n');
}
export function renderPrDescriptionMarkdown(report) {
    const fileList = report.git.files
        .slice(0, 25)
        .map((f) => `- \`${f.status}\` \`${f.path}\` (+${f.additions}/-${f.deletions})`)
        .join('\n');
    const gateRows = report.checks
        .map((c) => `| ${c.name} | **${c.verdict}** | ${c.reason.replace(/\|/g, '\\|')} |`)
        .join('\n');
    return [
        '# Pull Request Evidence Summary',
        '',
        `- **Branch & Commits:** \`${report.git.branch}\` (\`${report.git.baseCommitShort}\` → \`${report.git.candidateCommitShort}\`)`,
        `- **Risk Tier:** **${report.classification.tierName}**`,
        `- **Automated Verification Verdict:** **${report.automatedVerdict}**`,
        `- **Human Approval Status:** **${report.humanApprovalStatus}**`,
        `- **Routed Specialist Lenses:** ${report.classification.specialistLenses.length > 0 ? report.classification.specialistLenses.map((l) => `\`${l}\``).join(', ') : 'None (Tier 1 lightweight)'}`,
        '',
        '## Changed Files',
        fileList || '- None',
        '',
        '## Quality Gate Results',
        '| Gate | Verdict | Evidence / Justification |',
        '|---|---|---|',
        gateRows,
        '',
        '## Approval Gates Triggered',
        report.classification.approvalGatesTriggered.length > 0
            ? report.classification.approvalGatesTriggered.map((g) => `- **${g}**`).join('\n')
            : '- None',
        '',
        '## Honest Limitations',
        '- Automated checks verify observed local tests, diff guardrails, and commit-bound evidence artifacts only. Untested environments/devices remain `UNVERIFIED` until executed directly.',
        '',
    ].join('\n');
}
export function renderApprovalBriefMarkdown(report) {
    return [
        `### Approval Request: Merge / Proceed for \`${report.git.branch}\` (\`${report.git.candidateCommitShort}\`)`,
        `- **Risk Tier:** **${report.classification.tierName}**`,
        `- **Approval Gates Triggered:** ${report.classification.approvalGatesTriggered.join(', ') || 'High-Risk Tier 3 Review'}`,
        `- **Automated Gate Verdict:** **${report.automatedVerdict}**`,
        `- **Human Approval Status:** **${report.humanApprovalStatus}**`,
        `- **Scope & Blast Radius:** ${report.git.summary.filesChanged} file(s) changed (+${report.git.summary.additions}/-${report.git.summary.deletions}) between \`${report.git.baseCommitShort}\` and \`${report.git.candidateCommitShort}\`.`,
        `- **Risk Triggers:** ${report.classification.riskReasons.join('; ')}`,
        ...(report.classification.tierOverride
            ? [`- **Tier Override:** \`${JSON.stringify(report.classification.tierOverride)}\``]
            : []),
        `- **Rollback Plan:** \`git revert --no-commit ${report.git.baseCommitShort}..${report.git.candidateCommitShort}\` (or restore pre-migration DB snapshot if migrations were applied).`,
        `- **Open Risks / Non-PASS Checks:** ${report.checks
            .filter((c) => c.verdict !== 'PASS' && c.verdict !== 'NOT_APPLICABLE')
            .map((c) => `${c.name}=${c.verdict} (${c.code ?? c.reason})`)
            .join('; ') || 'None — all automated gates passed; awaiting human merge decision.'}`,
        '',
    ].join('\n');
}
export async function runReviewGate(rawOpts = {}) {
    const startedAt = Date.now();
    const repoRoot = path.resolve(rawOpts.repoRoot ?? process.cwd());
    const baseRef = rawOpts.baseRef ?? 'HEAD~1';
    const headRef = rawOpts.headRef ?? 'HEAD';
    const runId = rawOpts.runId ??
        `review-${new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-')}-${randomUUID().slice(0, 8)}`;
    const git = collectGitDiff({ repoRoot, baseRef, headRef });
    let specCriteria = [];
    if (rawOpts.specPath) {
        const specText = await readFile(path.resolve(rawOpts.specPath), 'utf8');
        specCriteria = parseAcceptanceCriteria(specText);
    }
    const classification = classifyRiskAndAnalyzeDiff({
        files: git.files,
        escalateTier: rawOpts.escalateTier ?? null,
        downgradeTier: rawOpts.downgradeTier ?? null,
        downgradeReason: rawOpts.downgradeReason ?? '',
        downgradeApprovedBy: rawOpts.downgradeApprovedBy ?? '',
    });
    const checks = [];
    const executedCommands = [];
    const artifactChecksums = [];
    let runtimeConfig = null;
    let perfConfig = null;
    let acceptanceCriteriaMatrix = [];
    let reviewerFindings = [];
    if (classification.downgradeError) {
        checks.push({
            name: 'riskTierGovernance',
            verdict: 'FAIL',
            code: classification.downgradeError.code,
            durationMs: 0,
            reason: classification.downgradeError.message,
        });
    }
    if (git.dirtyCount > 0) {
        checks.push({
            name: 'diffScopeAndCleanliness',
            verdict: 'UNVERIFIED',
            code: 'DIRTY_WORKING_TREE',
            durationMs: 0,
            reason: `Working tree has ${git.dirtyCount} uncommitted change(s) (${git.dirtyFiles.slice(0, 5).join(', ')}). Commit all changes before quality-gate approval.`,
        });
    }
    else {
        checks.push({
            name: 'diffScopeAndCleanliness',
            verdict: 'PASS',
            code: null,
            durationMs: 0,
            reason: `Clean working tree at ${git.candidateCommitShort} (${git.summary.filesChanged} files, +${git.summary.additions}/-${git.summary.deletions}).`,
        });
    }
    const secStart = Date.now();
    if (classification.securityFindings.length > 0) {
        checks.push({
            name: 'securityAndDependencyDiff',
            verdict: 'FAIL',
            code: 'SECURITY_REGRESSION',
            durationMs: Date.now() - secStart,
            reason: classification.securityFindings
                .map((f) => `${f.file}:${f.line} [${f.rule}] ${f.message}`)
                .join('; '),
            findings: classification.securityFindings,
        });
    }
    else {
        checks.push({
            name: 'securityAndDependencyDiff',
            verdict: 'PASS',
            code: null,
            durationMs: Date.now() - secStart,
            reason: classification.dependencyFindings.length > 0
                ? `Zero critical security diff patterns; ${classification.dependencyFindings.length} dependency change(s) flagged for review.`
                : 'Zero hardcoded secrets, raw SQL interpolation, missing RLS, or raw exception UI leaks detected in diff.',
            findings: classification.dependencyFindings,
        });
    }
    const weakStart = Date.now();
    if (classification.weakenedVerificationFindings.length > 0) {
        checks.push({
            name: 'weakenedVerificationAudit',
            verdict: 'FAIL',
            code: 'WEAKENED_VERIFICATION',
            durationMs: Date.now() - weakStart,
            reason: classification.weakenedVerificationFindings
                .map((f) => `${f.file}:${f.line} [${f.rule}] ${f.message}`)
                .join('; '),
            findings: classification.weakenedVerificationFindings,
        });
    }
    else {
        checks.push({
            name: 'weakenedVerificationAudit',
            verdict: 'PASS',
            code: null,
            durationMs: Date.now() - weakStart,
            reason: 'No skipped tests, deleted test files, reduced assertions, lint ignores, or weakened analyzer configs detected.',
        });
    }
    const tier = classification.effectiveTier;
    const archStart = Date.now();
    const isFlutterRepo = existsSync(path.join(repoRoot, 'pubspec.yaml')) && existsSync(path.join(repoRoot, 'lib'));
    if (!isFlutterRepo || (tier === 1 && !classification.surfaces.dartCodeTouch)) {
        checks.push({
            name: 'architectureGuardrail',
            verdict: 'NOT_APPLICABLE',
            code: null,
            durationMs: Date.now() - archStart,
            reason: !isFlutterRepo
                ? 'NOT_APPLICABLE justification: Repository is not a Flutter/Dart project (no pubspec.yaml + lib/).'
                : 'NOT_APPLICABLE justification: Tier 1 lightweight change touched zero Dart source files.',
        });
    }
    else {
        const archReport = await checkArchitecture({
            root: repoRoot,
            maxLines: rawOpts.maxLines ?? 200,
            strictWarnings: Boolean(rawOpts.strictWarnings),
        });
        const archOk = archReport.ok;
        checks.push({
            name: 'architectureGuardrail',
            verdict: archOk ? 'PASS' : 'FAIL',
            code: archOk ? null : 'ARCHITECTURE_VIOLATION',
            durationMs: Date.now() - archStart,
            reason: archOk
                ? `Clean 4-layer architecture (${archReport.libFilesChecked} lib files, 0 violations, ${archReport.warnings.length} warnings).`
                : `${archReport.violations.length} architecture violation(s): ${archReport.violations.slice(0, 3).join('; ')}`,
        });
    }
    if (rawOpts.analyzeCmd) {
        const cmdRes = runLocalCommand(rawOpts.analyzeCmd, repoRoot);
        executedCommands.push(cmdRes);
        checks.push({
            name: 'staticAnalysis',
            verdict: cmdRes.exitCode === 0 ? 'PASS' : 'FAIL',
            code: cmdRes.exitCode === 0 ? null : 'STATIC_ANALYSIS_FAILED',
            durationMs: cmdRes.durationMs,
            reason: cmdRes.exitCode === 0
                ? `Command "${cmdRes.command}" exited 0.`
                : `Command "${cmdRes.command}" failed (exit ${cmdRes.exitCode}).`,
        });
    }
    else if (tier === 1 && classification.docsOrCosmeticOnly) {
        checks.push({
            name: 'staticAnalysis',
            verdict: 'NOT_APPLICABLE',
            code: null,
            durationMs: 0,
            reason: 'NOT_APPLICABLE justification: Tier 1 documentation/cosmetic change with no executable code modified.',
        });
    }
    else {
        checks.push({
            name: 'staticAnalysis',
            verdict: 'UNVERIFIED',
            code: 'MISSING_REQUIRED_EVIDENCE',
            durationMs: 0,
            reason: `Tier ${tier} code change requires static analysis execution (--analyze-cmd); missing evidence never passes.`,
        });
    }
    if (rawOpts.testCmd) {
        const cmdRes = runLocalCommand(rawOpts.testCmd, repoRoot);
        executedCommands.push(cmdRes);
        checks.push({
            name: 'functionalTests',
            verdict: cmdRes.exitCode === 0 ? 'PASS' : 'FAIL',
            code: cmdRes.exitCode === 0 ? null : 'TESTS_FAILED',
            durationMs: cmdRes.durationMs,
            reason: cmdRes.exitCode === 0
                ? `Automated tests passed ("${cmdRes.command}", exit 0).`
                : `Automated tests failed ("${cmdRes.command}", exit ${cmdRes.exitCode}).`,
        });
    }
    else if (tier === 1 && classification.docsOrCosmeticOnly) {
        checks.push({
            name: 'functionalTests',
            verdict: 'NOT_APPLICABLE',
            code: null,
            durationMs: 0,
            reason: 'NOT_APPLICABLE justification: Tier 1 documentation/cosmetic change avoids unnecessary full-suite execution.',
        });
    }
    else {
        checks.push({
            name: 'functionalTests',
            verdict: 'UNVERIFIED',
            code: 'MISSING_REQUIRED_EVIDENCE',
            durationMs: 0,
            reason: `Tier ${tier} code change requires automated test execution (--test-cmd); missing evidence cannot pass.`,
        });
    }
    if (rawOpts.dbCmd) {
        const cmdRes = runLocalCommand(rawOpts.dbCmd, repoRoot);
        executedCommands.push(cmdRes);
        checks.push({
            name: 'databaseIntegrity',
            verdict: cmdRes.exitCode === 0 ? 'PASS' : 'FAIL',
            code: cmdRes.exitCode === 0 ? null : 'DB_INTEGRITY_FAILED',
            durationMs: cmdRes.durationMs,
            reason: cmdRes.exitCode === 0
                ? `Database migration/integrity check passed ("${cmdRes.command}", exit 0).`
                : `Database migration/integrity check failed (exit ${cmdRes.exitCode}).`,
        });
    }
    else if (!classification.surfaces.databaseTouch) {
        checks.push({
            name: 'databaseIntegrity',
            verdict: 'NOT_APPLICABLE',
            code: null,
            durationMs: 0,
            reason: 'NOT_APPLICABLE justification: Diff touched zero Drift schemas, SQL migrations, RLS policies, or backup/WAL files.',
        });
    }
    else {
        checks.push({
            name: 'databaseIntegrity',
            verdict: 'UNVERIFIED',
            code: 'MISSING_REQUIRED_EVIDENCE',
            durationMs: 0,
            reason: 'Database schema/migration/RLS files changed — mandatory DB migration & integrity proof (--db-cmd) was not provided.',
        });
    }
    const runtimeRequired = tier === 3 || (tier === 2 && classification.surfaces.uiRuntimeTouch);
    if (rawOpts.runtimeMetaPath) {
        const rtStart = Date.now();
        const rt = await validateRuntimeEvidence({
            filePath: rawOpts.runtimeMetaPath,
            candidateShort: git.candidateCommitShort,
            candidateFull: git.candidateCommitFull,
        });
        artifactChecksums.push(rt.checksum);
        runtimeConfig = rt.config;
        checks.push({
            name: 'runtimeVerification',
            verdict: rt.verdict,
            code: rt.code,
            durationMs: Date.now() - rtStart,
            reason: rt.reason,
        });
    }
    else if (!runtimeRequired) {
        checks.push({
            name: 'runtimeVerification',
            verdict: 'NOT_APPLICABLE',
            code: null,
            durationMs: 0,
            reason: tier === 1
                ? 'NOT_APPLICABLE justification: Tier 1 lightweight change does not require launching the full application.'
                : 'NOT_APPLICABLE justification: Tier 2 diff touched no UI screens, navigation, or persistence flows.',
        });
    }
    else {
        checks.push({
            name: 'runtimeVerification',
            verdict: 'UNVERIFIED',
            code: 'MISSING_REQUIRED_EVIDENCE',
            durationMs: 0,
            reason: `Tier ${tier} UI/high-risk change requires commit-bound runtime evidence (--runtime-meta <run-meta.json>).`,
        });
    }
    const perfRequired = Boolean(rawOpts.requirePerf) ||
        (tier === 3 && (classification.surfaces.perfHotPathTouch || classification.surfaces.databaseTouch));
    if (rawOpts.perfEvidencePath) {
        const pStart = Date.now();
        const pf = await validatePerfEvidence({
            filePath: rawOpts.perfEvidencePath,
            candidateShort: git.candidateCommitShort,
            candidateFull: git.candidateCommitFull,
        });
        artifactChecksums.push(pf.checksum);
        perfConfig = pf.config;
        checks.push({
            name: 'performanceRegression',
            verdict: pf.verdict,
            code: pf.code,
            durationMs: Date.now() - pStart,
            reason: pf.reason,
        });
    }
    else if (!perfRequired) {
        checks.push({
            name: 'performanceRegression',
            verdict: 'NOT_APPLICABLE',
            code: null,
            durationMs: 0,
            reason: tier === 1
                ? 'NOT_APPLICABLE justification: Tier 1 lightweight change touches no performance-sensitive code paths.'
                : 'NOT_APPLICABLE justification: Change did not trigger mandatory high-risk performance benchmarking.',
        });
    }
    else {
        checks.push({
            name: 'performanceRegression',
            verdict: 'UNVERIFIED',
            code: 'MISSING_REQUIRED_EVIDENCE',
            durationMs: 0,
            reason: `Tier ${tier} change touches query/rendering/hot-path surface and requires commit-bound performance evidence (--perf-evidence <json>).`,
        });
    }
    const independentReviewRequired = tier >= 2 || specCriteria.length > 0;
    if (rawOpts.independentReviewPath) {
        const revStart = Date.now();
        const rev = await validateIndependentReview({
            filePath: rawOpts.independentReviewPath,
            candidateShort: git.candidateCommitShort,
            candidateFull: git.candidateCommitFull,
            specCriteria,
            implementerContext: rawOpts.implementerContext ?? null,
            tier,
        });
        artifactChecksums.push(rev.checksum);
        acceptanceCriteriaMatrix = rev.acMatrix;
        reviewerFindings = rev.findings;
        checks.push({
            name: 'independentReviewAndAc',
            verdict: rev.verdict,
            code: rev.code,
            durationMs: Date.now() - revStart,
            reason: rev.reason,
        });
    }
    else if (!independentReviewRequired) {
        checks.push({
            name: 'independentReviewAndAc',
            verdict: 'NOT_APPLICABLE',
            code: null,
            durationMs: 0,
            reason: 'NOT_APPLICABLE justification: Tier 1 lightweight change with no formal spec ACs allows streamlined self-check.',
        });
    }
    else {
        acceptanceCriteriaMatrix = specCriteria.map((ac) => ({
            id: ac.id,
            requirement: ac.text,
            verdict: 'UNVERIFIED',
            evidence: 'Independent fresh-context review attestation (--independent-review) was not provided.',
        }));
        checks.push({
            name: 'independentReviewAndAc',
            verdict: 'UNVERIFIED',
            code: 'MISSING_REQUIRED_EVIDENCE',
            durationMs: 0,
            reason: `Tier ${tier} change requires fresh-context independent review attestation (--independent-review <json>) bound to ${git.candidateCommitShort}.`,
        });
    }
    const automatedVerdict = combineVerdicts(checks);
    const totalDurationMs = Date.now() - startedAt;
    let tokenTelemetry = null;
    let tokenTelemetryNote = 'Unavailable from local CLI (no provider token API exposed to shell script)';
    if (rawOpts.tokenTelemetryPath && existsSync(rawOpts.tokenTelemetryPath)) {
        try {
            const telPath = path.resolve(rawOpts.tokenTelemetryPath);
            tokenTelemetry = parseJsonText(await readFile(telPath, 'utf8'), telPath);
            tokenTelemetryNote = `Loaded from ${path.basename(rawOpts.tokenTelemetryPath)}`;
        }
        catch {
            tokenTelemetryNote = 'Invalid token telemetry JSON';
        }
    }
    const report = {
        schemaVersion: 1,
        system: 'codewithnabi-engineering-system',
        version: REVIEW_GATE_VERSION,
        runId,
        generatedAtUtc: new Date().toISOString(),
        repoRoot,
        git,
        classification,
        automatedVerdict,
        humanApprovalStatus: 'PENDING_HUMAN_APPROVAL',
        approvalBriefRequired: tier === 3 ||
            classification.approvalGatesTriggered.length > 0 ||
            Boolean(classification.tierOverride),
        checks,
        acceptanceCriteria: specCriteria,
        acceptanceCriteriaMatrix,
        executedCommands,
        runtimeConfig,
        perfConfig,
        artifactChecksums,
        reviewerFindings,
        telemetry: {
            totalDurationMs,
            tokenTelemetry,
            tokenTelemetryNote,
        },
        safetyBoundary: {
            autoPush: false,
            autoMerge: false,
            autoPublishPr: false,
            autoDeploy: false,
        },
    };
    if (rawOpts.outDir) {
        const outDir = path.resolve(rawOpts.outDir);
        await mkdir(outDir, { recursive: true });
        await writeFile(path.join(outDir, 'review-gate.json'), `${JSON.stringify(report, null, 2)}\n`);
        await writeFile(path.join(outDir, 'review-gate-report.md'), renderReviewGateMarkdown(report));
        await writeFile(path.join(outDir, 'pr-description.md'), renderPrDescriptionMarkdown(report));
        if (report.approvalBriefRequired) {
            await writeFile(path.join(outDir, 'approval-brief.md'), renderApprovalBriefMarkdown(report));
        }
    }
    return report;
}
function parseReviewCliArgs(argv) {
    let json = false;
    let repoRoot;
    let baseRef;
    let headRef;
    let specPath;
    let analyzeCmd;
    let testCmd;
    let dbCmd;
    let runtimeMetaPath;
    let perfEvidencePath;
    let independentReviewPath;
    let implementerContext;
    let tokenTelemetryPath;
    let escalateTier;
    let downgradeTier;
    let downgradeReason;
    let downgradeApprovedBy;
    let maxLines;
    let strictWarnings = false;
    let requirePerf = false;
    let outDir;
    for (let i = 0; i < argv.length; i += 1) {
        const t = argv[i];
        if (t === undefined)
            continue;
        if (t === '-h' || t === '--help')
            return { help: true };
        if (t === '--repo') {
            repoRoot = requireFlagValue(argv, i, t);
            i += 1;
        }
        else if (t === '--base') {
            baseRef = requireFlagValue(argv, i, t);
            i += 1;
        }
        else if (t === '--head') {
            headRef = requireFlagValue(argv, i, t);
            i += 1;
        }
        else if (t === '--spec') {
            specPath = requireFlagValue(argv, i, t);
            i += 1;
        }
        else if (t === '--analyze-cmd') {
            analyzeCmd = requireFlagValue(argv, i, t);
            i += 1;
        }
        else if (t === '--test-cmd') {
            testCmd = requireFlagValue(argv, i, t);
            i += 1;
        }
        else if (t === '--db-cmd') {
            dbCmd = requireFlagValue(argv, i, t);
            i += 1;
        }
        else if (t === '--runtime-meta') {
            runtimeMetaPath = requireFlagValue(argv, i, t);
            i += 1;
        }
        else if (t === '--perf-evidence' || t === '--perf-compare') {
            perfEvidencePath = requireFlagValue(argv, i, t);
            i += 1;
        }
        else if (t === '--independent-review') {
            independentReviewPath = requireFlagValue(argv, i, t);
            i += 1;
        }
        else if (t === '--implementer-context') {
            implementerContext = requireFlagValue(argv, i, t);
            i += 1;
        }
        else if (t === '--token-telemetry') {
            tokenTelemetryPath = requireFlagValue(argv, i, t);
            i += 1;
        }
        else if (t === '--escalate-tier') {
            escalateTier = parseRiskTierFlag(requireFlagValue(argv, i, t), t);
            i += 1;
        }
        else if (t === '--downgrade-tier') {
            downgradeTier = parseRiskTierFlag(requireFlagValue(argv, i, t), t);
            i += 1;
        }
        else if (t === '--downgrade-reason') {
            downgradeReason = requireFlagValue(argv, i, t);
            i += 1;
        }
        else if (t === '--downgrade-approved-by') {
            downgradeApprovedBy = requireFlagValue(argv, i, t);
            i += 1;
        }
        else if (t === '--max-lines') {
            maxLines = parsePositiveIntFlag(requireFlagValue(argv, i, t), t);
            i += 1;
        }
        else if (t === '--strict-warnings') {
            strictWarnings = true;
        }
        else if (t === '--require-perf') {
            requirePerf = true;
        }
        else if (t === '--out-dir') {
            outDir = requireFlagValue(argv, i, t);
            i += 1;
        }
        else if (t === '--json') {
            json = true;
        }
        else {
            throw new ValidationError(`Unknown argument: ${t}`, 'INVALID_CLI_ARGUMENT');
        }
    }
    return {
        help: false,
        json,
        opts: {
            strictWarnings,
            requirePerf,
            ...(repoRoot !== undefined ? { repoRoot } : {}),
            ...(baseRef !== undefined ? { baseRef } : {}),
            ...(headRef !== undefined ? { headRef } : {}),
            ...(specPath !== undefined ? { specPath } : {}),
            ...(analyzeCmd !== undefined ? { analyzeCmd } : {}),
            ...(testCmd !== undefined ? { testCmd } : {}),
            ...(dbCmd !== undefined ? { dbCmd } : {}),
            ...(runtimeMetaPath !== undefined ? { runtimeMetaPath } : {}),
            ...(perfEvidencePath !== undefined ? { perfEvidencePath } : {}),
            ...(independentReviewPath !== undefined ? { independentReviewPath } : {}),
            ...(implementerContext !== undefined ? { implementerContext } : {}),
            ...(tokenTelemetryPath !== undefined ? { tokenTelemetryPath } : {}),
            ...(escalateTier !== undefined ? { escalateTier } : {}),
            ...(downgradeTier !== undefined ? { downgradeTier } : {}),
            ...(downgradeReason !== undefined ? { downgradeReason } : {}),
            ...(downgradeApprovedBy !== undefined ? { downgradeApprovedBy } : {}),
            ...(maxLines !== undefined ? { maxLines } : {}),
            ...(outDir !== undefined ? { outDir } : {}),
        },
    };
}
export async function runReviewGateCli(argv) {
    try {
        const parsed = parseReviewCliArgs(argv);
        if (parsed.help) {
            console.log('Usage: run_review_gate.sh [--repo <dir>] [--base HEAD~1] [--head HEAD] [--spec <spec.md>] [--analyze-cmd "<cmd>"] [--test-cmd "<cmd>"] [--db-cmd "<cmd>"] [--runtime-meta <run-meta.json>] [--perf-evidence <perf.json>] [--independent-review <review.json>] [--out-dir <dir>] [--json]');
            return 0;
        }
        const report = await runReviewGate(parsed.opts);
        if (parsed.json) {
            console.log(JSON.stringify(report, null, 2));
        }
        else {
            console.log(`${report.automatedVerdict}: ${report.classification.tierName} | ${report.git.baseCommitShort}..${report.git.candidateCommitShort} | humanApproval=${report.humanApprovalStatus} (${report.telemetry.totalDurationMs}ms)`);
            for (const c of report.checks) {
                if (c.verdict !== 'PASS' && c.verdict !== 'NOT_APPLICABLE') {
                    console.log(`  - ${c.name} [${c.verdict}${c.code ? ` / ${c.code}` : ''}]: ${c.reason}`);
                }
            }
        }
        if (report.automatedVerdict === 'FAIL')
            return 1;
        if (report.automatedVerdict === 'INCONCLUSIVE' || report.automatedVerdict === 'UNVERIFIED')
            return 2;
        return 0;
    }
    catch (err) {
        console.error(`ERROR: ${getErrorMessage(err)}`);
        return 1;
    }
}
if (isDirectRun(import.meta.url)) {
    const code = await runReviewGateCli(process.argv.slice(2));
    if (code !== 0)
        process.exitCode = code;
}
//# sourceMappingURL=gate.js.map