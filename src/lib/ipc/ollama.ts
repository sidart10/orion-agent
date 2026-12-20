/**
 * Ollama + System Capabilities IPC
 *
 * Frontend wrappers for Ollama local model detection / management and
 * hardware capability probing. Backed by Rust commands in
 * `src-tauri/src/commands/ollama.rs`.
 *
 * All response shapes use camelCase because the Rust serde structs declare
 * `#[serde(rename_all = "camelCase")]`. Fields that Ollama itself returns in
 * snake_case (parameter_size, modified_at, quantization_level) are renamed on
 * the Rust side so the wire format is uniformly camelCase.
 */

import { invoke } from '@tauri-apps/api/core';

// =============================================================================
// Types
// =============================================================================

/**
 * Result of probing the Ollama HTTP server.
 *
 * `running` is `false` on any network failure (connection refused, DNS error,
 * timeout). The Rust command never rejects for transport errors — UI code can
 * rely on this without a try/catch.
 */
export interface OllamaStatus {
  running: boolean;
  endpoint: string;
}

/**
 * Per-model metadata nested inside `OllamaModel.details`.
 *
 * All fields default to empty strings on the Rust side (`#[serde(default)]`)
 * so older Ollama versions that omit any of these fields still deserialize.
 */
export interface OllamaModelDetails {
  format: string;
  family: string;
  parameterSize: string;
  quantizationLevel: string;
}

/**
 * A single installed Ollama model, as returned by `/api/tags`.
 *
 * - `size` is bytes on disk.
 * - `modifiedAt` is an RFC3339 timestamp string.
 */
export interface OllamaModel {
  name: string;
  size: number;
  modifiedAt: string;
  details: OllamaModelDetails;
}

/**
 * Response shape for `list_ollama_models`.
 * Empty `models` array when Ollama is unreachable (not an error).
 */
export interface OllamaModelList {
  models: OllamaModel[];
}

/**
 * Host hardware snapshot used to recommend a model size tier.
 *
 * `recommendedMaxParams` is one of: "8B" | "14B" | "27B" | "70B" | "70B+".
 * `isAppleSilicon` is `true` only on aarch64 macOS.
 */
export interface SystemCapabilities {
  totalRamGb: number;
  cpuBrand: string;
  isAppleSilicon: boolean;
  recommendedMaxParams: string;
}

// =============================================================================
// IPC Functions
// =============================================================================

/**
 * Probe the Ollama server for liveness.
 *
 * Uses a 2s connect + 2s request timeout on the Rust side. Returns
 * `{ running: false, endpoint }` for any transport failure — never rejects
 * for network reasons.
 */
export async function checkOllamaStatus(): Promise<OllamaStatus> {
  return invoke<OllamaStatus>('check_ollama_status');
}

/**
 * List models currently installed in Ollama.
 *
 * Returns `{ models: [] }` if Ollama is unreachable. Only rejects when the
 * server responds with malformed JSON.
 */
export async function listOllamaModels(): Promise<OllamaModelList> {
  return invoke<OllamaModelList>('list_ollama_models');
}

/**
 * Pull (download) a model into Ollama.
 *
 * Long-running: Ollama can take 10+ minutes for large models. The Rust
 * command sets a 5s connect timeout but no overall timeout. Callers should
 * show a spinner. Rejects with `"Model name cannot be empty"` for empty
 * input, or with the underlying HTTP error message on failure.
 *
 * @param name - The Ollama model name (e.g. `"llama3.1:8b"`)
 */
export async function pullOllamaModel(name: string): Promise<void> {
  return invoke<void>('pull_ollama_model', { name });
}

/**
 * Read host hardware capabilities (RAM, CPU, Apple Silicon detection).
 *
 * Synchronous from the caller's perspective — Rust refreshes sysinfo's CPU
 * state before returning so `cpuBrand` is always populated.
 */
export async function getSystemCapabilities(): Promise<SystemCapabilities> {
  return invoke<SystemCapabilities>('get_system_capabilities');
}
