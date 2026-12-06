/**
 * Authoritative adapter registry for supported AI coding CLIs.
 */
import type { ProviderAdapter, ToolId } from '../core/contracts.js';
export declare const SUPPORTED_TOOLS: readonly ToolId[];
export declare const ADAPTERS: Readonly<Record<ToolId, ProviderAdapter>>;
export declare function normalizeTools(rawTools: readonly string[] | null | undefined): ToolId[];
