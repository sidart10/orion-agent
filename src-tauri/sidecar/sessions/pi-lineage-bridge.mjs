/**
 * Idempotent Pi lineage preparation for fork/merge targets.
 *
 * This module owns only Pi persistence and Orion conversation-context
 * preparation. Database lineage rows remain owned by the Rust command layer.
 */

import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import { SessionManager } from "@earendil-works/pi-coding-agent";
import { locatePiSession, getSessionDir } from "../engine/pi-session-manager.mjs";
import {
  evictPiSession,
  withPiConversationLocks,
} from "../engine/pi-session-host.mjs";
import { persistConversationSeed } from "../query/conversation-context.mjs";

const MANIFEST_VERSION = 2;
const CLAIM_SCHEMA = "orion.pi-lineage.claim";
const RESULT_SCHEMA = "orion.pi-lineage.result";
const CLONE_RECEIPT_SCHEMA = "orion.pi-lineage.clone-receipt";
const CLONE_RESERVATION_SCHEMA = "orion.pi-lineage.clone-reservation";
const SEED_RECEIPT_SCHEMA = "orion.pi-lineage.seed-receipt";
const SEED_SNAPSHOT_SCHEMA = "orion.pi-lineage.seed-snapshot";
const CLONE_RECEIPT_FILENAME = ".orion-lineage-receipt.json";
const CLONE_RESERVATION_FILENAME = ".orion-lineage-reservation.json";
const PUBLICATION_LOCK_SCHEMA = "orion.pi-lineage.publication-lock";
const MAX_STALE_TEMP_CANDIDATES = 32;
const MAX_TRANSCRIPT_TURNS = 40;
const MAX_TRANSCRIPT_CONTENT = 2000;
const TRUNCATION_SUFFIX = "... [truncated]";

export class PiLineageError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = "PiLineageError";
    this.code = code;
  }
}

function appDataDir() {
  const root = process.env.ORION_APP_DATA_DIR;
  if (!root) {
    throw new PiLineageError(
      "LINEAGE_UNAVAILABLE",
      "ORION_APP_DATA_DIR is required for Pi lineage preparation",
    );
  }
  return root;
}

function normalizeTranscript(transcript) {
  if (!Array.isArray(transcript)) return [];
  return transcript
    .filter(
      (turn) =>
        turn &&
        (turn.role === "user" || turn.role === "assistant") &&
        typeof turn.content === "string",
    )
    .slice(-MAX_TRANSCRIPT_TURNS)
    .map((turn) => ({
      role: turn.role,
      content: boundTranscriptContent(turn.content),
    }));
}

function boundTranscriptContent(content) {
  if (content.length <= MAX_TRANSCRIPT_CONTENT) return content;
  const allowed = MAX_TRANSCRIPT_CONTENT - TRUNCATION_SUFFIX.length;
  let bounded = "";
  let used = 0;
  for (const scalar of content) {
    if (used + scalar.length > allowed) break;
    bounded += scalar;
    used += scalar.length;
  }
  return `${bounded}${TRUNCATION_SUFFIX}`;
}

