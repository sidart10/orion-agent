/**
 * Direct-SQL PARA reads (SID-121 — bypass the Rust IPC bridge for pure-SQL reads).
 *
 * task_list / para_list_entities / para_list_inbox are pure-SQL queries with no
 * ONNX or Rust-side state. Routing them through the memory-invoke IPC round
 * trip (sidecar stdout → Rust → spawn_blocking → sidecar stdin) adds a reply
 * channel that can be lost under load — the user-facing "Invoke timeout:
 * task_list (no reply after 15001ms...)" failure class. Running the same SQL
 * in-process via cli/lib/para-db.mjs (the exact module the `orion para` CLI
 * uses) removes that transport entirely.
 *
 * Fallback: any direct-read error (ORION_DB_PATH unset, DB locked past the
 * busy timeout, schema drift, filter validation stricter than Rust's) falls
 * back to the legacy invoke bridge so behavior is never worse than before.
 */

import { createRequire } from "node:module";
import { listEntities, listTasks, listInbox } from "../cli/lib/para-db.mjs";

const _require = createRequire(import.meta.url);

const DIRECT_HANDLERS = {
  task_list: listTasks,
  para_list_entities: listEntities,
  para_list_inbox: listInbox,
};

function withDb(fn) {
  const dbPath = process.env.ORION_DB_PATH;
  if (!dbPath) {
    throw new Error("para-direct: ORION_DB_PATH not set");
  }
  const { DatabaseSync } = _require("node:sqlite");
  const db = new DatabaseSync(dbPath);
  try {
    // Reads only: query_only hard-blocks accidental writes; busy_timeout rides
    // out short writer locks instead of failing immediately (the profile DB is
    // shared with Rust and the __system__ sidecar — "database is locked" is a
    // known live condition).
    db.exec("PRAGMA busy_timeout = 2000; PRAGMA query_only = ON;");
    return fn(db);
  } finally {
    try {
      db.close();
    } catch {
      /* already closed */
    }
  }
}

/**
 * Build a read function that runs the three PARA read commands as direct
 * in-process SQL, falling back to the Rust invoke bridge when the direct path
 * fails — and delegating to invoke unchanged for every other command.
 *
 * @param {(command: string, args: object) => Promise<any>} invoke - legacy IPC bridge
 * @param {{ log?: (msg: string) => void }} [opts]
 * @returns {(command: string, args?: object) => Promise<any>}
 */
export function createParaRead(invoke, opts = {}) {
  const log = typeof opts.log === "function" ? opts.log : null;
  return async function paraRead(command, args = {}) {
    const handler = DIRECT_HANDLERS[command];
    if (handler) {
      try {
        return withDb((db) => handler(db, args));
      } catch (err) {
        const msg = `[para-direct] ${command} direct read failed (${err?.message}) — falling back to IPC invoke`;
        console.error(msg);
        if (log) log(msg);
      }
    }
    return invoke(command, args);
  };
}
