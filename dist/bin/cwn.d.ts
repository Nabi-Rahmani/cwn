#!/usr/bin/env node
/**
 * Unified cross-platform CLI entrypoint for CWN CLI (@codewithnabi/cwn).
 * Dispatches in-process via lazy dynamic imports using a prototype-safe command registry.
 */
export declare const PACKAGE_ROOT: string;
export declare function runCwnCli(argv?: readonly string[]): Promise<number>;
