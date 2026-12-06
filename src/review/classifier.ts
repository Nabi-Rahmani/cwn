/**
 * Zero-dependency git diff analyzer, behavior- & impact-based risk tier classifier,
 * security/dependency/weakened-test diff scanner, and Acceptance Criteria parser.
 */

import { execFileSync } from 'node:child_process';
import type { RiskTier } from '../core/contracts.js';

export interface DiffLineEntry {
  readonly line: number;
  readonly text: string;
}

export interface CollectedDiffFile {
  readonly path: string;
  readonly status: string;
  readonly previousPath: string | null;
  additions: number;
  deletions: number;
  readonly addedLines: DiffLineEntry[];
  readonly removedLines: DiffLineEntry[];
}

export interface GitDiffCollection {
  readonly branch: string;
  readonly baseCommitFull: string;
  readonly baseCommitShort: string;
  readonly candidateCommitFull: string;
  readonly candidateCommitShort: string;
  readonly dirtyCount: number;
  readonly dirtyFiles: readonly string[];
  readonly files: readonly CollectedDiffFile[];
  readonly summary: {
    readonly filesChanged: number;
    readonly additions: number;
    readonly deletions: number;
  };
}

export interface ParsedAcceptanceCriterion {
  readonly id: string;
  readonly text: string;
}

export interface SecurityDiffFinding {
  readonly code: 'SECURITY_REGRESSION';
  readonly rule: string;
  readonly severity: 'critical' | 'high';
  readonly file: string;
  readonly line: number;
  readonly message: string;
}

export interface DependencyDiffFinding {
  readonly file: string;
  readonly line: number;
  readonly package: string;
  readonly scope: 'runtime' | 'dev';
  readonly severity: 'high' | 'medium';
  readonly message: string;
}

export interface WeakenedVerificationDiffFinding {
  readonly code: 'WEAKENED_VERIFICATION';
  readonly rule: string;
  readonly severity: 'critical' | 'high';
  readonly file: string;
  readonly line: number;
  readonly message: string;
}

export type TierOverrideRecord =
  | {
      readonly type: 'escalated';
      readonly from: RiskTier;
      readonly to: RiskTier;
    }
  | {
      readonly type: 'downgraded_with_approval';
      readonly from: RiskTier;
      readonly to: RiskTier;
      readonly reason: string;
      readonly approvedBy: string;
    };

export interface RiskAnalysisResult {
  readonly computedTier: RiskTier;
  readonly effectiveTier: RiskTier;
  readonly tierName: string;
  readonly tierOverride: TierOverrideRecord | null;
  readonly downgradeError: { readonly code: 'DOWNGRADE_REFUSED'; readonly message: string } | null;
  readonly riskReasons: readonly string[];
  readonly docsOrCosmeticOnly: boolean;
  readonly surfaces: {
    readonly dartCodeTouch: boolean;
    readonly executableCodeTouch: boolean;
    readonly databaseTouch: boolean;
    readonly uiRuntimeTouch: boolean;
    readonly perfHotPathTouch: boolean;
  };
  readonly specialistLenses: readonly string[];
  readonly approvalGatesTriggered: readonly string[];
  readonly securityFindings: readonly SecurityDiffFinding[];
  readonly dependencyFindings: readonly DependencyDiffFinding[];
  readonly weakenedVerificationFindings: readonly WeakenedVerificationDiffFinding[];
}

function gitExec(args: readonly string[], cwd: string): string {
  return execFileSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 20 * 1024 * 1024,
  });
}

function assertSafeGitRef(ref: string, label: string): void {
  if (typeof ref !== 'string' || !ref.trim() || ref.trim().startsWith('-')) {
    throw new Error(`Invalid git ${label} ref: "${ref}"`);
  }
}

