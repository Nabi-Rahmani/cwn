#!/usr/bin/env node
/**
 * High-speed, cross-platform Flutter 4-Layer Architecture & Safety Guardrail.
 * Scans thousands of Dart files in milliseconds with zero external dependencies.
 */
import type { ArchitectureCheckOptions, ArchitectureCheckResult } from '../core/contracts.js';
/**
 * Strips Dart line comments and block comments (supporting nested block comments)
 * while preserving string literals and newlines.
 */
export declare function stripDartComments(source: string): string;
/**
 * Strips Dart comments AND replaces string literal contents with empty quotes
 * (preserving newlines) so neither comments nor string literals can spoof checks.
 */
export declare function stripDartCommentsAndStrings(source: string): string;
export declare function checkArchitecture(rawOpts?: ArchitectureCheckOptions): Promise<ArchitectureCheckResult>;
export declare function runCheckArchitectureCli(argv: readonly string[]): Promise<number>;
