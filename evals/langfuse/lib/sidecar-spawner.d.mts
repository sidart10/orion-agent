/**
 * Type declarations for SidecarSpawner.
 * Provides proper typing for the .mjs module so tests get typed results.
 */

import { ChildProcess } from 'child_process';

export interface SidecarSpawnerConfig {
  sidecarDir: string;
  projectDir: string;
  anthropicApiKey: string;
  langfusePublicKey?: string;
  langfuseSecretKey?: string;
  langfuseBaseUrl?: string;
  appDataDir?: string;
  _deps?: {
    spawn?: Function;
    mkdtempSync?: Function;
    rmSync?: Function;
  };
  [key: string]: unknown;
}

export interface SidecarQueryEvent {
  type: string;
  id?: string;
  content?: string;
  [key: string]: unknown;
}

export interface SidecarQueryResult {
  id: string;
  events: SidecarQueryEvent[];
  traceId: string | null;
  sessionId: string | null;
  costUsd: number;
  durationMs: number;
  tokenCount: number;
  stopReason: string | null;
  error: string | null;
}

export class SidecarSpawner {
  constructor(config: SidecarSpawnerConfig);

  process: ChildProcess | null;
  ready: boolean;
  langfuseBaseUrl: string;
  evalTmpDir: string | null;

  /** Start the sidecar process and wait for the hello handshake. */
  start(): Promise<void>;

  /** Send a query to the sidecar and collect the result. */
  sendQuery(prompt: string, options?: Record<string, unknown>): Promise<SidecarQueryResult>;

  /** Gracefully close the sidecar process. */
  close(): Promise<void>;
}