export function collectGitDiff({
  repoRoot,
  baseRef = 'HEAD~1',
  headRef = 'HEAD',
}: {
  readonly repoRoot: string;
  readonly baseRef?: string;
  readonly headRef?: string;
}): GitDiffCollection {
  assertSafeGitRef(baseRef, 'base');
  assertSafeGitRef(headRef, 'head');
  const candidateCommitFull = gitExec(['rev-parse', headRef], repoRoot).trim();
  const candidateCommitShort = gitExec(['rev-parse', '--short', headRef], repoRoot).trim();

  let baseCommitFull: string;
  let baseCommitShort: string;
  let diffRange = `${baseRef}..${headRef}`;
  try {
    baseCommitFull = gitExec(['rev-parse', baseRef], repoRoot).trim();
    baseCommitShort = gitExec(['rev-parse', '--short', baseRef], repoRoot).trim();
  } catch {
    baseCommitFull = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
    baseCommitShort = 'empty-tree';
    diffRange = `${baseCommitFull}..${candidateCommitFull}`;
  }

  let branch = 'HEAD';
  try {
    branch = gitExec(['rev-parse', '--abbrev-ref', headRef], repoRoot).trim();
  } catch {
    branch = 'detached';
  }

  const porcelain = gitExec(['status', '--porcelain'], repoRoot).trim();
  const dirtyFiles = porcelain
    ? porcelain
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
    : [];

  const nameStatusRaw = gitExec(['-c', 'core.quotepath=false', 'diff', '--name-status', diffRange], repoRoot).trim();
  const numstatRaw = gitExec(['-c', 'core.quotepath=false', 'diff', '--numstat', diffRange], repoRoot).trim();
  const unifiedRaw = gitExec(['-c', 'core.quotepath=false', 'diff', '--unified=0', '--no-color', diffRange], repoRoot);

  const fileMap = new Map<string, CollectedDiffFile>();
  if (nameStatusRaw) {
    for (const line of nameStatusRaw.split('\n')) {
      if (!line.trim()) continue;
      const parts = line.split('\t');
      const rawStatus = parts[0];
      if (!rawStatus) continue;
      const status = rawStatus.charAt(0);
      const filePath = status === 'R' || status === 'C' ? parts[2] : parts[1];
      if (!filePath) continue;
      fileMap.set(filePath, {
        path: filePath,
        status,
        previousPath: status === 'R' || status === 'C' ? (parts[1] ?? null) : null,
        additions: 0,
        deletions: 0,
        addedLines: [],
        removedLines: [],
      });
    }
  }

  if (numstatRaw) {
    for (const line of numstatRaw.split('\n')) {
      if (!line.trim()) continue;
      const parts = line.split('\t');
      const adds = parts[0] === '-' ? 0 : Number(parts[0]) || 0;
      const dels = parts[1] === '-' ? 0 : Number(parts[1]) || 0;
      const filePath = parts[parts.length - 1];
      const existing = filePath ? fileMap.get(filePath) : undefined;
      if (existing) {
        existing.additions = adds;
        existing.deletions = dels;
      }
    }
  }

  let currentFile: CollectedDiffFile | null = null;
  let newLineNum = 0;
  let oldLineNum = 0;
  for (const line of unifiedRaw.split('\n')) {
    if (line.startsWith('diff --git ')) {
      currentFile = null;
      continue;
    }
    if (line.startsWith('+++ b/')) {
      const p = line.slice(6).trim();
      currentFile = fileMap.get(p) ?? null;
      continue;
    }
    if (line.startsWith('--- a/') && !currentFile) {
      const p = line.slice(6).trim();
      currentFile = fileMap.get(p) ?? null;
      continue;
    }
    const hunk = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk && hunk[1] !== undefined && hunk[2] !== undefined) {
      oldLineNum = Number(hunk[1]);
      newLineNum = Number(hunk[2]);
      continue;
    }
    if (!currentFile) continue;
    if (line.startsWith('+') && !line.startsWith('+++')) {
      currentFile.addedLines.push({ line: newLineNum, text: line.slice(1) });
      newLineNum += 1;
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      currentFile.removedLines.push({ line: oldLineNum, text: line.slice(1) });
      oldLineNum += 1;
    }
  }

  const files = [...fileMap.values()];
  const totalAdditions = files.reduce((acc, f) => acc + f.additions, 0);
  const totalDeletions = files.reduce((acc, f) => acc + f.deletions, 0);

  return {
    branch,
    baseCommitFull,
    baseCommitShort,
    candidateCommitFull,
    candidateCommitShort,
    dirtyCount: dirtyFiles.length,
    dirtyFiles,
    files,
    summary: {
      filesChanged: files.length,
      additions: totalAdditions,
      deletions: totalDeletions,
    },
  };
}

