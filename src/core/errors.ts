/**
 * Structured error hierarchy and safe unknown-catch helpers for CWN CLI.
 */

export type FailureCategory = 'application' | 'infrastructure' | 'safety';

export const FAILURE_CATEGORIES: Readonly<Record<string, FailureCategory>> = Object.freeze({
  RUNTIME_TEST_FAILED: 'application',
  MAESTRO_FLOW_FAILED: 'application',
  SQLITE_INTEGRITY_FAILED: 'application',
  SCREENSHOT_CAPTURE_FAILED: 'infrastructure',
  ISOLATION_UNCONFIRMED: 'infrastructure',
  SANDBOX_BRIDGE_FAILED: 'infrastructure',
  RECORDING_FAILED: 'infrastructure',
  DEVICE_NOT_READY: 'infrastructure',
  PLATFORM_UNAVAILABLE: 'infrastructure',
  BUILD_FAILED: 'infrastructure',
  STARTUP_TIMEOUT: 'infrastructure',
  EXECUTION_TIMEOUT: 'infrastructure',
  INTERRUPTED: 'infrastructure',
  LOCK_CONFLICT: 'infrastructure',
  RUNNER_ERROR: 'infrastructure',
  UNSAFE_FLAVOR: 'safety',
  UNSAFE_PRODUCTION_URL: 'safety',
  UNSAFE_STORAGE_PATH: 'safety',
  PHYSICAL_HARDWARE_BLOCKED: 'safety',
  PHYSICAL_DEVICE_REFUSED: 'safety',
  AMBIGUOUS_MOBILE_TARGET: 'safety',
  UNSUPPORTED_DRIVER: 'safety',
  DEBUG_MODE_REFUSED: 'safety',
  UNSUPPORTED_PROFILE_TARGET: 'infrastructure',
  INSUFFICIENT_SAMPLES: 'infrastructure',
  INCOMPARABLE_PROVENANCE: 'infrastructure',
  DOCKER_UNAVAILABLE: 'infrastructure',
  BENCHMARK_FAILED: 'infrastructure',
  PERFORMANCE_REGRESSION: 'application',
  ARCHITECTURE_VIOLATION: 'application',
  SECURITY_FINDING: 'application',
  WEAKENED_VERIFICATION: 'application',
  STALE_EVIDENCE: 'infrastructure',
  FORGED_EVIDENCE: 'safety',
  SELF_APPROVAL_REFUSED: 'safety',
  DOWNGRADE_REFUSED: 'safety',
  DIRTY_WORKING_TREE: 'infrastructure',
  AC_UNVERIFIED: 'application',
});

export function classifyFailure(failureCode: string | null | undefined): FailureCategory | null {
  if (!failureCode) return null;
  return Object.hasOwn(FAILURE_CATEGORIES, failureCode)
    ? (FAILURE_CATEGORIES[failureCode] ?? 'infrastructure')
    : 'infrastructure';
}

export class CwnError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'CwnError';
    this.code = code;
  }
}

export class ValidationError extends CwnError {
  constructor(message: string, code = 'VALIDATION_ERROR') {
    super(code, message);
    this.name = 'ValidationError';
  }
}

export class ConflictError extends Error {
  readonly conflicts: readonly string[];

  constructor(conflicts: readonly string[]) {
    const lines = conflicts.map((c) => `  - ${c}`).join('\n');
    super(`Installation conflicts detected (zero files written):\n${lines}`);
    this.name = 'ConflictError';
    this.conflicts = [...conflicts];
  }
}

export class RuntimeSafetyError extends Error {
  readonly code: string;
  readonly category: FailureCategory;

  constructor(code: string, message: string, category?: FailureCategory) {
    super(message);
    this.name = 'RuntimeSafetyError';
    this.code = code;
    this.category = category ?? classifyFailure(code) ?? 'safety';
  }
}

export function isNodeError(err: unknown): err is NodeJS.ErrnoException {
  return err instanceof Error && typeof (err as Partial<NodeJS.ErrnoException>).code === 'string';
}

export function getErrorCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { readonly code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return undefined;
}

export function getErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return String(err);
}

export function getErrorCategory(err: unknown): FailureCategory | undefined {
  if (err instanceof RuntimeSafetyError) return err.category;
  if (typeof err === 'object' && err !== null && 'category' in err) {
    const cat = (err as { readonly category?: unknown }).category;
    if (cat === 'application' || cat === 'infrastructure' || cat === 'safety') return cat;
  }
  return undefined;
}

export function getExecStderr(err: unknown): string {
  if (typeof err === 'object' && err !== null && 'stderr' in err) {
    const stderr = (err as { readonly stderr?: unknown }).stderr;
    if (typeof stderr === 'string') return stderr.trim();
    if (Buffer.isBuffer(stderr)) return stderr.toString('utf8').trim();
  }
  return '';
}