function isSafeDurableId(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

function readExecutionBinding(executionOwnerConversationId, sources) {
  const boundConversationId = process.env.ORION_BOUND_CONVERSATION_ID;
  if (
    !isSafeDurableId(executionOwnerConversationId) ||
    !isSafeDurableId(boundConversationId) ||
    executionOwnerConversationId !== boundConversationId ||
    executionOwnerConversationId !== sources[0]?.conversationId
  ) {
    throw new PiLineageError(
      "LINEAGE_OWNER_MISMATCH",
      "Lineage preparation is not running in its bound source process",
    );
  }
  const processGeneration = process.env.ORION_PROCESS_GENERATION;
  if (!/^[1-9]\d*$/.test(processGeneration ?? "")) {
    throw new PiLineageError(
      "LINEAGE_PROCESS_GENERATION_MISSING",
      "Lineage preparation requires an attested process generation",
    );
  }
  return { executionOwnerConversationId, processGeneration };
}

function normalizeInput(input) {
  if (!input || typeof input !== "object") {
    throw new PiLineageError("INVALID_LINEAGE_INPUT", "Lineage input is required");
  }
  if (input.mode !== "fork" && input.mode !== "merge") {
    throw new PiLineageError("INVALID_LINEAGE_INPUT", "Lineage mode must be fork or merge");
  }
  if (!isSafeDurableId(input.operationId)) {
    throw new PiLineageError("INVALID_LINEAGE_INPUT", "Lineage operationId is required");
  }
  if (!isSafeDurableId(input.targetConversationId)) {
    throw new PiLineageError(
      "INVALID_LINEAGE_INPUT",
      "Lineage targetConversationId is required",
    );
  }
  if (!input.targetCwd || typeof input.targetCwd !== "string") {
    throw new PiLineageError("INVALID_LINEAGE_INPUT", "Lineage targetCwd is required");
  }
  const sources = Array.isArray(input.sources)
    ? input.sources.map((source) => ({
        conversationId: String(source?.conversationId ?? ""),
        runtimeKind: source?.runtimeKind ?? "unknown",
        runtimeSessionId: source?.runtimeSessionId ?? null,
      }))
    : [];
  if (
    sources.length === 0 ||
    sources.some((source) => !isSafeDurableId(source.conversationId))
  ) {
    throw new PiLineageError(
      "INVALID_LINEAGE_INPUT",
      "Lineage requires ordered source conversation identities",
    );
  }
  const executionBinding = readExecutionBinding(
    input.executionOwnerConversationId,
    sources,
  );
  return {
    operationId: input.operationId,
    mode: input.mode,
    sources,
    targetConversationId: input.targetConversationId,
    targetCwd: resolve(input.targetCwd),
    transcript: normalizeTranscript(input.transcript),
    ...executionBinding,
  };
}

function digestInput(input) {
  const { processGeneration: _attemptGeneration, ...continuityInput } = input;
  return createHash("sha256")
    .update(JSON.stringify(continuityInput))
    .digest("hex");
}

function digestBytes(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function digestReceipt(receipt) {
  return digestBytes(JSON.stringify(receipt));
}

function manifestPaths(targetConversationId) {
  const dir = join(appDataDir(), "pi-lineage");
  return {
    dir,
    claim: join(dir, `${targetConversationId}.claim.json`),
    result: join(dir, `${targetConversationId}.result.json`),
    seedSnapshot: join(dir, `${targetConversationId}.seed-snapshot.json`),
    lock: join(dir, `${targetConversationId}.publication.lock`),
    reservation: join(dir, `${targetConversationId}.clone-reservation.json`),
    conflict: join(dir, `${targetConversationId}.clone-conflict.json`),
  };
}

function hasExactKeys(value, keys) {
  return (
    value != null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join("\0") === [...keys].sort().join("\0")
  );
}

function sameIdentity(left, right) {
  return left.dev === right.dev && left.ino === right.ino;
}

function pathEntryExists(path) {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

function assertOwnedRegularFile(path, identity, code = "CORRUPT_LINEAGE_TARGET") {
  let current;
  try {
    current = lstatSync(path);
  } catch (error) {
    throw new PiLineageError(code, "Pi lineage owned file disappeared", {
      cause: error,
    });
  }
  if (
    !sameIdentity(current, identity) ||
    !current.isFile() ||
    current.isSymbolicLink()
  ) {
    throw new PiLineageError(code, "Pi lineage owned file identity changed");
  }
  return current;
}

function assertOwnedDirectory(path, identity) {
  let current;
  try {
    current = lstatSync(path);
  } catch (error) {
    throw new PiLineageError(
      "LINEAGE_STAGE_UNAVAILABLE",
      "Pi lineage stage disappeared",
      { cause: error },
    );
  }
  if (
    !sameIdentity(current, identity) ||
    !current.isDirectory() ||
    current.isSymbolicLink()
  ) {
    throw new PiLineageError(
      "LINEAGE_STAGE_UNAVAILABLE",
      "Pi lineage stage identity changed",
    );
  }
  return current;
}

function fsyncDirectory(path) {
  let fd;
  try {
    fd = openSync(path, "r");
    fsyncSync(fd);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function removeOwnedTemp(path, identity) {
  try {
    const current = lstatSync(path);
    if (
      !current.isSymbolicLink() &&
      current.isFile() &&
      current.dev === identity.dev &&
      current.ino === identity.ino
    ) {
      unlinkSync(path);
      return true;
    }
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
  return false;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function cleanupStaleJsonTemps({
  dir,
  finalPath,
  stageName,
  validatePayload,
}) {
  if (!existsSync(dir)) return;
  const pattern = new RegExp(
    `^\\.${escapeRegExp(basename(finalPath))}\\.([1-9]\\d*)\\.([a-zA-Z0-9-]+)\\.${escapeRegExp(stageName)}\\.tmp$`,
  );
  let finalIdentity = null;
  try {
    finalIdentity = lstatSync(finalPath);
    if (!finalIdentity.isFile() || finalIdentity.isSymbolicLink()) return;
  } catch (error) {
    if (error?.code !== "ENOENT") return;
  }
  let removed = false;
  const candidates = readdirSync(dir)
    .filter((entry) => pattern.test(entry))
    .sort()
    .slice(0, MAX_STALE_TEMP_CANDIDATES);
  for (const entry of candidates) {
    const match = pattern.exec(entry);
    const tempPath = join(dir, entry);
    try {
      const ownerPid = Number(match[1]);
      if (!Number.isSafeInteger(ownerPid) || processIsAlive(ownerPid)) continue;
      const identity = lstatSync(tempPath);
      if (!identity.isFile() || identity.isSymbolicLink()) continue;
      const payload = JSON.parse(readFileSync(tempPath, "utf8"));
      if (validatePayload(payload, match[2]) === false) continue;
      if (finalIdentity && !sameIdentity(identity, finalIdentity)) continue;
      removed = removeOwnedTemp(tempPath, identity) || removed;
    } catch {
      // Unknown, malformed, or swapped paths are not ours to remove.
    }
  }
  if (removed) fsyncDirectory(dir);
}

function processIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code !== "ESRCH";
  }
}

function delay(milliseconds) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
}

async function acquireTargetPublication(paths, claim, attemptId) {
  const tempPath = join(
    paths.dir,
    `.${basename(paths.lock)}.${process.pid}.${attemptId}.tmp`,
  );
  const payload = {
    schema: PUBLICATION_LOCK_SCHEMA,
    version: MANIFEST_VERSION,
    claimId: claim.claimId,
    attemptId,
    pid: process.pid,
  };
  let fd;
  let tempIdentity;
  try {
    fd = openSync(tempPath, "wx", 0o600);
    tempIdentity = fstatSync(fd);
    writeFileSync(fd, `${JSON.stringify(payload)}\n`);
    fsyncSync(fd);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }

  try {
    for (let waitCount = 0; waitCount < 3000; waitCount += 1) {
      try {
        assertOwnedRegularFile(tempPath, tempIdentity);
        linkSync(tempPath, paths.lock);
        const lockIdentity = lstatSync(paths.lock);
        fsyncDirectory(paths.dir);
        removeOwnedTemp(tempPath, tempIdentity);
        return () => {
          removeOwnedTemp(paths.lock, lockIdentity);
          fsyncDirectory(paths.dir);
        };
      } catch (error) {
        if (error?.code !== "EEXIST") throw error;
      }

      let existingIdentity;
      let existing;
      try {
        existingIdentity = lstatSync(paths.lock);
        if (!existingIdentity.isFile() || existingIdentity.isSymbolicLink()) {
          throw new Error("unsafe publication lock");
        }
        existing = JSON.parse(readFileSync(paths.lock, "utf8"));
      } catch (error) {
        if (error?.code === "ENOENT") continue;
        throw new PiLineageError(
          "CORRUPT_LINEAGE_TARGET",
          "Pi lineage publication lock is invalid",
          { cause: error },
        );
      }
      if (
        !hasExactKeys(existing, [
          "schema",
          "version",
          "claimId",
          "attemptId",
          "pid",
        ]) ||
        existing.schema !== PUBLICATION_LOCK_SCHEMA ||
        existing.version !== MANIFEST_VERSION ||
        existing.claimId !== claim.claimId ||
        typeof existing.attemptId !== "string" ||
        !Number.isSafeInteger(existing.pid) ||
        existing.pid <= 0
      ) {
        throw new PiLineageError(
          "CORRUPT_LINEAGE_TARGET",
          "Pi lineage publication lock schema is invalid",
        );
      }
      if (!processIsAlive(existing.pid)) {
        removeOwnedTemp(paths.lock, existingIdentity);
        fsyncDirectory(paths.dir);
        continue;
      }
      await delay(10);
    }
    throw new PiLineageError(
      "LINEAGE_PREPARATION_BUSY",
      "Pi lineage target publication is still in progress",
    );
  } catch (error) {
    if (tempIdentity) removeOwnedTemp(tempPath, tempIdentity);
    throw error;
  }
}

async function atomicPublishJson({
  dir,
  finalPath,
  payload,
  attemptId,
  stageName,
  onStage,
}) {
  mkdirSync(dir, { recursive: true });
  const serializedPayload = `${JSON.stringify(payload)}\n`;
  const tempPath = join(
    dir,
    `.${basename(finalPath)}.${process.pid}.${attemptId}.${stageName}.tmp`,
  );
  let fd;
  let identity;
  try {
    fd = openSync(tempPath, "wx", 0o600);
    identity = fstatSync(fd);
    writeFileSync(fd, serializedPayload);
    fsyncSync(fd);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  try {
    await onStage?.(`${stageName}TempFlushed`, { tempPath, finalPath });
    assertOwnedRegularFile(tempPath, identity);
    if (readFileSync(tempPath, "utf8") !== serializedPayload) {
      throw new PiLineageError(
        "CORRUPT_LINEAGE_TARGET",
        "Pi lineage publication temp content changed",
      );
    }
    try {
      linkSync(tempPath, finalPath);
    } catch (error) {
      if (error?.code === "EEXIST") return false;
      throw error;
    }
    fsyncDirectory(dir);
    await onStage?.(`${stageName}Published`, { tempPath, finalPath });
    assertOwnedRegularFile(tempPath, identity);
    assertOwnedRegularFile(finalPath, identity);
    if (
      readFileSync(tempPath, "utf8") !== serializedPayload ||
      readFileSync(finalPath, "utf8") !== serializedPayload
    ) {
      throw new PiLineageError(
        "CORRUPT_LINEAGE_TARGET",
        "Pi lineage published manifest content changed",
      );
    }
    return true;
  } finally {
    if (identity) removeOwnedTemp(tempPath, identity);
  }
}

function readJsonStrict(path, code) {
  let identity;
  try {
    identity = lstatSync(path);
    if (!identity.isFile() || identity.isSymbolicLink()) {
      throw new Error("unsafe JSON manifest");
    }
    const value = JSON.parse(readFileSync(path, "utf8"));
    assertOwnedRegularFile(path, identity, code);
    return value;
  } catch (error) {
    if (error instanceof PiLineageError) throw error;
    throw new PiLineageError(code, "Pi lineage target state is corrupt", { cause: error });
  }
}

function validateClaim(value, normalizedInput, inputDigest) {
  if (
    !hasExactKeys(value, [
      "schema",
      "version",
      "claimId",
      "inputDigest",
      "operationId",
      "mode",
      "targetConversationId",
      "executionOwnerConversationId",
      "processGeneration",
    ]) ||
    value.schema !== CLAIM_SCHEMA ||
    value.version !== MANIFEST_VERSION ||
    typeof value.claimId !== "string" ||
    value.claimId.length === 0
  ) {
    throw new PiLineageError(
      "CORRUPT_LINEAGE_TARGET",
      "Pi lineage claim schema is invalid",
    );
  }
  if (
    value.inputDigest !== inputDigest ||
    value.operationId !== normalizedInput.operationId ||
    value.mode !== normalizedInput.mode ||
    value.targetConversationId !== normalizedInput.targetConversationId ||
    value.executionOwnerConversationId !==
      normalizedInput.executionOwnerConversationId ||
    typeof value.processGeneration !== "string" ||
    !/^[1-9]\d*$/.test(value.processGeneration)
  ) {
    throw new PiLineageError(
      "LINEAGE_TARGET_CONFLICT",
      "The target conversation is already claimed by different lineage input",
    );
  }
  return value;
}

async function claimTarget(paths, normalizedInput, inputDigest, attemptId, onStage) {
  const claim = {
    schema: CLAIM_SCHEMA,
    version: MANIFEST_VERSION,
    claimId: randomUUID(),
    inputDigest,
    operationId: normalizedInput.operationId,
    mode: normalizedInput.mode,
    targetConversationId: normalizedInput.targetConversationId,
    executionOwnerConversationId: normalizedInput.executionOwnerConversationId,
    processGeneration: normalizedInput.processGeneration,
  };
  const published = await atomicPublishJson({
    dir: paths.dir,
    finalPath: paths.claim,
    payload: claim,
    attemptId,
    stageName: "claim",
    onStage,
  });
  if (published) {
    const persisted = validateClaim(
      readJsonStrict(paths.claim, "CORRUPT_LINEAGE_TARGET"),
      normalizedInput,
      inputDigest,
    );
    return { claim: persisted, existing: false };
  }
  const existing = validateClaim(
    readJsonStrict(paths.claim, "CORRUPT_LINEAGE_TARGET"),
    normalizedInput,
    inputDigest,
  );
  return { claim: existing, existing: true };
}

function validateResultShape(result, inputDigest) {
  if (
    !hasExactKeys(result, [
      "action",
      "runtimeKind",
      "runtimeSessionId",
      "inputDigest",
    ]) ||
    result.inputDigest !== inputDigest
  ) {
    throw new PiLineageError(
      "CORRUPT_LINEAGE_TARGET",
      "Pi lineage result shape is invalid",
    );
  }
  const { action, runtimeKind, runtimeSessionId } = result;
  const validClone =
    action === "cloned" &&
    runtimeKind === "pi" &&
    typeof runtimeSessionId === "string" &&
    runtimeSessionId.length > 0;
  const validSeed =
    action === "seeded" &&
    runtimeKind === "unknown" &&
    runtimeSessionId === null;
  if (!validClone && !validSeed) {
    throw new PiLineageError(
      "CORRUPT_LINEAGE_TARGET",
      "Pi lineage result action/runtime shape is invalid",
    );
  }
  return result;
}

function validateResultManifest(manifest, inputDigest, claim) {
  if (
    !hasExactKeys(manifest, [
      "schema",
      "version",
      "claimId",
      "inputDigest",
      "artifactReceiptHash",
      "result",
    ]) ||
    manifest.schema !== RESULT_SCHEMA ||
    manifest.version !== MANIFEST_VERSION ||
    manifest.claimId !== claim.claimId ||
    manifest.inputDigest !== inputDigest ||
    !/^[a-f0-9]{64}$/.test(manifest.artifactReceiptHash ?? "")
  ) {
    throw new PiLineageError(
      "CORRUPT_LINEAGE_TARGET",
      "Pi lineage result schema is invalid",
    );
  }
  validateResultShape(manifest.result, inputDigest);
  return {
    result: manifest.result,
    artifactReceiptHash: manifest.artifactReceiptHash,
  };
}

function completedResult(paths, inputDigest, claim) {
  if (!pathEntryExists(paths.result)) return null;
  return validateResultManifest(
    readJsonStrict(paths.result, "CORRUPT_LINEAGE_TARGET"),
    inputDigest,
    claim,
  );
}

function preflightUnclaimedTarget(paths, targetConversationId) {
  if (existsSync(paths.claim)) return;
  const contextPath = join(appDataDir(), "context", `${targetConversationId}.json`);
  if (
    pathEntryExists(paths.result) ||
    pathEntryExists(paths.seedSnapshot) ||
    pathEntryExists(paths.reservation) ||
    pathEntryExists(paths.conflict) ||
    existsSync(getSessionDir(targetConversationId)) ||
    existsSync(contextPath)
  ) {
    throw new PiLineageError(
      "CORRUPT_LINEAGE_TARGET",
      "Unreceipted lineage target state already exists",
    );
  }
}

async function publishResult(
  paths,
  inputDigest,
  claim,
  artifactReceiptHash,
  result,
  validateArtifact,
  attemptId,
  onStage,
) {
  validateResultShape(result, inputDigest);
  if (typeof validateArtifact !== "function") {
    throw new PiLineageError(
      "CORRUPT_LINEAGE_TARGET",
      "Pi lineage result requires an artifact validator",
    );
  }
  if (!/^[a-f0-9]{64}$/.test(artifactReceiptHash ?? "")) {
    throw new PiLineageError(
      "CORRUPT_LINEAGE_TARGET",
      "Pi lineage artifact receipt hash is invalid",
    );
  }
  const payload = {
    schema: RESULT_SCHEMA,
    version: MANIFEST_VERSION,
    claimId: claim.claimId,
    inputDigest,
    artifactReceiptHash,
    result,
  };
  await validateArtifact();
  const published = await atomicPublishJson({
    dir: paths.dir,
    finalPath: paths.result,
    payload,
    attemptId,
    stageName: "result",
    onStage: async (stage, details) => {
      await onStage?.(stage, details);
      if (stage === "resultTempFlushed" || stage === "resultPublished") {
        await validateArtifact();
      }
    },
  });
  await validateArtifact();
  if (published) {
    const persisted = completedResult(paths, inputDigest, claim);
    if (
      !persisted ||
      persisted.artifactReceiptHash !== artifactReceiptHash ||
      JSON.stringify(persisted.result) !== JSON.stringify(result)
    ) {
      throw new PiLineageError(
        "CORRUPT_LINEAGE_TARGET",
        "Published Pi lineage result failed readback validation",
      );
    }
    return persisted.result;
  }
  const existing = completedResult(paths, inputDigest, claim);
  if (!existing) {
    throw new PiLineageError(
      "CORRUPT_LINEAGE_TARGET",
      "Pi lineage result publication did not produce a manifest",
    );
  }
  return { ...existing.result, action: "existing" };
}

function buildCloneReceipt(normalizedInput, inputDigest, claim, located, target) {
  const bytes = readFileSync(target.path);
  return {
    schema: CLONE_RECEIPT_SCHEMA,
    version: MANIFEST_VERSION,
    claimId: claim.claimId,
    inputDigest,
    executionOwnerConversationId: claim.executionOwnerConversationId,
    processGeneration: claim.processGeneration,
    source: {
      conversationId: normalizedInput.sources[0].conversationId,
      runtimeSessionId: located.runtimeSessionId,
      path: resolve(located.path),
    },
    target: {
      conversationId: normalizedInput.targetConversationId,
      runtimeSessionId: target.runtimeSessionId,
      jsonlFilename: basename(target.path),
      prefixByteLength: bytes.length,
      prefixSha256: digestBytes(bytes),
      parentSession: resolve(located.path),
    },
  };
}

function buildSeedReceipt(normalizedInput, inputDigest, claim) {
  return {
    schema: SEED_RECEIPT_SCHEMA,
    version: MANIFEST_VERSION,
    claimId: claim.claimId,
    inputDigest,
    executionOwnerConversationId: claim.executionOwnerConversationId,
    processGeneration: claim.processGeneration,
    targetConversationId: normalizedInput.targetConversationId,
    prefixTurnCount: normalizedInput.transcript.length,
    prefixSha256: digestBytes(JSON.stringify(normalizedInput.transcript)),
  };
}

function buildSeedSnapshot(normalizedInput, inputDigest, claim, lineageReceipt) {
  return {
    schema: SEED_SNAPSHOT_SCHEMA,
    version: MANIFEST_VERSION,
    claimId: claim.claimId,
    inputDigest,
    turns: normalizedInput.transcript,
    lineageReceipt,
  };
}

function writeJsonFlushedNew(path, value) {
  let fd;
  let identity;
  const serializedValue = `${JSON.stringify(value)}\n`;
  try {
    fd = openSync(path, "wx", 0o600);
    identity = fstatSync(fd);
    writeFileSync(fd, serializedValue);
    fsyncSync(fd);
    assertOwnedRegularFile(path, identity);
    if (readFileSync(path, "utf8") !== serializedValue) {
      throw new PiLineageError(
        "CORRUPT_LINEAGE_TARGET",
        "Pi lineage owned JSON file content changed",
      );
    }
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  fsyncDirectory(dirname(path));
  return identity;
}

function fsyncOwnedRegularFile(
  path,
  expectedIdentity = null,
  code = "CORRUPT_LINEAGE_TARGET",
) {
  let fd;
  let identity;
  try {
    fd = openSync(path, "r");
    identity = fstatSync(fd);
    if (
      !identity.isFile() ||
      (expectedIdentity && !sameIdentity(identity, expectedIdentity))
    ) {
      throw new PiLineageError(code, "Pi lineage owned file identity changed");
    }
    fsyncSync(fd);
  } catch (error) {
    if (error instanceof PiLineageError) throw error;
    throw new PiLineageError(code, "Pi lineage owned file is unavailable", {
      cause: error,
    });
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  assertOwnedRegularFile(path, identity, code);
  return identity;
}

function createOwnedStage(stageDir) {
  try {
    mkdirSync(stageDir, { mode: 0o700 });
  } catch (error) {
    if (error?.code === "EEXIST") {
      throw new PiLineageError(
        "LINEAGE_STAGE_UNAVAILABLE",
        "Pi lineage stage path already exists",
      );
    }
    throw error;
  }
  const identity = lstatSync(stageDir);
  if (!identity.isDirectory() || identity.isSymbolicLink()) {
    throw new PiLineageError(
      "LINEAGE_STAGE_UNAVAILABLE",
      "Pi lineage stage path is unsafe",
    );
  }
  return identity;
}

function removeOwnedStage(stageDir, identity, ownedPaths = []) {
  try {
    const current = lstatSync(stageDir);
    if (
      current.dev === identity.dev &&
      current.ino === identity.ino &&
      current.isDirectory() &&
      !current.isSymbolicLink()
    ) {
      for (const owned of ownedPaths) {
        removeOwnedTemp(owned.path, owned.identity);
      }
      rmdirSync(stageDir);
      fsyncDirectory(dirname(stageDir));
    }
  } catch (error) {
    if (error?.code !== "ENOENT" && error?.code !== "ENOTEMPTY") throw error;
  }
}

function validateCloneReceiptMetadata(
  receipt,
  normalizedInput,
  inputDigest,
  claim,
  completed,
) {
  if (
    !hasExactKeys(receipt, [
      "schema",
      "version",
      "claimId",
      "inputDigest",
      "executionOwnerConversationId",
      "processGeneration",
      "source",
      "target",
    ]) ||
    !hasExactKeys(receipt.source, [
      "conversationId",
      "runtimeSessionId",
      "path",
    ]) ||
    !hasExactKeys(receipt.target, [
      "conversationId",
      "runtimeSessionId",
      "jsonlFilename",
      "prefixByteLength",
      "prefixSha256",
      "parentSession",
    ]) ||
    receipt.schema !== CLONE_RECEIPT_SCHEMA ||
    receipt.version !== MANIFEST_VERSION ||
    receipt.claimId !== claim.claimId ||
    receipt.inputDigest !== inputDigest ||
    receipt.executionOwnerConversationId !==
      claim.executionOwnerConversationId ||
    receipt.processGeneration !== claim.processGeneration ||
    receipt.source.conversationId !== normalizedInput.sources[0].conversationId ||
    typeof receipt.source.runtimeSessionId !== "string" ||
    receipt.source.runtimeSessionId.length === 0 ||
    (normalizedInput.sources[0].runtimeSessionId != null &&
      receipt.source.runtimeSessionId !==
        normalizedInput.sources[0].runtimeSessionId) ||
    typeof receipt.source.path !== "string" ||
    receipt.source.path.length === 0 ||
    receipt.source.path !== resolve(receipt.source.path) ||
    receipt.target.conversationId !== normalizedInput.targetConversationId ||
    receipt.target.runtimeSessionId !== completed.result.runtimeSessionId ||
    typeof receipt.target.jsonlFilename !== "string" ||
    basename(receipt.target.jsonlFilename) !== receipt.target.jsonlFilename ||
    !receipt.target.jsonlFilename.endsWith(".jsonl") ||
    !Number.isSafeInteger(receipt.target.prefixByteLength) ||
    receipt.target.prefixByteLength <= 0 ||
    !/^[a-f0-9]{64}$/.test(receipt.target.prefixSha256 ?? "") ||
    resolve(receipt.target.parentSession ?? "") !== receipt.source.path ||
    digestReceipt(receipt) !== completed.artifactReceiptHash
  ) {
    throw new PiLineageError(
      "CORRUPT_LINEAGE_TARGET",
      "Published Pi lineage clone receipt is invalid",
    );
  }
}

function validateClonePrefix(path, receipt) {
  const bytes = readFileSync(path);
  if (
    bytes.length < receipt.target.prefixByteLength ||
    digestBytes(bytes.subarray(0, receipt.target.prefixByteLength)) !==
      receipt.target.prefixSha256
  ) {
    throw new PiLineageError(
      "CORRUPT_LINEAGE_TARGET",
      "Published Pi lineage clone history fingerprint is invalid",
    );
  }
}

function validateCloneReceipt(
  normalizedInput,
  inputDigest,
  claim,
  completed,
  allowReservationMarker = false,
) {
  const targetDir = getSessionDir(normalizedInput.targetConversationId);
  const receipt = readJsonStrict(
    join(targetDir, CLONE_RECEIPT_FILENAME),
    "CORRUPT_LINEAGE_TARGET",
  );
  validateCloneReceiptMetadata(
    receipt,
    normalizedInput,
    inputDigest,
    claim,
    completed,
  );
  const targetPath = join(targetDir, receipt.target.jsonlFilename);
  let target;
  try {
    const entries = readdirSync(targetDir).sort();
    const expectedEntries = [CLONE_RECEIPT_FILENAME, receipt.target.jsonlFilename];
    if (allowReservationMarker) {
      expectedEntries.push(CLONE_RESERVATION_FILENAME);
    }
    if (entries.join("\0") !== expectedEntries.sort().join("\0")) {
      throw new Error("unexpected target entries");
    }
    const targetStat = lstatSync(targetPath);
    if (!targetStat.isFile() || targetStat.isSymbolicLink()) throw new Error("unsafe target");
    target = locatePiSession({ conversationId: normalizedInput.targetConversationId });
  } catch (error) {
    throw new PiLineageError("CORRUPT_LINEAGE_TARGET", "Published Pi lineage target is corrupt", {
      cause: error,
    });
  }
  const parentSession = target.header?.parentSession;
  if (
    !target.found ||
    resolve(target.path) !== resolve(targetPath) ||
    typeof parentSession !== "string" ||
    parentSession.length === 0 ||
    resolve(parentSession) !== receipt.source.path ||
    resolve(target.header?.cwd ?? "") !== normalizedInput.targetCwd ||
    target.runtimeSessionId !== completed.result.runtimeSessionId
  ) {
    throw new PiLineageError(
      "CORRUPT_LINEAGE_TARGET",
      "Published Pi lineage target does not match its source",
    );
  }
  validateClonePrefix(targetPath, receipt);
  return receipt;
}

function buildCloneReservation(
  normalizedInput,
  inputDigest,
  claim,
  attemptId,
  stageDir,
  stageIdentity,
  stagedPath,
  stagedIdentity,
  receiptIdentity,
  receipt,
) {
  return {
    schema: CLONE_RESERVATION_SCHEMA,
    version: MANIFEST_VERSION,
    claimId: claim.claimId,
    inputDigest,
    executionOwnerConversationId: claim.executionOwnerConversationId,
    processGeneration: claim.processGeneration,
    targetConversationId: normalizedInput.targetConversationId,
    attemptId,
    pid: process.pid,
    stageDirName: basename(stageDir),
    stageDevice: String(stageIdentity.dev),
    stageInode: String(stageIdentity.ino),
    jsonlFilename: basename(stagedPath),
    jsonlDevice: String(stagedIdentity.dev),
    jsonlInode: String(stagedIdentity.ino),
    receiptDevice: String(receiptIdentity.dev),
    receiptInode: String(receiptIdentity.ino),
    prefixByteLength: receipt.target.prefixByteLength,
    prefixSha256: receipt.target.prefixSha256,
    receiptHash: digestReceipt(receipt),
  };
}

function validateCloneReservation(
  paths,
  normalizedInput,
  inputDigest,
  claim,
) {
  let reservationIdentity;
  try {
    reservationIdentity = lstatSync(paths.reservation);
    if (
      !reservationIdentity.isFile() ||
      reservationIdentity.isSymbolicLink()
    ) {
      throw new Error("unsafe clone reservation");
    }
  } catch (error) {
    throw new PiLineageError(
      "CORRUPT_LINEAGE_TARGET",
      "Pi lineage clone reservation is invalid",
      { cause: error },
    );
  }
  const reservation = readJsonStrict(
    paths.reservation,
    "CORRUPT_LINEAGE_TARGET",
  );
  assertOwnedRegularFile(paths.reservation, reservationIdentity);
  if (
    !hasExactKeys(reservation, [
      "schema",
      "version",
      "claimId",
      "inputDigest",
      "executionOwnerConversationId",
      "processGeneration",
      "targetConversationId",
      "attemptId",
      "pid",
      "stageDirName",
      "stageDevice",
      "stageInode",
      "jsonlFilename",
      "jsonlDevice",
      "jsonlInode",
      "receiptDevice",
      "receiptInode",
      "prefixByteLength",
      "prefixSha256",
      "receiptHash",
    ]) ||
    reservation.schema !== CLONE_RESERVATION_SCHEMA ||
    reservation.version !== MANIFEST_VERSION ||
    reservation.claimId !== claim.claimId ||
    reservation.inputDigest !== inputDigest ||
    reservation.executionOwnerConversationId !==
      claim.executionOwnerConversationId ||
    reservation.processGeneration !== claim.processGeneration ||
    reservation.targetConversationId !== normalizedInput.targetConversationId ||
    typeof reservation.attemptId !== "string" ||
    !/^[a-zA-Z0-9-]+$/.test(reservation.attemptId) ||
    !Number.isSafeInteger(reservation.pid) ||
    reservation.pid <= 0 ||
    reservation.stageDirName !==
      `.lineage-${normalizedInput.targetConversationId}-${reservation.attemptId}` ||
    typeof reservation.jsonlFilename !== "string" ||
    basename(reservation.jsonlFilename) !== reservation.jsonlFilename ||
    !reservation.jsonlFilename.endsWith(".jsonl") ||
    !/^(0|[1-9]\d*)$/.test(reservation.stageDevice ?? "") ||
    !/^[1-9]\d*$/.test(reservation.stageInode ?? "") ||
    !/^(0|[1-9]\d*)$/.test(reservation.jsonlDevice ?? "") ||
    !/^[1-9]\d*$/.test(reservation.jsonlInode ?? "") ||
    !/^(0|[1-9]\d*)$/.test(reservation.receiptDevice ?? "") ||
    !/^[1-9]\d*$/.test(reservation.receiptInode ?? "") ||
    !Number.isSafeInteger(reservation.prefixByteLength) ||
    reservation.prefixByteLength <= 0 ||
    !/^[a-f0-9]{64}$/.test(reservation.prefixSha256 ?? "") ||
    !/^[a-f0-9]{64}$/.test(reservation.receiptHash ?? "")
  ) {
    throw new PiLineageError(
      "CORRUPT_LINEAGE_TARGET",
      "Pi lineage clone reservation schema is invalid",
    );
  }

  const targetDir = getSessionDir(normalizedInput.targetConversationId);
  const stageDir = join(dirname(targetDir), reservation.stageDirName);
  let stageIdentity;
  let stagedIdentity;
  let receiptIdentity;
  let stageEntries;
  const stagedPath = join(stageDir, reservation.jsonlFilename);
  const receiptPath = join(stageDir, CLONE_RECEIPT_FILENAME);
  try {
    stageIdentity = lstatSync(stageDir);
    stagedIdentity = lstatSync(stagedPath);
    receiptIdentity = lstatSync(receiptPath);
    stageEntries = readdirSync(stageDir).sort();
  } catch (error) {
    throw new PiLineageError(
      "LINEAGE_STAGE_UNAVAILABLE",
      "Pi lineage clone reservation stage is unavailable",
      { cause: error },
    );
  }
  if (
    !stageIdentity.isDirectory() ||
    stageIdentity.isSymbolicLink() ||
    String(stageIdentity.dev) !== reservation.stageDevice ||
    String(stageIdentity.ino) !== reservation.stageInode
  ) {
    throw new PiLineageError(
      "LINEAGE_STAGE_UNAVAILABLE",
      "Pi lineage clone reservation stage is unavailable",
    );
  }
  if (
    !stagedIdentity.isFile() ||
    stagedIdentity.isSymbolicLink() ||
    String(stagedIdentity.dev) !== reservation.jsonlDevice ||
    String(stagedIdentity.ino) !== reservation.jsonlInode ||
    !receiptIdentity.isFile() ||
    receiptIdentity.isSymbolicLink() ||
    String(receiptIdentity.dev) !== reservation.receiptDevice ||
    String(receiptIdentity.ino) !== reservation.receiptInode
  ) {
    throw new PiLineageError(
      "LINEAGE_STAGE_UNAVAILABLE",
      "Pi lineage clone reservation files are unavailable",
    );
  }
  if (
    stageEntries.join("\0") !==
    [CLONE_RECEIPT_FILENAME, reservation.jsonlFilename].sort().join("\0")
  ) {
    throw new PiLineageError(
      "LINEAGE_STAGE_UNAVAILABLE",
      "Pi lineage clone reservation stage contains unexpected files",
    );
  }
  const receipt = readJsonStrict(receiptPath, "CORRUPT_LINEAGE_TARGET");
  const candidate = validateResultShape(
    {
      action: "cloned",
      runtimeKind: "pi",
      runtimeSessionId: receipt?.target?.runtimeSessionId,
      inputDigest,
    },
    inputDigest,
  );
  const completed = {
    result: candidate,
    artifactReceiptHash: reservation.receiptHash,
  };
  validateCloneReceiptMetadata(
    receipt,
    normalizedInput,
    inputDigest,
    claim,
    completed,
  );
  let stagedBytes;
  try {
    stagedBytes = readFileSync(stagedPath);
  } catch (error) {
    throw new PiLineageError(
      "LINEAGE_STAGE_UNAVAILABLE",
      "Pi lineage clone reservation history is unavailable",
      { cause: error },
    );
  }
  const stagedAfterRead = assertOwnedRegularFile(
    stagedPath,
    stagedIdentity,
    "LINEAGE_STAGE_UNAVAILABLE",
  );
  if (
    receipt.target.jsonlFilename !== reservation.jsonlFilename ||
    receipt.target.prefixByteLength !== reservation.prefixByteLength ||
    receipt.target.prefixSha256 !== reservation.prefixSha256 ||
    digestReceipt(receipt) !== reservation.receiptHash ||
    stagedAfterRead.size !== stagedBytes.length ||
    stagedBytes.length !== reservation.prefixByteLength ||
    digestBytes(stagedBytes) !== reservation.prefixSha256
  ) {
    throw new PiLineageError(
      "CORRUPT_LINEAGE_TARGET",
      "Pi lineage clone reservation fingerprint is invalid",
    );
  }
  let header;
  try {
    const firstLine = stagedBytes
      .toString("utf8")
      .split("\n")
      .find(Boolean);
    header = JSON.parse(firstLine);
  } catch (error) {
    throw new PiLineageError(
      "CORRUPT_LINEAGE_TARGET",
      "Pi lineage clone reservation history is invalid",
      { cause: error },
    );
  }
  if (
    header?.type !== "session" ||
    header.id !== candidate.runtimeSessionId ||
    resolve(header.parentSession ?? "") !== receipt.source.path ||
    resolve(header.cwd ?? "") !== normalizedInput.targetCwd
  ) {
    throw new PiLineageError(
      "CORRUPT_LINEAGE_TARGET",
      "Pi lineage clone reservation header is invalid",
    );
  }
  assertOwnedDirectory(stageDir, stageIdentity);
  assertOwnedRegularFile(stagedPath, stagedIdentity, "LINEAGE_STAGE_UNAVAILABLE");
  assertOwnedRegularFile(receiptPath, receiptIdentity, "LINEAGE_STAGE_UNAVAILABLE");
  assertOwnedRegularFile(paths.reservation, reservationIdentity);
  return {
    reservation,
    reservationIdentity,
    targetDir,
    stageDir,
    stageIdentity,
    stagedPath,
    stagedIdentity,
    receiptPath,
    receiptIdentity,
    receipt,
    candidate,
  };
}

function validateCloneConflict(paths, reservationIdentity) {
  let conflictIdentity;
  try {
    conflictIdentity = lstatSync(paths.conflict);
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw new PiLineageError(
      "CORRUPT_LINEAGE_TARGET",
      "Pi lineage clone conflict marker is invalid",
      { cause: error },
    );
  }
  if (
    !conflictIdentity.isFile() ||
    conflictIdentity.isSymbolicLink() ||
    !sameIdentity(conflictIdentity, reservationIdentity)
  ) {
    throw new PiLineageError(
      "CORRUPT_LINEAGE_TARGET",
      "Pi lineage clone conflict marker is invalid",
    );
  }
  return true;
}

function publishCloneConflict(paths, reservationIdentity) {
  assertOwnedRegularFile(paths.reservation, reservationIdentity);
  try {
    linkSync(paths.reservation, paths.conflict);
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
  }
  fsyncDirectory(paths.dir);
  if (!validateCloneConflict(paths, reservationIdentity)) {
    throw new PiLineageError(
      "CORRUPT_LINEAGE_TARGET",
      "Pi lineage clone conflict marker was not published",
    );
  }
}

async function completeCloneReservation(
  paths,
  normalizedInput,
  inputDigest,
  claim,
  attemptId,
  deps,
  recovering,
) {
  let state = validateCloneReservation(
    paths,
    normalizedInput,
    inputDigest,
    claim,
  );
  const targetMarkerPath = join(
    state.targetDir,
    CLONE_RESERVATION_FILENAME,
  );
  const targetJsonlPath = join(
    state.targetDir,
    state.reservation.jsonlFilename,
  );
  const targetReceiptPath = join(state.targetDir, CLONE_RECEIPT_FILENAME);
  if (validateCloneConflict(paths, state.reservationIdentity)) {
    throw new PiLineageError(
      "CORRUPT_LINEAGE_TARGET",
      "Pi lineage clone target previously collided with unowned persistence",
    );
  }
  let targetIdentity;
  let createdTarget = false;
  let observedExistingTarget = false;
  try {
    targetIdentity = lstatSync(state.targetDir);
    observedExistingTarget = true;
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    try {
      mkdirSync(state.targetDir, { mode: 0o700 });
      targetIdentity = lstatSync(state.targetDir);
      createdTarget = true;
    } catch (mkdirError) {
      if (mkdirError?.code !== "EEXIST") throw mkdirError;
      targetIdentity = lstatSync(state.targetDir);
      observedExistingTarget = true;
    }
  }
  if (observedExistingTarget && !recovering) {
    publishCloneConflict(paths, state.reservationIdentity);
    throw new PiLineageError(
      "CORRUPT_LINEAGE_TARGET",
      "Pi lineage clone target collided with unowned persistence",
    );
  }
  if (createdTarget) {
    fsyncDirectory(dirname(state.targetDir));
    await deps.onStage?.("cloneTargetDirectoryCreated", {
      targetDir: state.targetDir,
      reservationPath: paths.reservation,
    });
    assertOwnedDirectory(state.targetDir, targetIdentity);
    state = validateCloneReservation(
      paths,
      normalizedInput,
      inputDigest,
      claim,
    );
  }
  if (!targetIdentity.isDirectory() || targetIdentity.isSymbolicLink()) {
    throw new PiLineageError(
      "CORRUPT_LINEAGE_TARGET",
      "Pi lineage clone target reservation is unsafe",
    );
  }
  const allowedEntries = new Set([
    CLONE_RESERVATION_FILENAME,
    state.reservation.jsonlFilename,
    CLONE_RECEIPT_FILENAME,
  ]);
  const targetEntries = readdirSync(state.targetDir);
  const unexpectedEntry = targetEntries.find(
    (entry) => !allowedEntries.has(entry),
  );
  if (unexpectedEntry) {
    throw new PiLineageError(
      "CORRUPT_LINEAGE_TARGET",
      "Pi lineage clone target contains unowned persistence",
    );
  }
  let hasTargetMarker = existsSync(targetMarkerPath);
  if (
    !hasTargetMarker &&
    (createdTarget || (recovering && targetEntries.length === 0))
  ) {
    try {
      linkSync(paths.reservation, targetMarkerPath);
      hasTargetMarker = true;
    } catch (error) {
      if (createdTarget) removeOwnedStage(state.targetDir, targetIdentity);
      throw error;
    }
  }
  if (hasTargetMarker) {
    const targetMarkerIdentity = lstatSync(targetMarkerPath);
    if (
      !targetMarkerIdentity.isFile() ||
      targetMarkerIdentity.isSymbolicLink() ||
      !sameIdentity(targetMarkerIdentity, state.reservationIdentity)
    ) {
      throw new PiLineageError(
        "CORRUPT_LINEAGE_TARGET",
        "Pi lineage clone target ownership marker is invalid",
      );
    }
  } else {
    let existingJsonlIdentity;
    let existingReceiptIdentity;
    try {
      existingJsonlIdentity = lstatSync(targetJsonlPath);
      existingReceiptIdentity = lstatSync(targetReceiptPath);
    } catch (error) {
      throw new PiLineageError(
        "CORRUPT_LINEAGE_TARGET",
        "An existing Pi lineage clone target has no ownership marker",
        { cause: error },
      );
    }
    if (
      !existingJsonlIdentity.isFile() ||
      existingJsonlIdentity.isSymbolicLink() ||
      !sameIdentity(existingJsonlIdentity, state.stagedIdentity) ||
      !existingReceiptIdentity.isFile() ||
      existingReceiptIdentity.isSymbolicLink() ||
      !sameIdentity(existingReceiptIdentity, state.receiptIdentity)
    ) {
      throw new PiLineageError(
        "CORRUPT_LINEAGE_TARGET",
        "An existing Pi lineage clone target is not reservation-owned",
      );
    }
  }
  fsyncDirectory(state.targetDir);
  fsyncDirectory(dirname(state.targetDir));
  await deps.onStage?.("cloneTargetReserved", {
    targetDir: state.targetDir,
    reservationPath: paths.reservation,
  });
  assertOwnedDirectory(state.targetDir, targetIdentity);
  state = validateCloneReservation(
    paths,
    normalizedInput,
    inputDigest,
    claim,
  );
  if (hasTargetMarker) {
    assertOwnedRegularFile(targetMarkerPath, state.reservationIdentity);
  }

  if (!existsSync(targetJsonlPath)) {
    linkSync(state.stagedPath, targetJsonlPath);
  }
  const targetJsonlIdentity = lstatSync(targetJsonlPath);
  if (
    !targetJsonlIdentity.isFile() ||
    targetJsonlIdentity.isSymbolicLink() ||
    !sameIdentity(targetJsonlIdentity, state.stagedIdentity)
  ) {
    throw new PiLineageError(
      "CORRUPT_LINEAGE_TARGET",
      "Pi lineage clone target history is not reservation-owned",
    );
  }
  fsyncOwnedRegularFile(targetJsonlPath, state.stagedIdentity);
  fsyncDirectory(state.targetDir);
  await deps.onStage?.("cloneJsonlPublished", {
    targetDir: state.targetDir,
    targetJsonlPath,
  });
  assertOwnedDirectory(state.targetDir, targetIdentity);
  state = validateCloneReservation(
    paths,
    normalizedInput,
    inputDigest,
    claim,
  );
  assertOwnedRegularFile(targetJsonlPath, state.stagedIdentity);

  if (!existsSync(targetReceiptPath)) {
    linkSync(state.receiptPath, targetReceiptPath);
  }
  const targetReceiptIdentity = lstatSync(targetReceiptPath);
  if (
    !targetReceiptIdentity.isFile() ||
    targetReceiptIdentity.isSymbolicLink() ||
    !sameIdentity(targetReceiptIdentity, state.receiptIdentity)
  ) {
    throw new PiLineageError(
      "CORRUPT_LINEAGE_TARGET",
      "Pi lineage clone target receipt is not reservation-owned",
    );
  }
  fsyncDirectory(state.targetDir);
  fsyncDirectory(dirname(state.targetDir));
  validateCloneReceipt(
    normalizedInput,
    inputDigest,
    claim,
    {
      result: state.candidate,
      artifactReceiptHash: state.reservation.receiptHash,
    },
    hasTargetMarker,
  );
  await deps.onStage?.("cloneArtifactPublished", {
    targetDir: state.targetDir,
    targetJsonlPath,
    targetReceiptPath,
    reservationPath: paths.reservation,
  });
  assertOwnedDirectory(state.targetDir, targetIdentity);
  state = validateCloneReservation(
    paths,
    normalizedInput,
    inputDigest,
    claim,
  );
  if (hasTargetMarker) {
    assertOwnedRegularFile(targetMarkerPath, state.reservationIdentity);
  }
  assertOwnedRegularFile(targetJsonlPath, state.stagedIdentity);
  assertOwnedRegularFile(targetReceiptPath, state.receiptIdentity);
  validateCloneReceipt(
    normalizedInput,
    inputDigest,
    claim,
    {
      result: state.candidate,
      artifactReceiptHash: state.reservation.receiptHash,
    },
    hasTargetMarker,
  );
  if (hasTargetMarker) {
    if (!removeOwnedTemp(targetMarkerPath, state.reservationIdentity)) {
      throw new PiLineageError(
        "CORRUPT_LINEAGE_TARGET",
        "Pi lineage clone target ownership marker changed before commit",
      );
    }
    fsyncDirectory(state.targetDir);
  }
  if (!removeOwnedTemp(paths.reservation, state.reservationIdentity)) {
    throw new PiLineageError(
      "CORRUPT_LINEAGE_TARGET",
      "Pi lineage clone reservation changed before commit",
    );
  }
  fsyncDirectory(paths.dir);
  assertOwnedDirectory(state.targetDir, targetIdentity);
  validateCloneReceipt(
    normalizedInput,
    inputDigest,
    claim,
    {
      result: state.candidate,
      artifactReceiptHash: state.reservation.receiptHash,
    },
  );
  removeOwnedStage(state.stageDir, state.stageIdentity, [
    { path: state.stagedPath, identity: state.stagedIdentity },
    { path: state.receiptPath, identity: state.receiptIdentity },
  ]);
  const completed = {
    result: state.candidate,
    artifactReceiptHash: state.reservation.receiptHash,
  };
  const validateArtifact = () =>
    validateCloneReceipt(
      normalizedInput,
      inputDigest,
      claim,
      completed,
    );
  const published = await publishResult(
    paths,
    inputDigest,
    claim,
    state.reservation.receiptHash,
    state.candidate,
    validateArtifact,
    attemptId,
    deps.onStage,
  );
  return recovering ? { ...published, action: "existing" } : published;
}

function validateSeedSnapshot(
  paths,
  normalizedInput,
  inputDigest,
  claim,
  completed = null,
) {
  const snapshot = readJsonStrict(
    paths.seedSnapshot,
    "CORRUPT_LINEAGE_TARGET",
  );
  const receipt = snapshot?.lineageReceipt;
  const serializedTurns = JSON.stringify(snapshot?.turns);
  if (
    !hasExactKeys(snapshot, [
      "schema",
      "version",
      "claimId",
      "inputDigest",
      "turns",
      "lineageReceipt",
    ]) ||
    !hasExactKeys(receipt, [
      "schema",
      "version",
      "claimId",
      "inputDigest",
      "executionOwnerConversationId",
      "processGeneration",
      "targetConversationId",
      "prefixTurnCount",
      "prefixSha256",
    ]) ||
    snapshot.schema !== SEED_SNAPSHOT_SCHEMA ||
    snapshot.version !== MANIFEST_VERSION ||
    snapshot.claimId !== claim.claimId ||
    snapshot.inputDigest !== inputDigest ||
    !Array.isArray(snapshot.turns) ||
    receipt.schema !== SEED_RECEIPT_SCHEMA ||
    receipt.version !== MANIFEST_VERSION ||
    receipt.claimId !== claim.claimId ||
    receipt.inputDigest !== inputDigest ||
    receipt.executionOwnerConversationId !==
      claim.executionOwnerConversationId ||
    receipt.processGeneration !== claim.processGeneration ||
    receipt.targetConversationId !== normalizedInput.targetConversationId ||
    !Number.isSafeInteger(receipt.prefixTurnCount) ||
    receipt.prefixTurnCount < 1 ||
    receipt.prefixTurnCount !== snapshot.turns.length ||
    receipt.prefixTurnCount !== normalizedInput.transcript.length ||
    !/^[a-f0-9]{64}$/.test(receipt.prefixSha256 ?? "") ||
    receipt.prefixSha256 !== digestBytes(serializedTurns) ||
    JSON.stringify(snapshot.turns) !== JSON.stringify(normalizedInput.transcript) ||
    (completed &&
      digestReceipt(receipt) !== completed.artifactReceiptHash)
  ) {
    throw new PiLineageError(
      "CORRUPT_LINEAGE_TARGET",
      "Published conversation lineage seed snapshot is invalid",
    );
  }
  return { snapshot, receipt };
}

async function ensureSeedContext(
  normalizedInput,
  lineageReceipt,
  attemptId,
  deps,
  { allowExisting, allowMutableExisting },
) {
  try {
    return await persistConversationSeed(
      normalizedInput.targetConversationId,
      normalizedInput.transcript,
      {
        attemptId,
        allowExisting,
        allowMutableExisting,
        lineageReceipt,
        onStage: deps.onStage,
      },
    );
  } catch (error) {
    if (
      /^(CORRUPT_LINEAGE_TARGET|LINEAGE_TARGET_CONFLICT):/.test(
        error?.message ?? "",
      )
    ) {
      const code = String(error.message).split(":", 1)[0];
      throw new PiLineageError(code, "Conversation lineage target is invalid", {
        cause: error,
      });
    }
    throw error;
  }
}

async function validateCompletedTarget(
  normalizedInput,
  inputDigest,
  claim,
  completed,
  deps,
  paths,
  attemptId,
) {
  if (completed.result.runtimeKind !== "pi") {
    await deps.withLocks([normalizedInput.targetConversationId], async () => {
      const { receipt } = validateSeedSnapshot(
        paths,
        normalizedInput,
        inputDigest,
        claim,
        completed,
      );
      await ensureSeedContext(
        normalizedInput,
        receipt,
        attemptId,
        deps,
        { allowExisting: true, allowMutableExisting: true },
      );
    });
    return;
  }
  if (normalizedInput.sources.length !== 1) {
    throw new PiLineageError(
      "CORRUPT_LINEAGE_TARGET",
      "A multi-source lineage target cannot contain a native clone result",
    );
  }
  await deps.withLocks([normalizedInput.targetConversationId], async () => {
    validateCloneReceipt(
      normalizedInput,
      inputDigest,
      claim,
      completed,
    );
  });
}

function locateSource(source) {
  let located;
  try {
    located = locatePiSession({ conversationId: source.conversationId });
  } catch (error) {
    throw new PiLineageError("CORRUPT_PI_SOURCE", "Pi lineage source is corrupt", {
      cause: error,
    });
  }
  if (
    located.found &&
    source.runtimeSessionId != null &&
    located.runtimeSessionId !== source.runtimeSessionId
  ) {
    throw new PiLineageError(
      "PI_RUNTIME_ID_MISMATCH",
      "Pi lineage source does not match its runtime identity",
    );
  }
  return located;
}

async function cloneOneSource(
  normalizedInput,
  inputDigest,
  claim,
  paths,
  attemptId,
  deps,
  located,
) {
  const targetDir = getSessionDir(normalizedInput.targetConversationId);
  if (pathEntryExists(paths.reservation)) {
    const recovered = validateCloneReservation(
      paths,
      normalizedInput,
      inputDigest,
      claim,
    );
    cleanupStaleJsonTemps({
      dir: paths.dir,
      finalPath: paths.reservation,
      stageName: "cloneReservation",
      validatePayload: (payload) =>
        JSON.stringify(payload) === JSON.stringify(recovered.reservation),
    });
    try {
      return await completeCloneReservation(
        paths,
        normalizedInput,
        inputDigest,
        claim,
        attemptId,
        deps,
        true,
      );
    } finally {
      if (!existsSync(paths.reservation)) {
        removeOwnedStage(recovered.stageDir, recovered.stageIdentity, [
          { path: recovered.stagedPath, identity: recovered.stagedIdentity },
          { path: recovered.receiptPath, identity: recovered.receiptIdentity },
        ]);
      }
    }
  }
  if (pathEntryExists(targetDir)) {
    if (!deps.allowExistingTarget) {
      throw new PiLineageError(
        "CORRUPT_LINEAGE_TARGET",
        "Unclaimed Pi lineage target persistence already exists",
      );
    }
    const receipt = readJsonStrict(
      join(targetDir, CLONE_RECEIPT_FILENAME),
      "CORRUPT_LINEAGE_TARGET",
    );
    const candidate = validateResultShape(
      {
        action: "cloned",
        runtimeKind: "pi",
        runtimeSessionId: receipt?.target?.runtimeSessionId,
        inputDigest,
      },
      inputDigest,
    );
    const completed = {
      result: candidate,
      artifactReceiptHash: digestReceipt(receipt),
    };
    validateCloneReceipt(
      normalizedInput,
      inputDigest,
      claim,
      completed,
    );
    const validateArtifact = () =>
      validateCloneReceipt(
        normalizedInput,
        inputDigest,
        claim,
        completed,
      );
    const published = await publishResult(
      paths,
      inputDigest,
      claim,
      completed.artifactReceiptHash,
      candidate,
      validateArtifact,
      attemptId,
      deps.onStage,
    );
    return { ...published, action: "existing" };
  }

  if (!located?.found) return null;

  const stageDir = join(
    dirname(targetDir),
    `.lineage-${normalizedInput.targetConversationId}-${attemptId}`,
  );
  mkdirSync(dirname(targetDir), { recursive: true });
  const stageIdentity = createOwnedStage(stageDir);
  const stageOwnedPaths = [];
  try {
    const manager = deps.forkFrom(
      located.path,
      normalizedInput.targetCwd,
      stageDir,
    );
    const stagedPath = manager.getSessionFile();
    if (!stagedPath || dirname(resolve(stagedPath)) !== resolve(stageDir)) {
      throw new PiLineageError(
        "LINEAGE_CLONE_FAILED",
        "Pi lineage clone did not persist in its owned stage",
      );
    }
    const stagedIdentity = fsyncOwnedRegularFile(
      stagedPath,
      null,
      "LINEAGE_CLONE_FAILED",
    );
    stageOwnedPaths.push({ path: stagedPath, identity: stagedIdentity });
    const stagedLines = readFileSync(stagedPath, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    const header = stagedLines[0];
    if (
      header?.type !== "session" ||
      typeof header.id !== "string" ||
      header.id.length === 0 ||
      header.id !== manager.getSessionId() ||
      resolve(header.parentSession ?? "") !== resolve(located.path) ||
      resolve(header.cwd ?? "") !== normalizedInput.targetCwd
    ) {
      throw new PiLineageError(
        "LINEAGE_CLONE_FAILED",
        "Staged Pi lineage clone failed validation",
      );
    }
    const receipt = buildCloneReceipt(
      normalizedInput,
      inputDigest,
      claim,
      located,
      { path: stagedPath, runtimeSessionId: header.id },
    );
    const receiptPath = join(stageDir, CLONE_RECEIPT_FILENAME);
    const receiptIdentity = writeJsonFlushedNew(receiptPath, receipt);
    stageOwnedPaths.push({ path: receiptPath, identity: receiptIdentity });
    await deps.onStage?.("cloneStaged", {
      stageDir,
      stagedPath,
      receiptPath,
    });
    assertOwnedDirectory(stageDir, stageIdentity);
    fsyncOwnedRegularFile(
      stagedPath,
      stagedIdentity,
      "LINEAGE_STAGE_UNAVAILABLE",
    );
    assertOwnedRegularFile(
      receiptPath,
      receiptIdentity,
      "LINEAGE_STAGE_UNAVAILABLE",
    );
    const reservation = buildCloneReservation(
      normalizedInput,
      inputDigest,
      claim,
      attemptId,
      stageDir,
      stageIdentity,
      stagedPath,
      stagedIdentity,
      receiptIdentity,
      receipt,
    );
    fsyncDirectory(dirname(stageDir));
    const published = await atomicPublishJson({
      dir: paths.dir,
      finalPath: paths.reservation,
      payload: reservation,
      attemptId,
      stageName: "cloneReservation",
      onStage: deps.onStage,
    });
    if (!published) {
      throw new PiLineageError(
        "CORRUPT_LINEAGE_TARGET",
        "A different Pi lineage clone reservation appeared",
      );
    }
    return await completeCloneReservation(
      paths,
      normalizedInput,
      inputDigest,
      claim,
      attemptId,
      deps,
      false,
    );
  } finally {
    if (!existsSync(paths.reservation)) {
      removeOwnedStage(stageDir, stageIdentity, stageOwnedPaths);
    }
  }
}

async function materializeSeedSnapshot(
  normalizedInput,
  inputDigest,
  claim,
  paths,
  attemptId,
  deps,
  recovering,
) {
  if (normalizedInput.transcript.length === 0) {
    if (recovering) {
      throw new PiLineageError(
        "CORRUPT_LINEAGE_TARGET",
        "Published conversation lineage seed snapshot cannot recover an empty transcript",
      );
    }
    return null;
  }
  const lineageReceipt = buildSeedReceipt(normalizedInput, inputDigest, claim);
  const snapshot = buildSeedSnapshot(
    normalizedInput,
    inputDigest,
    claim,
    lineageReceipt,
  );
  let snapshotPublished = false;
  if (!recovering) {
    snapshotPublished = await atomicPublishJson({
      dir: paths.dir,
      finalPath: paths.seedSnapshot,
      payload: snapshot,
      attemptId,
      stageName: "seedSnapshot",
      onStage: deps.onStage,
    });
    recovering = !snapshotPublished;
  }
  const result = {
    action: "seeded",
    runtimeKind: "unknown",
    runtimeSessionId: null,
    inputDigest,
  };
  const completed = {
    result,
    artifactReceiptHash: digestReceipt(lineageReceipt),
  };
  const validated = validateSeedSnapshot(
    paths,
    normalizedInput,
    inputDigest,
    claim,
    completed,
  );
  const persistenceAction = await ensureSeedContext(
    normalizedInput,
    validated.receipt,
    attemptId,
    deps,
    { allowExisting: recovering, allowMutableExisting: false },
  );
  const validateArtifact = () =>
    validateSeedSnapshot(
      paths,
      normalizedInput,
      inputDigest,
      claim,
      completed,
    );
  const published = await publishResult(
    paths,
    inputDigest,
    claim,
    completed.artifactReceiptHash,
    result,
    validateArtifact,
    attemptId,
    deps.onStage,
  );
  return recovering || persistenceAction === "existing" || !snapshotPublished
    ? { ...published, action: "existing" }
    : published;
}

async function seedTranscript(
  normalizedInput,
  inputDigest,
  claim,
  paths,
  attemptId,
  deps,
  sourceLockHeld = false,
) {
  if (normalizedInput.transcript.length === 0) return null;
  const trueMerge = normalizedInput.sources.length > 1;
  const lockIds = trueMerge
    ? [normalizedInput.targetConversationId]
    : [
        normalizedInput.sources[0].conversationId,
        normalizedInput.targetConversationId,
      ];
  const persistSeed = async () => {
    if (!trueMerge && !sourceLockHeld) {
      const source = normalizedInput.sources[0];
      deps.evictSource(source.conversationId, "lineage_seed");
      locateSource(source);
    }
    return materializeSeedSnapshot(
      normalizedInput,
      inputDigest,
      claim,
      paths,
      attemptId,
      deps,
      false,
    );
  };
  return sourceLockHeld ? persistSeed() : deps.withLocks(lockIds, persistSeed);
}

/**
 * Prepare Pi-native lineage persistence by cloning one valid Pi source or by
 * atomically seeding the ordered transcript when native cloning is unavailable.
 */
export async function preparePiLineage(input, overrides = {}) {
  const normalizedInput = normalizeInput(input);
  const inputDigest = digestInput(normalizedInput);
  const paths = manifestPaths(normalizedInput.targetConversationId);
  const attemptId = overrides.attemptId ?? randomUUID();
  if (!/^[a-zA-Z0-9-]+$/.test(attemptId)) {
    throw new PiLineageError(
      "INVALID_LINEAGE_INPUT",
      "Lineage attempt identity is invalid",
    );
  }
  cleanupStaleJsonTemps({
    dir: paths.dir,
    finalPath: paths.claim,
    stageName: "claim",
    validatePayload: (payload) =>
      validateClaim(payload, normalizedInput, inputDigest),
  });
  preflightUnclaimedTarget(paths, normalizedInput.targetConversationId);
  const targetClaim = await claimTarget(
    paths,
    normalizedInput,
    inputDigest,
    attemptId,
    overrides.onStage,
  );
  const deps = {
    withLocks: overrides.withLocks ?? withPiConversationLocks,
    evictSource: overrides.evictSource ?? evictPiSession,
    forkFrom:
      overrides.forkFrom ??
      ((sourcePath, targetCwd, stageDir) =>
        SessionManager.forkFrom(sourcePath, targetCwd, stageDir)),
    onStage: overrides.onStage,
    allowExistingTarget: targetClaim.existing,
  };
  const releasePublication = await acquireTargetPublication(
    paths,
    targetClaim.claim,
    attemptId,
  );
  try {
    cleanupStaleJsonTemps({
      dir: paths.dir,
      finalPath: paths.result,
      stageName: "result",
      validatePayload: (payload) =>
        validateResultManifest(payload, inputDigest, targetClaim.claim),
    });
    const serializedClaim = validateClaim(
      readJsonStrict(paths.claim, "CORRUPT_LINEAGE_TARGET"),
      normalizedInput,
      inputDigest,
    );
    const expectedSeedSnapshot = buildSeedSnapshot(
      normalizedInput,
      inputDigest,
      serializedClaim,
      buildSeedReceipt(normalizedInput, inputDigest, serializedClaim),
    );
    cleanupStaleJsonTemps({
      dir: paths.dir,
      finalPath: paths.seedSnapshot,
      stageName: "seedSnapshot",
      validatePayload: (payload) =>
        JSON.stringify(payload) === JSON.stringify(expectedSeedSnapshot),
    });
    const targetDir = getSessionDir(normalizedInput.targetConversationId);
    const contextPath = join(
      appDataDir(),
      "context",
      `${normalizedInput.targetConversationId}.json`,
    );
    const hasConflict = pathEntryExists(paths.conflict);
    const hasSeedSnapshot = pathEntryExists(paths.seedSnapshot);
    const hasReservation = pathEntryExists(paths.reservation);
    const hasTarget = pathEntryExists(targetDir);
    const hasResult = pathEntryExists(paths.result);
    const hasContext = pathEntryExists(contextPath);
    if (hasConflict) {
      throw new PiLineageError(
        "CORRUPT_LINEAGE_TARGET",
        "Pi lineage clone target previously collided with unowned persistence",
      );
    }
    if (hasSeedSnapshot && (hasReservation || hasTarget)) {
      throw new PiLineageError(
        "CORRUPT_LINEAGE_TARGET",
        "Pi lineage target contains mixed clone and seed persistence",
      );
    }
    const existing = hasResult
      ? completedResult(paths, inputDigest, serializedClaim)
      : null;
    if (existing) {
      const completedClone = existing.result.runtimeKind === "pi";
      if (
        (completedClone &&
          (hasSeedSnapshot || hasReservation || !hasTarget)) ||
        (!completedClone &&
          (!hasSeedSnapshot || hasReservation || hasTarget))
      ) {
        throw new PiLineageError(
          "CORRUPT_LINEAGE_TARGET",
          "Pi lineage result contradicts its durable artifact family",
        );
      }
      await validateCompletedTarget(
        normalizedInput,
        inputDigest,
        serializedClaim,
        existing,
        deps,
        paths,
        attemptId,
      );
      return { ...existing.result, action: "existing" };
    }
    if (hasContext && !hasSeedSnapshot) {
      throw new PiLineageError(
        "CORRUPT_LINEAGE_TARGET",
        "Mutable conversation context is not a durable lineage artifact",
      );
    }
    if (hasReservation) {
      if (normalizedInput.sources.length !== 1) {
        throw new PiLineageError(
          "CORRUPT_LINEAGE_TARGET",
          "A multi-source lineage target cannot contain a clone reservation",
        );
      }
      return await deps.withLocks(
        [normalizedInput.targetConversationId],
        () =>
          cloneOneSource(
            normalizedInput,
            inputDigest,
            serializedClaim,
            paths,
            attemptId,
            deps,
            null,
          ),
      );
    }
    if (hasSeedSnapshot) {
      return await deps.withLocks(
        [normalizedInput.targetConversationId],
        () =>
          materializeSeedSnapshot(
            normalizedInput,
            inputDigest,
            serializedClaim,
            paths,
            attemptId,
            deps,
            true,
          ),
      );
    }
    if (hasTarget) {
      if (normalizedInput.sources.length !== 1) {
        throw new PiLineageError(
          "CORRUPT_LINEAGE_TARGET",
          "A multi-source lineage target cannot contain a native clone",
        );
      }
      return await deps.withLocks(
        [normalizedInput.targetConversationId],
        () =>
          cloneOneSource(
            normalizedInput,
            inputDigest,
            serializedClaim,
            paths,
            attemptId,
            deps,
            null,
          ),
      );
    }
    if (normalizedInput.sources.length === 1) {
      const source = normalizedInput.sources[0];
      return await deps.withLocks(
        [source.conversationId, normalizedInput.targetConversationId],
        async () => {
          deps.evictSource(source.conversationId, "lineage_prepare");
          const located = locateSource(source);
          const cloned = await cloneOneSource(
            normalizedInput,
            inputDigest,
            serializedClaim,
            paths,
            attemptId,
            deps,
            located,
          );
          if (cloned) return cloned;
          const seeded = await seedTranscript(
            normalizedInput,
            inputDigest,
            serializedClaim,
            paths,
            attemptId,
            deps,
            true,
          );
          if (seeded) return seeded;
          throw new PiLineageError(
            "NO_CONTINUITY_SOURCE",
            "No valid Pi persistence or transcript was available for lineage continuity",
          );
        },
      );
    }
    const merged = await seedTranscript(
      normalizedInput,
      inputDigest,
      serializedClaim,
      paths,
      attemptId,
      deps,
    );
    if (merged) return merged;
    throw new PiLineageError(
      "NO_CONTINUITY_SOURCE",
      "No valid Pi persistence or transcript was available for lineage continuity",
    );
  } finally {
    releasePublication();
  }
}

/**
 * Map lineage preparation onto the narrow sidecar control response. Only
 * errors created by this module may expose their safe code/message; native
 * runtime and filesystem errors are deliberately collapsed.
 */
export async function preparePiLineageEvent(
  command,
  prepare = preparePiLineage,
) {
  const attestation = {
    executionOwnerConversationId:
      process.env.ORION_BOUND_CONVERSATION_ID ?? "",
    processGeneration: process.env.ORION_PROCESS_GENERATION ?? "",
  };
  try {
    const result = await prepare(command);
    return {
      type: "sessionLineagePrepared",
      id: command.id,
      success: true,
      action: result.action,
      runtimeKind: result.runtimeKind,
      runtimeSessionId: result.runtimeSessionId,
      inputDigest: result.inputDigest,
      ...attestation,
    };
  } catch (error) {
    const typed = error instanceof PiLineageError;
    return {
      type: "sessionLineagePrepared",
      id: command.id,
      success: false,
      code: typed ? error.code : "LINEAGE_PREPARATION_FAILED",
      message: typed
        ? error.message
        : "Pi lineage preparation failed unexpectedly",
      ...attestation,
    };
  }
}