export function parseAcceptanceCriteria(specText: string | null | undefined): ParsedAcceptanceCriterion[] {
  if (!specText || typeof specText !== 'string') return [];
  const seen = new Set<string>();
  const criteria: ParsedAcceptanceCriterion[] = [];

  for (const rawLine of specText.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;

    const tableMatch = line.match(/^\|\s*(AC\d+|L\d+)\s*\|\s*([^|]+?)\s*\|/i);
    if (tableMatch && tableMatch[1] !== undefined && tableMatch[2] !== undefined) {
      const id = tableMatch[1].toUpperCase();
      if (!seen.has(id)) {
        seen.add(id);
        criteria.push({ id, text: tableMatch[2].trim() });
      }
      continue;
    }

    const bulletMatch = line.match(
      /^(?:[-*]|\d+\.)\s*(?:\[[ xX]\]\s*)?(?:\*\*)?(AC\d+|L\d+)(?:\*\*)?[:\s—–-]+(.+)$/i,
    );
    if (bulletMatch && bulletMatch[1] !== undefined && bulletMatch[2] !== undefined) {
      const id = bulletMatch[1].toUpperCase();
      if (!seen.has(id)) {
        seen.add(id);
        criteria.push({ id, text: bulletMatch[2].trim() });
      }
    }
  }
  return criteria;
}

