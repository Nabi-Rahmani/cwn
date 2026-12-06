/**
 * Structured error hierarchy and safe unknown-catch helpers for CWN CLI.
 */
export type FailureCategory = 'application' | 'infrastructure' | 'safety';
export declare const FAILURE_CATEGORIES: Readonly<Record<string, FailureCategory>>;
export declare function classifyFailure(failureCode: string | null | undefined): FailureCategory | null;
export declare class CwnError extends Error {
    readonly code: string;
    constructor(code: string, message: string);
}
export declare class ValidationError extends CwnError {
    constructor(message: string, code?: string);
}
export declare class ConflictError extends Error {
    readonly conflicts: readonly string[];
    constructor(conflicts: readonly string[]);
}
export declare class RuntimeSafetyError extends Error {
    readonly code: string;
    readonly category: FailureCategory;
    constructor(code: string, message: string, category?: FailureCategory);
}
export declare function isNodeError(err: unknown): err is NodeJS.ErrnoException;
export declare function getErrorCode(err: unknown): string | undefined;
export declare function getErrorMessage(err: unknown): string;
export declare function getErrorCategory(err: unknown): FailureCategory | undefined;
export declare function getExecStderr(err: unknown): string;
