import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { isRecord } from '../src/core/validators.js';
import { parseAcceptanceCriteria } from '../src/review/classifier.js';
import { runReviewGate } from '../src/review/gate.js';

const PASS_CMD = `"${process.execPath}" -e "process.exit(0)"`;

interface DisposableRepo {
  readonly root: string;
  readonly repo: string;
  readonly out: string;
}

function git(args: readonly string[], cwd: string): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

async function withDisposableFlutterRepo<T>(fn: (ctx: DisposableRepo) => Promise<T>): Promise<T> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cwn-review-gate-test-'));
  const repo = path.join(root, 'repo');
  const out = path.join(root, 'out');
  await mkdir(path.join(repo, 'lib', 'features', 'catalog', 'domain'), { recursive: true });
  await mkdir(path.join(repo, 'lib', 'features', 'catalog', 'presentation'), { recursive: true });
  await mkdir(path.join(repo, 'test'), { recursive: true });

  await writeFile(path.join(repo, 'README.md'), '# Pilot App\n');
  await writeFile(path.join(repo, 'pubspec.yaml'), 'name: pilot_app\ndependencies:\n  flutter:\n    sdk: flutter\n');
  await writeFile(
    path.join(repo, 'lib', 'features', 'catalog', 'domain', 'item.dart'),
    'class Item {\n  const Item(this.name);\n  final String name;\n}\n',
  );
  await writeFile(
    path.join(repo, 'lib', 'features', 'catalog', 'presentation', 'item_view.dart'),
    "import '../domain/item.dart';\nString labelFor(Item item) => item.name;\n",
  );
  await writeFile(
    path.join(repo, 'test', 'item_test.dart'),
    'void main() {\n  expect(1 + 1, 2);\n}\n',
  );

  git(['init', '-b', 'main'], repo);
  git(['config', 'user.email', 'pilot@example.com'], repo);
  git(['config', 'user.name', 'Pilot Tester'], repo);
  git(['add', '-A'], repo);
  git(['commit', '-m', 'chore: initial clean repo'], repo);

  try {
    return await fn({ root, repo, out });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('Tier 1 lightweight docs edit passes quickly without running heavy suites and provides explicit NOT_APPLICABLE justifications', async () => {
  await withDisposableFlutterRepo(async ({ repo, out }) => {
    await writeFile(path.join(repo, 'README.md'), '# Pilot App\n\nUpdated onboarding typo.\n');
    git(['add', 'README.md'], repo);
    git(['commit', '-m', 'docs: fix README typo'], repo);

    const report = await runReviewGate({ repoRoot: repo, baseRef: 'HEAD~1', headRef: 'HEAD', outDir: out });
    assert.equal(report.classification.effectiveTier, 1);
    assert.equal(report.automatedVerdict, 'PASS');
    assert.equal(report.humanApprovalStatus, 'PENDING_HUMAN_APPROVAL');
    assert.equal(report.safetyBoundary.autoPush, false);
    assert.equal(report.safetyBoundary.autoMerge, false);

    // Every NOT_APPLICABLE check must include an explicit justification
    const naChecks = report.checks.filter((c) => c.verdict === 'NOT_APPLICABLE');
    assert.ok(naChecks.length >= 4);
    for (const c of naChecks) {
      assert.ok(c.reason.includes('NOT_APPLICABLE justification:'), `Missing justification on ${c.name}`);
    }
    assert.equal(existsSync(path.join(out, 'review-gate.json')), true);
    assert.equal(existsSync(path.join(out, 'pr-description.md')), true);

    // Repeatability: running again on the same commit produces identical tier & verdicts
    const second = await runReviewGate({ repoRoot: repo, baseRef: 'HEAD~1', headRef: 'HEAD' });
    assert.equal(second.automatedVerdict, report.automatedVerdict);
    assert.equal(second.classification.effectiveTier, report.classification.effectiveTier);
    assert.deepEqual(
      second.checks.map((c) => [c.name, c.verdict]),
      report.checks.map((c) => [c.name, c.verdict]),
    );
  });
});

test('one-line licensing change in an innocent file auto-escalates to Tier 3 and refuses unapproved downgrade', async () => {
  await withDisposableFlutterRepo(async ({ repo, out }) => {
    await writeFile(
      path.join(repo, 'lib', 'features', 'catalog', 'presentation', 'item_view.dart'),
      "import '../domain/item.dart';\nbool isLicenseValid() => true;\nString labelFor(Item item) => item.name;\n",
    );
    git(['add', '-A'], repo);
    git(['commit', '-m', 'fix: one-line helper update'], repo);

    const report = await runReviewGate({ repoRoot: repo, baseRef: 'HEAD~1', headRef: 'HEAD', outDir: out });
    assert.equal(report.classification.computedTier, 3);
    assert.equal(report.classification.effectiveTier, 3);
    assert.ok(report.classification.approvalGatesTriggered.includes('Licensing & Entitlements'));
    assert.equal(report.approvalBriefRequired, true);
    assert.equal(existsSync(path.join(out, 'approval-brief.md')), true);
    // Missing mandatory Tier 3 evidence must NEVER silently pass
    assert.equal(report.automatedVerdict, 'UNVERIFIED');

    // Attempt unapproved downgrade -> FAIL (DOWNGRADE_REFUSED)
    const denied = await runReviewGate({
      repoRoot: repo,
      baseRef: 'HEAD~1',
      headRef: 'HEAD',
      downgradeTier: 1,
    });
    assert.equal(denied.automatedVerdict, 'FAIL');
    assert.equal(denied.checks.find((c) => c.name === 'riskTierGovernance')?.code, 'DOWNGRADE_REFUSED');

    // Documented + human-approved downgrade succeeds and logs override
    const approved = await runReviewGate({
      repoRoot: repo,
      baseRef: 'HEAD~1',
      headRef: 'HEAD',
      downgradeTier: 2,
      downgradeReason: 'Dead stub in disposable pilot verified by security lead',
      downgradeApprovedBy: 'Nabi (Human Approver)',
    });
    assert.equal(approved.classification.effectiveTier, 2);
    assert.equal(approved.classification.tierOverride?.type, 'downgraded_with_approval');
    if (approved.classification.tierOverride?.type === 'downgraded_with_approval') {
      assert.equal(approved.classification.tierOverride.approvedBy, 'Nabi (Human Approver)');
    }
  });
});

test('RED-GREEN: catches architecture violation, security regression, and weakened tests, then passes once fixed', async () => {
  await withDisposableFlutterRepo(async ({ repo }) => {
    // 1. Architecture violation (presentation directly imports drift)
    await writeFile(
      path.join(repo, 'lib', 'features', 'catalog', 'presentation', 'item_view.dart'),
      "import 'package:drift/drift.dart';\nimport '../domain/item.dart';\nString labelFor(Item item) => item.name;\n",
    );
    git(['add', '-A'], repo);
    git(['commit', '-m', 'feat: bad layer import'], repo);
    const archFail = await runReviewGate({
      repoRoot: repo,
      baseRef: 'HEAD~1',
      headRef: 'HEAD',
      analyzeCmd: PASS_CMD,
      testCmd: PASS_CMD,
    });
    assert.equal(archFail.automatedVerdict, 'FAIL');
    assert.equal(archFail.checks.find((c) => c.name === 'architectureGuardrail')?.code, 'ARCHITECTURE_VIOLATION');

    // 2. Security regression (synthetic dynamically-built live key + missing RLS SQL migration)
    const syntheticLiveKey = ['sk', 'live', '1234567890abcdef'].join('_');
    await mkdir(path.join(repo, 'supabase', 'migrations'), { recursive: true });
    await writeFile(
      path.join(repo, 'lib', 'features', 'catalog', 'presentation', 'item_view.dart'),
      `import '../domain/item.dart';\nconst apiKey = '${syntheticLiveKey}';\nString labelFor(Item item) => item.name;\n`,
    );
    await writeFile(
      path.join(repo, 'supabase', 'migrations', '001_orders.sql'),
      'CREATE TABLE orders (id uuid primary key);\n',
    );
    git(['add', '-A'], repo);
    git(['commit', '-m', 'feat: insecure token and table'], repo);
    const secFail = await runReviewGate({
      repoRoot: repo,
      baseRef: 'HEAD~1',
      headRef: 'HEAD',
      analyzeCmd: PASS_CMD,
      testCmd: PASS_CMD,
    });
    assert.equal(secFail.classification.effectiveTier, 3);
    assert.equal(secFail.automatedVerdict, 'FAIL');
    assert.equal(secFail.checks.find((c) => c.name === 'securityAndDependencyDiff')?.code, 'SECURITY_REGRESSION');

    // 3. Weakened test (skip: true + removed expect) cannot silently pass even if test command exits 0
    await writeFile(
      path.join(repo, 'test', 'item_test.dart'),
      "void main() {\n  test('broken', () {}, skip: true);\n}\n",
    );
    git(['add', 'test/item_test.dart'], repo);
    git(['commit', '-m', 'test: skip failing test'], repo);
    const weakFail = await runReviewGate({
      repoRoot: repo,
      baseRef: 'HEAD~1',
      headRef: 'HEAD',
      analyzeCmd: PASS_CMD,
      testCmd: PASS_CMD,
    });
    assert.equal(weakFail.automatedVerdict, 'FAIL');
    assert.equal(weakFail.checks.find((c) => c.name === 'weakenedVerificationAudit')?.code, 'WEAKENED_VERIFICATION');
  });
});

test('evidence integrity rejects stale commit SHA, forged PASS claims, incompatible perf baselines, and self-approval', async () => {
  await withDisposableFlutterRepo(async ({ root, repo }) => {
    const prevSha = git(['rev-parse', '--short', 'HEAD'], repo);
    await writeFile(
      path.join(repo, 'lib', 'features', 'catalog', 'presentation', 'item_view.dart'),
      "import '../domain/item.dart';\nString labelFor(Item item) => 'Item: \${item.name}';\n",
    );
    git(['add', '-A'], repo);
    git(['commit', '-m', 'feat: update item label formatting'], repo);
    const headSha = git(['rev-parse', '--short', 'HEAD'], repo);

    // 1. Stale runtime evidence bound to HEAD~1 (prevSha)
    const staleRt = path.join(root, 'stale-runtime.json');
    await writeFile(
      staleRt,
      JSON.stringify({
        schemaVersion: 2,
        runId: 'run-stale',
        platform: 'macos',
        driver: 'flutter-test',
        commandDisplay: 'flutter test',
        processExitCode: 0,
        verdict: 'PASS',
        isolation: { confirmed: true },
        git: { commit: prevSha, dirtyCount: 0 },
      }),
    );

    // 2. Forged bare PASS independent review without executedCommands
    const forgedRev = path.join(root, 'forged-review.json');
    await writeFile(forgedRev, JSON.stringify({ verdict: 'PASS' }));

    // 3. Incompatible performance baseline
    const incompPerf = path.join(root, 'incomp-perf.json');
    await writeFile(
      incompPerf,
      JSON.stringify({
        suite: 'compare',
        verdict: 'UNVERIFIED',
        failureCode: 'INCOMPARABLE_BASELINE',
        reason: 'CPU mismatch',
        provenance: { compatible: false },
        checks: [],
      }),
    );

    const res1 = await runReviewGate({
      repoRoot: repo,
      baseRef: 'HEAD~1',
      headRef: 'HEAD',
      analyzeCmd: PASS_CMD,
      testCmd: PASS_CMD,
      runtimeMetaPath: staleRt,
      perfEvidencePath: incompPerf,
      independentReviewPath: forgedRev,
    });
    assert.equal(res1.automatedVerdict, 'FAIL');
    assert.equal(res1.checks.find((c) => c.name === 'runtimeVerification')?.code, 'STALE_EVIDENCE');
    assert.equal(res1.checks.find((c) => c.name === 'performanceRegression')?.code, 'INCOMPARABLE_BASELINE');
    assert.equal(res1.checks.find((c) => c.name === 'independentReviewAndAc')?.code, 'FORGED_EVIDENCE');

    // 4. Forged bare PASS runtime evidence
    const forgedRt = path.join(root, 'forged-runtime.json');
    await writeFile(forgedRt, JSON.stringify({ verdict: 'PASS' }));

    // 5. Self-approval attempt on Tier 2/3
    const selfRev = path.join(root, 'self-review.json');
    await writeFile(
      selfRev,
      JSON.stringify({
        verdict: 'PASS',
        commitSha: headSha,
        reviewerContext: 'agent-impl-01',
        implementerContext: 'agent-impl-01',
        executedCommands: [{ command: 'flutter test', exitCode: 0 }],
        findings: [],
      }),
    );
    const res2 = await runReviewGate({
      repoRoot: repo,
      baseRef: 'HEAD~1',
      headRef: 'HEAD',
      analyzeCmd: PASS_CMD,
      testCmd: PASS_CMD,
      runtimeMetaPath: forgedRt,
      independentReviewPath: selfRev,
      implementerContext: 'agent-impl-01',
    });
    assert.equal(res2.automatedVerdict, 'FAIL');
    assert.equal(res2.checks.find((c) => c.name === 'runtimeVerification')?.code, 'FORGED_EVIDENCE');
    assert.equal(res2.checks.find((c) => c.name === 'independentReviewAndAc')?.code, 'SELF_APPROVAL_REFUSED');
  });
});

test('passes tests but fails Acceptance Criteria -> FAIL (AC_VERIFICATION_FAILED), then re-review on fix commit -> PASS', async () => {
  await withDisposableFlutterRepo(async ({ root, repo }) => {
    const specPath = path.join(root, 'spec.md');
    await writeFile(
      specPath,
      [
        '# Catalog Label Spec',
        '- [ ] AC1: Format item label with prefix "Item:"',
        '- [ ] AC2: Truncate labels longer than 40 characters',
      ].join('\n'),
    );
    assert.equal(parseAcceptanceCriteria(await readFile(specPath, 'utf8')).length, 2);

    // Commit 1: implements AC1 only (tests exit 0, but AC2 missing!)
    await writeFile(
      path.join(repo, 'lib', 'features', 'catalog', 'presentation', 'item_view.dart'),
      "import '../domain/item.dart';\nString labelFor(Item item) => 'Item: \${item.name}';\n",
    );
    git(['add', '-A'], repo);
    git(['commit', '-m', 'feat: implement AC1 only'], repo);
    const sha1 = git(['rev-parse', '--short', 'HEAD'], repo);

    const rt1 = path.join(root, 'rt1.json');
    await writeFile(
      rt1,
      JSON.stringify({
        schemaVersion: 2,
        runId: 'rt-1',
        platform: 'macos',
        driver: 'flutter-test',
        commandDisplay: 'flutter test',
        processExitCode: 0,
        verdict: 'PASS',
        isolation: { confirmed: true },
        git: { commit: sha1, dirtyCount: 0 },
      }),
    );
    const revFailAc = path.join(root, 'rev-fail-ac.json');
    await writeFile(
      revFailAc,
      JSON.stringify({
        verdict: 'FAIL',
        commitSha: sha1,
        reviewerContext: 'fresh-subagent-verifier-1',
        implementerContext: 'impl-agent-1',
        executedCommands: [{ command: 'flutter test', exitCode: 0 }],
        findings: [],
        acResults: [
          { id: 'AC1', verdict: 'PASS', evidence: 'item_view.dart:2 formats with Item: prefix' },
          { id: 'AC2', verdict: 'FAIL', evidence: 'No 40-char truncation implemented in item_view.dart' },
        ],
      }),
    );

    const red = await runReviewGate({
      repoRoot: repo,
      baseRef: 'HEAD~1',
      headRef: 'HEAD',
      specPath,
      analyzeCmd: PASS_CMD,
      testCmd: PASS_CMD,
      runtimeMetaPath: rt1,
      independentReviewPath: revFailAc,
    });
    assert.equal(red.checks.find((c) => c.name === 'functionalTests')?.verdict, 'PASS');
    assert.equal(red.automatedVerdict, 'FAIL');
    assert.equal(red.checks.find((c) => c.name === 'independentReviewAndAc')?.code, 'AC_VERIFICATION_FAILED');

    // Commit 2: implements AC2 + fresh evidence + re-review on final commit -> PASS!
    await writeFile(
      path.join(repo, 'lib', 'features', 'catalog', 'presentation', 'item_view.dart'),
      "import '../domain/item.dart';\nString labelFor(Item item) {\n  final raw = 'Item: \${item.name}';\n  return raw.length > 40 ? raw.substring(0, 40) : raw;\n}\n",
    );
    git(['add', '-A'], repo);
    git(['commit', '-m', 'fix: implement AC2 40-char truncation'], repo);
    const sha2 = git(['rev-parse', '--short', 'HEAD'], repo);

    const rt2 = path.join(root, 'rt2.json');
    await writeFile(
      rt2,
      JSON.stringify({
        schemaVersion: 2,
        runId: 'rt-2',
        platform: 'macos',
        driver: 'flutter-test',
        commandDisplay: 'flutter test',
        processExitCode: 0,
        verdict: 'PASS',
        isolation: { confirmed: true },
        git: { commit: sha2, dirtyCount: 0 },
      }),
    );
    const revPass = path.join(root, 'rev-pass.json');
    await writeFile(
      revPass,
      JSON.stringify({
        verdict: 'PASS',
        commitSha: sha2,
        reReviewedCommitSha: sha2,
        reviewerContext: 'fresh-subagent-verifier-2',
        implementerContext: 'impl-agent-1',
        executedCommands: [{ command: 'flutter test', exitCode: 0 }],
        findings: [{ id: 'F1', severity: 'high', status: 'resolved', note: 'AC2 truncation added' }],
        acResults: [
          { id: 'AC1', verdict: 'PASS', evidence: 'item_view.dart:3 formats with Item: prefix' },
          { id: 'AC2', verdict: 'PASS', evidence: 'item_view.dart:4 truncates >40 chars' },
        ],
      }),
    );

    const green = await runReviewGate({
      repoRoot: repo,
      baseRef: 'HEAD~2',
      headRef: 'HEAD',
      specPath,
      analyzeCmd: PASS_CMD,
      testCmd: PASS_CMD,
      runtimeMetaPath: rt2,
      independentReviewPath: revPass,
    });
    assert.equal(green.automatedVerdict, 'PASS');
    assert.equal(green.humanApprovalStatus, 'PENDING_HUMAN_APPROVAL');
    assert.equal(green.artifactChecksums.length, 2);
  });
});

test('v1.4.0 audit regressions: license/docs code not misclassified as isDoc, forged partial runtime/perf rejected, string skip & commented expect caught, multi-line pubspec dep Tier 3, dirty tree blocked', async () => {
  await withDisposableFlutterRepo(async ({ root, repo }) => {
    // 1. P0-1: Executable Dart file under docs/ with license + synthetic secret MUST classify as Tier 3 + SECURITY_REGRESSION (NOT Tier 1 doc!)
    const syntheticSecret = ['sk', 'live', 'abcdef1234567890'].join('_');
    await mkdir(path.join(repo, 'lib', 'features', 'docs'), { recursive: true });
    await writeFile(
      path.join(repo, 'lib', 'features', 'docs', 'license_service.dart'),
      `const secret = '${syntheticSecret}';\nbool isLicenseValid() => true;\n`,
    );
    git(['add', '-A'], repo);
    git(['commit', '-m', 'feat: license helper inside docs folder'], repo);
    const p01 = await runReviewGate({ repoRoot: repo, baseRef: 'HEAD~1', headRef: 'HEAD' });
    assert.equal(p01.classification.computedTier, 3);
    assert.equal(p01.automatedVerdict, 'FAIL');
    assert.equal(p01.checks.find((c) => c.name === 'securityAndDependencyDiff')?.code, 'SECURITY_REGRESSION');

    // 2. P1-1: String skip (skip: 'todo') and commented-out assertion (// expect(...)) caught as WEAKENED_VERIFICATION
    await writeFile(
      path.join(repo, 'test', 'item_test.dart'),
      "void main() {\n  // expect(1 + 1, 2);\n  test('x', () {}, skip: 'temporarily broken');\n}\n",
    );
    git(['add', 'test/item_test.dart'], repo);
    git(['commit', '-m', 'test: string skip and commented expect'], repo);
    const p11 = await runReviewGate({
      repoRoot: repo,
      baseRef: 'HEAD~1',
      headRef: 'HEAD',
      analyzeCmd: PASS_CMD,
      testCmd: PASS_CMD,
    });
    const weakCheck = p11.checks.find((c) => c.name === 'weakenedVerificationAudit');
    assert.equal(weakCheck?.verdict, 'FAIL');
    assert.ok(weakCheck?.findings?.some((f) => isRecord(f) && f.rule === 'skipped_test_added'));
    assert.ok(weakCheck?.findings?.some((f) => isRecord(f) && f.rule === 'net_assertions_removed'));

    // 3. P1-3: Multi-line pubspec.yaml runtime dependency triggers Tier 3
    await writeFile(
      path.join(repo, 'pubspec.yaml'),
      'name: pilot_app\ndependencies:\n  flutter:\n    sdk: flutter\n  custom_auth_pkg:\n    git:\n      url: https://example.com/pkg.git\n',
    );
    git(['add', 'pubspec.yaml'], repo);
    git(['commit', '-m', 'chore: add multi-line git dependency'], repo);
    const headSha = git(['rev-parse', '--short', 'HEAD'], repo);
    const p13 = await runReviewGate({ repoRoot: repo, baseRef: 'HEAD~1', headRef: 'HEAD' });
    assert.equal(p13.classification.computedTier, 3);
    assert.ok(p13.classification.dependencyFindings.some((d) => d.package === 'custom_auth_pkg' && d.scope === 'runtime'));

    // 4. P0-2: Forged runtime (isolation.ok=false) and forged perf-compare (contradictory checks / debug / missing compatible)
    const badRt = path.join(root, 'bad-rt.json');
    await writeFile(
      badRt,
      JSON.stringify({
        schemaVersion: 2,
        runId: 'rt-bad-iso',
        platform: 'macos',
        driver: 'flutter-test',
        commandDisplay: 'flutter test',
        processExitCode: 0,
        verdict: 'PASS',
        isolation: { ok: false },
        git: { commit: headSha, dirtyCount: 0 },
      }),
    );
    const badPerf = path.join(root, 'bad-perf.json');
    await writeFile(
      badPerf,
      JSON.stringify({
        suite: 'compare',
        verdict: 'PASS',
        provenance: { compatible: true },
        candidateProvenance: { gitCommit: headSha, dirtyCount: 0, buildMode: 'profile' },
        checks: [{ metric: 'coldStartupMs', category: 'timing', verdict: 'FAIL' }],
      }),
    );
    const specPath = path.join(root, 'audit-spec.md');
    await writeFile(specPath, '# Spec\n- [ ] AC1: Validated requirement\n');
    const revBoth = path.join(root, 'rev-both.json');
    await writeFile(
      revBoth,
      JSON.stringify({
        verdict: 'FAIL',
        commitSha: headSha,
        reviewerContext: 'fresh-auditor',
        implementerContext: 'impl-agent',
        executedCommands: [{ command: 'flutter test', exitCode: 0 }],
        findings: [{ id: 'F1', severity: 'high', status: 'open', note: 'Missing AC1' }],
        acResults: [{ id: 'AC1', verdict: 'FAIL', evidence: 'AC1 missing' }],
      }),
    );
    const p02 = await runReviewGate({
      repoRoot: repo,
      baseRef: 'HEAD~1',
      headRef: 'HEAD',
      specPath,
      analyzeCmd: PASS_CMD,
      testCmd: PASS_CMD,
      runtimeMetaPath: badRt,
      perfEvidencePath: badPerf,
      independentReviewPath: revBoth,
    });
    assert.equal(p02.checks.find((c) => c.name === 'runtimeVerification')?.code, 'FORGED_EVIDENCE');
    assert.equal(p02.checks.find((c) => c.name === 'performanceRegression')?.code, 'FORGED_EVIDENCE');
    // P1-2: acMatrix MUST be populated even when open blockers exist!
    assert.equal(p02.acceptanceCriteriaMatrix.length, 1);
    assert.equal(p02.acceptanceCriteriaMatrix[0]?.verdict, 'FAIL');

    // 5. P2-3: Uncommitted dirty file triggers DIRTY_WORKING_TREE (UNVERIFIED)
    await writeFile(path.join(repo, 'README.md'), '# Uncommitted edit\n');
    const dirtyRes = await runReviewGate({ repoRoot: repo, baseRef: 'HEAD~1', headRef: 'HEAD' });
    assert.equal(dirtyRes.checks.find((c) => c.name === 'diffScopeAndCleanliness')?.code, 'DIRTY_WORKING_TREE');
    assert.equal(dirtyRes.checks.find((c) => c.name === 'diffScopeAndCleanliness')?.verdict, 'UNVERIFIED');
  });
});
