import { appendFile, mkdir, writeFile } from 'fs/promises';
import { randomUUID } from 'crypto';
import { join } from 'path';

export const REPORT_SCHEMA_VERSION = 1;

function normalizeDate(value) {
  if (value instanceof Date) {
    return value;
  }
  return new Date(value);
}

export function formatTimestampForPath(date) {
  return normalizeDate(date).toISOString().replace(/[:.]/g, '-');
}

export function serializeError(error) {
  if (!error) {
    return null;
  }

  if (error instanceof Error) {
    const serialized = {
      name: error.name,
      message: error.message,
    };
    if (error.code) serialized.code = error.code;
    if (error.details) serialized.details = error.details;
    if (error.stack) serialized.stack = error.stack;
    return serialized;
  }

  return {
    name: typeof error,
    message: String(error),
  };
}

export class JsonlReportWriter {
  constructor(options = {}) {
    const {
      reportsDir,
      runId,
      now = () => new Date(),
      _deps = {},
    } = options;

    if (!reportsDir) {
      throw new Error('reportsDir is required');
    }

    this.reportsDir = reportsDir;
    this._now = now;
    this._mkdir = _deps.mkdir || mkdir;
    this._appendFile = _deps.appendFile || appendFile;
    this._writeFile = _deps.writeFile || writeFile;
    this._randomUUID = _deps.randomUUID || randomUUID;

    const timestamp = formatTimestampForPath(this._now());
    this.runId = runId || `release-gates-${timestamp}-${this._randomUUID()}`;
    this.reportPath = join(reportsDir, `${this.runId}.jsonl`);
    this.latestPath = join(reportsDir, 'latest.jsonl');
    this._initialized = false;
  }

  async _ensureInitialized() {
    if (this._initialized) {
      return;
    }

    await this._mkdir(this.reportsDir, { recursive: true });
    await this._writeFile(this.reportPath, '', 'utf-8');
    await this._writeFile(this.latestPath, '', 'utf-8');
    this._initialized = true;
  }

  async writeRecord(type, payload = {}) {
    await this._ensureInitialized();

    const record = {
      schemaVersion: REPORT_SCHEMA_VERSION,
      runId: this.runId,
      timestamp: normalizeDate(this._now()).toISOString(),
      type,
      ...payload,
    };

    const line = `${JSON.stringify(record)}\n`;
    await this._appendFile(this.reportPath, line, 'utf-8');
    await this._appendFile(this.latestPath, line, 'utf-8');
    return record;
  }

  async writeFailure(error, context = {}) {
    return this.writeRecord('failure', {
      status: 'failed',
      error: serializeError(error),
      context,
    });
  }

  async writeSummary(summary = {}) {
    return this.writeRecord('summary', {
      status: summary.status || 'completed',
      ...summary,
    });
  }
}
