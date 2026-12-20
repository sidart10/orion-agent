import { mkdir, writeFile } from "fs/promises";
import { join } from "path";

import { getOrionHome } from "../lib/paths.mjs";

const retainedMemoryBridges = new Set();

function normalizeMemoryBridge(memoryBridge, invoke) {
  if (memoryBridge && typeof memoryBridge.invoke === "function") {
    return memoryBridge;
  }
  if (typeof invoke === "function") {
    return { invoke, handleResult: null };
  }
  return null;
}

function retainMemoryBridge(memoryBridge) {
  if (memoryBridge && typeof memoryBridge.handleResult === "function") {
    retainedMemoryBridges.add(memoryBridge);
  }
}

function releaseMemoryBridge(memoryBridge) {
  if (memoryBridge && typeof memoryBridge.handleResult === "function") {
    retainedMemoryBridges.delete(memoryBridge);
  }
}

export function triggerMemoryEnrichment(prompt, conversationId, invoke, logFn) {
  if (!conversationId || !prompt || typeof invoke !== "function") {
    return Promise.resolve();
  }

  const keywords = prompt
    .toLowerCase()
    .split(/[\s,.:;!?()\[\]{}"'`\-\/\\]+/)
    .filter((w) => w.length >= 3)
    .slice(0, 8);
  if (keywords.length === 0) return Promise.resolve();

  const searchQuery = keywords.join(" ");

  return Promise.resolve(
    invoke("memory_search", { query: searchQuery, maxResults: 5, minScore: 0.0 }),
  )
    .then(async (results) => {
      if (!results || results.length === 0) return;

      const lines = results.map((r) => {
        const snippet =
          r.snippet?.length > 200
            ? r.snippet.substring(0, 200) + "..."
            : r.snippet || "";
        const label = r.entityId
          ? `${r.source}:${r.entityId}`
          : r.source || "memory";
        return `- [${label}] ${snippet}`;
      });

      const enrichDir = join(getOrionHome(), ".cache", "memory-enrichment");
      await mkdir(enrichDir, { recursive: true });
      await writeFile(
        join(enrichDir, `${conversationId}.json`),
        JSON.stringify({ results: lines.join("\n"), ts: Date.now() }),
      );
      logFn(
        `[memory-enrichment] Wrote ${lines.length} results for ${conversationId}`,
      );
    })
    .catch((err) => {
      logFn(
        `[memory-enrichment] Failed for ${conversationId}: ${err?.message || String(err)}`,
      );
    });
}

export function scheduleMemoryEnrichment({
  prompt,
  conversationId,
  invoke,
  memoryBridge = null,
  logFn,
}) {
  const bridge = normalizeMemoryBridge(memoryBridge, invoke);
  if (!bridge || !conversationId || !prompt) {
    return Promise.resolve();
  }

  const jitter = Math.floor(Math.random() * 2000);
  return new Promise((resolve) => {
    setTimeout(() => {
      retainMemoryBridge(bridge);
      Promise.resolve(
        triggerMemoryEnrichment(prompt, conversationId, bridge.invoke, logFn),
      )
        .finally(() => {
          releaseMemoryBridge(bridge);
        })
        .then(resolve);
    }, jitter);
  });
}

export function forwardMemoryEnrichmentResult(command, activeMemoryBridges) {
  const seen = new Set();

  for (const bridge of activeMemoryBridges.values()) {
    if (!bridge || seen.has(bridge)) continue;
    seen.add(bridge);
    bridge.handleResult(command);
  }

  for (const bridge of retainedMemoryBridges) {
    if (!bridge || seen.has(bridge)) continue;
    seen.add(bridge);
    bridge.handleResult(command);
  }
}

export function _resetMemoryEnrichmentStateForTests() {
  retainedMemoryBridges.clear();
}