const DOC_ONLY_RE = /\.(md|mdx|txt|rst|svg|png|jpg|jpeg|gif|webp)$/i;
const ANCHORED_DOC_NAME_RE = /(^|\/)(README|CHANGELOG|LICENSE)(\.(md|txt|rst))?$/i;
const L10N_OR_ASSET_RE = /(\.arb$|(^|\/)(l10n|assets)\/.*\.(arb|json|svg|png|jpg|jpeg|webp|txt)$)/i;
const TEST_FILE_RE = /(^|\/)(test|tests|integration_test|test_driver)\//i;
const CODE_FILE_RE = /\.(dart|mjs|cjs|js|ts|tsx|py|rs|go|java|kt|swift|sql|sh|yaml|yml|json|toml)$/i;
const COMMENT_ONLY_LINE_RE = /^\s*(\/\/|#|\/\*|\*)/;

function isDocOrCosmeticFile(filePath: string): boolean {
  if (ANCHORED_DOC_NAME_RE.test(filePath)) return true;
  if (L10N_OR_ASSET_RE.test(filePath)) return true;
  if (CODE_FILE_RE.test(filePath)) return false;
  return DOC_ONLY_RE.test(filePath);
}

interface Tier3Rule {
  readonly id: string;
  readonly approvalGate: string;
  readonly lens: string;
  readonly pathRe: RegExp;
  readonly contentRe: RegExp | null;
  readonly reason: string;
}

const TIER3_BEHAVIOR_RULES: readonly Tier3Rule[] = [
  {
    id: 'licensing_entitlement',
    approvalGate: 'Licensing & Entitlements',
    lens: 'agents/security-engineer.md',
    pathRe: /(licen[cs]|entitlement|activation|subscription|trial)/i,
    contentRe:
      /\b(isLicenseValid|licenseKey|licenseStatus|entitlement|bypassLicense|verifyLicense|activationCode|trialExpired|subscriptionActive)\b/i,
    reason: 'Touches licensing, entitlements, activation, or subscription enforcement logic',
  },
  {
    id: 'authentication_security',
    approvalGate: 'Auth & Security',
    lens: 'agents/security-engineer.md',
    pathRe: /(^|\/|_|-)(auth|login|session|token|jwt|oauth|security|crypto|biometric)/i,
    contentRe:
      /\b(bypassAuth|jwt|oauth|passwordHash|accessToken|refreshToken|service_role|signInWithPassword|verifyJwt|biometric|flutter_secure_storage|secretKey)\b/i,
    reason: 'Touches authentication, credentials, tokens, or security boundary logic',
  },
  {
    id: 'rls_access_control',
    approvalGate: 'Auth / RLS Policies',
    lens: 'agents/supabase-flutter.md',
    pathRe: /(supabase\/migrations\/|supabase\/functions\/|rls|policy)/i,
    contentRe: /\b(ROW LEVEL SECURITY|CREATE POLICY|ALTER POLICY|DROP POLICY|auth\.uid\(\)|SECURITY DEFINER)\b/i,
    reason: 'Touches Supabase/PostgreSQL RLS policies, access control, or Edge Functions',
  },
  {
    id: 'payments_billing',
    approvalGate: 'Payments & Billing',
    lens: 'agents/monetization-expert.md',
    pathRe: /(payment|billing|checkout|stripe|invoice|refund|purchase|iap)/i,
    contentRe:
      /\b(processPayment|createCheckout|verifyReceipt|stripe|webhookSignature|chargeCustomer|refundAmount)\b/i,
    reason: 'Touches payments, billing, checkout, or financial transactions',
  },
  {
    id: 'database_migration_backup',
    approvalGate: 'Database Migrations & Backup/Restore',
    lens: 'agents/drift-expert.md',
    pathRe: /(migrations?\/|app_database\.dart|backup|restore|\.sql$)/i,
    contentRe:
      /\b(schemaVersion|MigrationStrategy|onUpgrade|CREATE TABLE|ALTER TABLE|DROP TABLE|DROP COLUMN|VACUUM INTO|wal_checkpoint|PRAGMA\s+user_version)\b/i,
    reason: 'Touches database schema, migrations, backup/restore, or SQLite WAL durability',
  },
  {
    id: 'printing_hardware',
    approvalGate: 'Printing & Physical Hardware',
    lens: 'agents/system-architect.md',
    pathRe: /(print|thermal|esc_pos|zpl|spooler|bluetooth|serial|usb_hid|scale)/i,
    contentRe: /\b(esc_pos|zpl|thermalPrinter|sendToPrinter|CWN_VIRTUAL_HARDWARE=false|serialPort|usbDevice)\b/i,
    reason: 'Touches printing, thermal/label hardware protocols, or physical device drivers',
  },
  {
    id: 'destructive_operations',
    approvalGate: 'Destructive Operations',
    lens: 'agents/security-engineer.md',
    pathRe: /(uninstall|wipe|purge|reset_db)/i,
    contentRe:
      /\b(DROP\s+TABLE|DROP\s+DATABASE|TRUNCATE\s+TABLE|rm\s+-rf|git\s+reset\s+--hard|wipeAllData|deleteAllUsers)\b/i,
    reason: 'Contains destructive data, schema, or filesystem operations',
  },
  {
    id: 'shared_core_or_ci_guardrails',
    approvalGate: 'Core Architecture / CI Guardrails',
    lens: 'agents/system-architect.md',
    pathRe:
      /(^|\/)(\.github\/workflows\/|analysis_options\.yaml|tool\/.*(check[-_]architecture|review[-_](gate|classifier)|ci\.sh)|lib\/core\/(contracts|database|security|auth))/i,
    contentRe: null,
    reason: 'Modifies shared core contracts, analyzer rules, or CI/architecture guardrails',
  },
];

const SECRET_PATTERNS: readonly { readonly id: string; readonly re: RegExp }[] = [
  {
    id: 'hardcoded_stripe_or_api_key',
    re: /\b(sk_live_[A-Za-z0-9]{12,}|pk_live_[A-Za-z0-9]{12,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})\b/,
  },
  { id: 'hardcoded_jwt', re: /['"]eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}['"]/ },
  { id: 'private_key_material', re: /-----BEGIN\s+(?:RSA\s+|EC\s+|OPENSSH\s+)?PRIVATE KEY-----/ },
  {
    id: 'hardcoded_secret_assignment',
    re: /\b(?:api_?key|api_?secret|client_?secret|db_?password|auth_?token|supabase_?service_?role_?key)\s*[:=]\s*['"][^'"]{8,}['"]/i,
  },
];

function toRiskTier(n: number): RiskTier | null {
  if (n === 1 || n === 2 || n === 3) return n;
  return null;
}

export function classifyRiskAndAnalyzeDiff({
  files,
  escalateTier = null,
  downgradeTier = null,
  downgradeReason = '',
  downgradeApprovedBy = '',
}: {
  readonly files: readonly CollectedDiffFile[];
  readonly escalateTier?: number | null;
  readonly downgradeTier?: number | null;
  readonly downgradeReason?: string;
  readonly downgradeApprovedBy?: string;
}): RiskAnalysisResult {
  let computedTier: RiskTier = 1;
  const riskReasons: string[] = [];
  const approvalGatesTriggered = new Set<string>();
  const specialistLenses = new Set<string>();
  const securityFindings: SecurityDiffFinding[] = [];
  const dependencyFindings: DependencyDiffFinding[] = [];
  const weakenedVerificationFindings: WeakenedVerificationDiffFinding[] = [];

  let databaseTouch = false;
  let uiRuntimeTouch = false;
  let perfHotPathTouch = false;
  let dartCodeTouch = false;
  let executableCodeTouch = false;
  let docsOrCosmeticOnly = files.length > 0;

  for (const file of files) {
    const p = file.path;
    const isTest = TEST_FILE_RE.test(p);
    const isDoc = isDocOrCosmeticFile(p);
    const addedText = file.addedLines.map((l) => l.text).join('\n');
    const removedText = file.removedLines.map((l) => l.text).join('\n');
    const combinedDiffText = `${addedText}\n${removedText}`;

    if (p.endsWith('.dart')) dartCodeTouch = true;
    if (!isDoc && CODE_FILE_RE.test(p)) {
      executableCodeTouch = true;
      docsOrCosmeticOnly = false;
    }

    for (const rule of TIER3_BEHAVIOR_RULES) {
      const pathHit = rule.pathRe.test(p);
      const contentHit = !isDoc && rule.contentRe !== null && rule.contentRe.test(combinedDiffText);
      if (pathHit || contentHit) {
        computedTier = 3;
        riskReasons.push(`Tier 3 [${rule.id}]: ${rule.reason} (${p})`);
        approvalGatesTriggered.add(rule.approvalGate);
        specialistLenses.add(rule.lens);
        if (rule.id === 'database_migration_backup' || rule.id === 'rls_access_control') {
          databaseTouch = true;
        }
      }
    }

    if (!isDoc) {
      if (/(^|\/)(lib\/|src\/|tool\/|bin\/)/i.test(p)) {
        if (computedTier < 2) computedTier = 2;
        riskReasons.push(`Tier 2 [feature_or_logic]: Application/tooling logic modified (${p})`);
        if (p.endsWith('.dart')) specialistLenses.add('agents/flutter-architect.md');
      }
      if (/presentation\/|screens?\/|components?\/|widgets?\/|router|navigation/i.test(p)) {
        if (computedTier < 2) computedTier = 2;
        uiRuntimeTouch = true;
        specialistLenses.add('agents/frontend-architect.md');
      }
      if (/providers?\/|controllers?\/|Notifier|Provider\(/i.test(`${p}\n${addedText}`)) {
        if (computedTier < 2) computedTier = 2;
        specialistLenses.add('agents/riverpod-expert.md');
      }
      if (
        /database|drift|repository|SELECT\s+|ListView|ScrollController|ProviderScope|main\.dart/i.test(
          `${p}\n${addedText}`,
        )
      ) {
        perfHotPathTouch = true;
        specialistLenses.add('agents/performance-engineer.md');
      }
      if (isTest) {
        if (computedTier < 2) computedTier = 2;
        specialistLenses.add('agents/testing-expert.md');
      }
    }

    if (/(^|\/)(pubspec\.yaml|package\.json|pyproject\.toml|Cargo\.toml)$/i.test(p)) {
      let inDevDeps = false;
      const ignoredYamlKeys = new Set([
        'sdk',
        'version',
        'description',
        'name',
        'publish_to',
        'environment',
        'flutter',
        'uses-material-design',
        'assets',
        'fonts',
        'git',
        'path',
        'url',
        'ref',
        'hosted',
      ]);
      for (const al of file.addedLines) {
        if (/^\s*dev_dependencies\s*:/i.test(al.text) || /"devDependencies"/.test(al.text)) {
          inDevDeps = true;
          continue;
        }
        if (/^\s*(dependencies|dependency_overrides)\s*:/i.test(al.text) || /"dependencies"/.test(al.text)) {
          inDevDeps = false;
          continue;
        }
        const depMatch =
          al.text.match(/^\s{2}([a-zA-Z0-9_@/-]+)\s*:/) ||
          al.text.match(/^\s*"([a-zA-Z0-9_@/-]+)"\s*:\s*"[^"]+"/);
        const pkgName = depMatch?.[1];
        if (pkgName && !ignoredYamlKeys.has(pkgName)) {
          const isRuntimeDep = !inDevDeps;
          dependencyFindings.push({
            file: p,
            line: al.line,
            package: pkgName,
            scope: isRuntimeDep ? 'runtime' : 'dev',
            severity: isRuntimeDep ? 'high' : 'medium',
            message: `${isRuntimeDep ? 'Runtime' : 'Dev'} dependency added/modified: ${pkgName}`,
          });
          specialistLenses.add('agents/dependency-review.md');
          if (isRuntimeDep) {
            computedTier = 3;
            approvalGatesTriggered.add('Runtime Dependencies');
            riskReasons.push(`Tier 3 [runtime_dependency]: Runtime dependency "${pkgName}" added/changed in ${p}`);
          } else if (computedTier < 2) {
            computedTier = 2;
            riskReasons.push(`Tier 2 [dev_dependency]: Dev dependency "${pkgName}" added/changed in ${p}`);
          }
        }
      }
    }

    if (!isDoc && !isTest) {
      for (const al of file.addedLines) {
        for (const sp of SECRET_PATTERNS) {
          if (sp.re.test(al.text)) {
            securityFindings.push({
              code: 'SECURITY_REGRESSION',
              rule: sp.id,
              severity: 'critical',
              file: p,
              line: al.line,
              message: `Potential hardcoded secret or credential detected (${sp.id}).`,
            });
            computedTier = 3;
            approvalGatesTriggered.add('Auth & Security');
            specialistLenses.add('agents/security-engineer.md');
          }
        }
        if (/SharedPreferences/i.test(addedText) && /\b(password|token|secret|apiKey|privateKey)\b/i.test(al.text)) {
          securityFindings.push({
            code: 'SECURITY_REGRESSION',
            rule: 'insecure_shared_preferences_secret',
            severity: 'critical',
            file: p,
            line: al.line,
            message: 'Sensitive credential/secret appears to be stored in SharedPreferences instead of secure storage.',
          });
          computedTier = 3;
          approvalGatesTriggered.add('Auth & Security');
        }
        if (/\b(?:customSelect|customStatement|rawQuery|execute)\s*\(\s*['"][^'"]*\$/.test(al.text)) {
          securityFindings.push({
            code: 'SECURITY_REGRESSION',
            rule: 'raw_sql_interpolation',
            severity: 'critical',
            file: p,
            line: al.line,
            message: 'Unparameterized SQL string interpolation detected (SQL injection risk).',
          });
          computedTier = 3;
          approvalGatesTriggered.add('Database Migrations & Backup/Restore');
        }
        if (/Text\s*\([^)]*\b(?:e|err|error|exception)\.toString\(\)/.test(al.text)) {
          securityFindings.push({
            code: 'SECURITY_REGRESSION',
            rule: 'raw_exception_in_ui',
            severity: 'high',
            file: p,
            line: al.line,
            message: 'Raw exception .toString() rendered directly in UI widget (leaks internals/PII).',
          });
        }
      }
      if (/\.sql$/i.test(p) && /CREATE\s+TABLE/i.test(addedText) && !/ENABLE\s+ROW\s+LEVEL\s+SECURITY/i.test(addedText)) {
        securityFindings.push({
          code: 'SECURITY_REGRESSION',
          rule: 'missing_rls_on_new_table',
          severity: 'critical',
          file: p,
          line: file.addedLines[0]?.line ?? 1,
          message: 'SQL migration creates table without ENABLE ROW LEVEL SECURITY.',
        });
        computedTier = 3;
        approvalGatesTriggered.add('Auth / RLS Policies');
      }
    }

    if (isTest) {
      if (file.status === 'D') {
        weakenedVerificationFindings.push({
          code: 'WEAKENED_VERIFICATION',
          rule: 'deleted_test_file',
          severity: 'high',
          file: p,
          line: 1,
          message: `Test file deleted (${p}) without explicit waiver.`,
        });
      }
      for (const al of file.addedLines) {
        if (
          /\bskip\s*:\s*(?:true|['"][^'"]+['"])|\b(?:test|it|describe)\.(?:skip|todo)\s*\(|\bx(?:it|test|describe)\s*\(|@Skip\s*\(/.test(
            al.text,
          )
        ) {
          weakenedVerificationFindings.push({
            code: 'WEAKENED_VERIFICATION',
            rule: 'skipped_test_added',
            severity: 'critical',
            file: p,
            line: al.line,
            message: 'Test execution was skipped/disabled in diff.',
          });
        }
        if (!COMMENT_ONLY_LINE_RE.test(al.text) && /\bFuture\.delayed\s*\(/.test(al.text)) {
          weakenedVerificationFindings.push({
            code: 'WEAKENED_VERIFICATION',
            rule: 'flaky_future_delayed_in_test',
            severity: 'high',
            file: p,
            line: al.line,
            message: 'Flaky Future.delayed sleep introduced in test file.',
          });
        }
      }
      const assertionRe = /\b(expect|expectLater|assert\.|verify\(|check\()\s*/;
      const removedAssertions = file.removedLines.filter(
        (l) => !COMMENT_ONLY_LINE_RE.test(l.text) && assertionRe.test(l.text),
      ).length;
      const addedAssertions = file.addedLines.filter(
        (l) => !COMMENT_ONLY_LINE_RE.test(l.text) && assertionRe.test(l.text),
      ).length;
      if (removedAssertions > 0 && addedAssertions < removedAssertions && file.status !== 'D') {
        weakenedVerificationFindings.push({
          code: 'WEAKENED_VERIFICATION',
          rule: 'net_assertions_removed',
          severity: 'high',
          file: p,
          line: file.removedLines.find((l) => assertionRe.test(l.text))?.line ?? 1,
          message: `Test assertions reduced (${removedAssertions} removed vs ${addedAssertions} added) in ${p}.`,
        });
      }
    } else if (!isDoc) {
      for (const al of file.addedLines) {
        if (/\/\/\s*ignore(?:_for_file)?\s*:/i.test(al.text)) {
          weakenedVerificationFindings.push({
            code: 'WEAKENED_VERIFICATION',
            rule: 'analyzer_ignore_added',
            severity: 'high',
            file: p,
            line: al.line,
            message: 'New analyzer lint suppression (// ignore) introduced in code diff.',
          });
        }
      }
      if (/analysis_options\.yaml$/i.test(p)) {
        for (const al of file.addedLines) {
          if (/:\s*(false|ignore)\b/i.test(al.text)) {
            weakenedVerificationFindings.push({
              code: 'WEAKENED_VERIFICATION',
              rule: 'analyzer_rule_weakened',
              severity: 'critical',
              file: p,
              line: al.line,
              message: 'Static analysis rule disabled or downgraded to ignore in analysis_options.yaml.',
            });
          }
        }
      }
    }
  }

  const uniqueReasons = [...new Set(riskReasons)];
  if (uniqueReasons.length === 0) {
    uniqueReasons.push(
      files.length === 0
        ? 'Tier 1 [empty_diff]: No files changed between base and head'
        : 'Tier 1 [docs_or_cosmetic]: Documentation, comments, or isolated cosmetic edits only',
    );
  }

  let effectiveTier: RiskTier = computedTier;
  let tierOverride: TierOverrideRecord | null = null;
  let downgradeError: { readonly code: 'DOWNGRADE_REFUSED'; readonly message: string } | null = null;

  if (escalateTier !== null && escalateTier !== undefined) {
    const reqTier = toRiskTier(Number(escalateTier));
    if (reqTier !== null && reqTier > effectiveTier) {
      effectiveTier = reqTier;
      tierOverride = { type: 'escalated', from: computedTier, to: effectiveTier };
      uniqueReasons.push(`Escalated from Tier ${computedTier} to Tier ${effectiveTier} via explicit --escalate-tier.`);
    }
  }

  if (downgradeTier !== null && downgradeTier !== undefined) {
    const reqTier = toRiskTier(Number(downgradeTier));
    if (reqTier !== null && reqTier < computedTier) {
      const hasReason = typeof downgradeReason === 'string' && downgradeReason.trim().length >= 10;
      const hasApprover = typeof downgradeApprovedBy === 'string' && downgradeApprovedBy.trim().length >= 2;
      if (!hasReason || !hasApprover) {
        downgradeError = {
          code: 'DOWNGRADE_REFUSED',
          message: `Refusing to downgrade computed Tier ${computedTier} to Tier ${reqTier} without both documented --downgrade-reason (>=10 chars) and explicit --downgrade-approved-by human approver.`,
        };
      } else {
        effectiveTier = reqTier;
        tierOverride = {
          type: 'downgraded_with_approval',
          from: computedTier,
          to: effectiveTier,
          reason: downgradeReason.trim(),
          approvedBy: downgradeApprovedBy.trim(),
        };
        approvalGatesTriggered.add('Risk Tier Downgrade');
      }
    }
  }

  const tierLabels: Readonly<Record<RiskTier, string>> = {
    1: 'Lightweight',
    2: 'Standard',
    3: 'Comprehensive',
  };

  return {
    computedTier,
    effectiveTier,
    tierName: `Tier ${effectiveTier} (${tierLabels[effectiveTier]})`,
    tierOverride,
    downgradeError,
    riskReasons: uniqueReasons,
    docsOrCosmeticOnly,
    surfaces: {
      dartCodeTouch,
      executableCodeTouch,
      databaseTouch,
      uiRuntimeTouch,
      perfHotPathTouch,
    },
    specialistLenses: [...specialistLenses].sort(),
    approvalGatesTriggered: [...approvalGatesTriggered].sort(),
    securityFindings,
    dependencyFindings,
    weakenedVerificationFindings,
  };
}
