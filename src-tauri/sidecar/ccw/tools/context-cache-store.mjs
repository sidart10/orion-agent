/**
 * Context Cache Store - In-memory cache with TTL and LRU eviction
 * Stores packed file contents with session-based lifecycle management.
 *
 * Ported from CCW:
 *   ccw/src/tools/context-cache-store.ts (368 LOC)
 *
 * Deviations:
 * - TypeScript interfaces replaced with JSDoc @typedef blocks
 * - private fields use underscore prefix (no TS private keyword)
 * - setInterval is unref()'d so Node can exit cleanly
 * - No persistence (matches CCW: in-memory only)
 */

// ── Typedefs ─────────────────────────────────────────────────────────────

/**
 * @typedef {Object} CacheMetadata
 * @property {string[]} files - Source file paths
 * @property {string[]} patterns - Original @patterns
 * @property {number} total_bytes - Total content bytes
 * @property {number} file_count - Number of files packed
 */

/**
 * @typedef {Object} CacheEntry
 * @property {string} session_id
 * @property {number} created_at - Timestamp ms
 * @property {number} accessed_at - Last access timestamp
 * @property {number} ttl - TTL in ms
 * @property {string} content - Packed file content
 * @property {CacheMetadata} metadata
 */

/**
 * @typedef {Object} PagedReadResult
 * @property {string} content - Current page content
 * @property {number} offset - Current byte offset
 * @property {number} limit - Requested bytes
 * @property {number} total_bytes - Total content bytes
 * @property {boolean} has_more - Has more content
 * @property {number|null} next_offset - Next page offset (null if no more)
 */

/**
 * @typedef {Object} CacheStatus
 * @property {number} entries - Total cache entries
 * @property {number} total_bytes - Total bytes cached
 * @property {string|null} oldest_session
 * @property {string|null} newest_session
 */

/**
 * @typedef {Object} SessionStatus
 * @property {string} session_id
 * @property {boolean} exists
 * @property {string[]} [files]
 * @property {number} [file_count]
 * @property {number} [total_bytes]
 * @property {string} [created_at]
 * @property {string} [expires_at]
 * @property {string} [accessed_at]
 * @property {number} [ttl_remaining_ms]
 */

// ── Constants ─────────────────────────────────────────────────────────────

const DEFAULT_MAX_ENTRIES = 100;
const DEFAULT_TTL_MS = 30 * 60 * 1000; // 30 minutes
const DEFAULT_PAGE_SIZE = 65536; // 64KB

// ── Class ─────────────────────────────────────────────────────────────────

/**
 * Context Cache Store
 * Manages in-memory cache with TTL expiration and LRU eviction.
 */
class ContextCacheStore {
  constructor(options = {}) {
    this._cache = new Map();
    this._maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this._defaultTTL = options.defaultTTL ?? DEFAULT_TTL_MS;
    this._cleanupInterval = null;

    // Start periodic cleanup
    const cleanupMs = options.cleanupIntervalMs ?? 60000; // 1 minute
    this._cleanupInterval = setInterval(() => {
      this._cleanupExpired();
    }, cleanupMs);

    // Allow cleanup interval to not keep process alive
    if (this._cleanupInterval.unref) {
      this._cleanupInterval.unref();
    }
  }

  /**
   * Store packed content in cache.
   * @param {string} sessionId
   * @param {string} content
   * @param {CacheMetadata} metadata
   * @param {number} [ttl]
   * @returns {CacheEntry}
   */
  set(sessionId, content, metadata, ttl) {
    const now = Date.now();
    const entryTTL = ttl ?? this._defaultTTL;

    // Evict if at capacity
    if (this._cache.size >= this._maxEntries && !this._cache.has(sessionId)) {
      this._evictOldest();
    }

    const entry = {
      session_id: sessionId,
      created_at: now,
      accessed_at: now,
      ttl: entryTTL,
      content,
      metadata,
    };

    this._cache.set(sessionId, entry);
    return entry;
  }

  /**
   * Get cache entry by session ID.
   * @param {string} sessionId
   * @returns {CacheEntry|null}
   */
  get(sessionId) {
    const entry = this._cache.get(sessionId);

    if (!entry) {
      return null;
    }

    // Check TTL expiration
    if (this._isExpired(entry)) {
      this._cache.delete(sessionId);
      return null;
    }

    // Update access time (LRU)
    entry.accessed_at = Date.now();
    return entry;
  }

  /**
   * Read content with pagination.
   * @param {string} sessionId
   * @param {number} [offset=0]
   * @param {number} [limit=DEFAULT_PAGE_SIZE]
   * @returns {PagedReadResult|null}
   */
  read(sessionId, offset = 0, limit = DEFAULT_PAGE_SIZE) {
    const entry = this.get(sessionId);

    if (!entry) {
      return null;
    }

    const content = entry.content;
    const totalBytes = Buffer.byteLength(content, "utf-8");

    // Character-based slicing (approximate byte offset, works for most use cases)
    const charOffset = Math.min(offset, content.length);
    const charLimit = Math.min(limit, content.length - charOffset);

    const pageContent = content.slice(charOffset, charOffset + charLimit);
    const endOffset = charOffset + pageContent.length;
    const hasMore = endOffset < content.length;

    return {
      content: pageContent,
      offset: charOffset,
      limit: charLimit,
      total_bytes: totalBytes,
      has_more: hasMore,
      next_offset: hasMore ? endOffset : null,
    };
  }

  /**
   * Release (delete) cache entry.
   * @param {string} sessionId
   * @returns {{ released: boolean, freed_bytes: number }}
   */
  release(sessionId) {
    const entry = this._cache.get(sessionId);

    if (!entry) {
      return { released: false, freed_bytes: 0 };
    }

    const freedBytes = entry.metadata.total_bytes;
    this._cache.delete(sessionId);

    return { released: true, freed_bytes: freedBytes };
  }

  /**
   * Get per-session status.
   * @param {string} sessionId
   * @returns {SessionStatus}
   */
  getSessionStatus(sessionId) {
    const entry = this._cache.get(sessionId);

    if (!entry) {
      return { session_id: sessionId, exists: false };
    }

    if (this._isExpired(entry)) {
      this._cache.delete(sessionId);
      return { session_id: sessionId, exists: false };
    }

    const now = Date.now();
    const expiresAt = entry.created_at + entry.ttl;
    const ttlRemaining = Math.max(0, expiresAt - now);

    return {
      session_id: sessionId,
      exists: true,
      files: entry.metadata.files,
      file_count: entry.metadata.file_count,
      total_bytes: entry.metadata.total_bytes,
      created_at: new Date(entry.created_at).toISOString(),
      expires_at: new Date(expiresAt).toISOString(),
      accessed_at: new Date(entry.accessed_at).toISOString(),
      ttl_remaining_ms: ttlRemaining,
    };
  }

  /**
   * Get overall cache status.
   * @returns {CacheStatus}
   */
  getStatus() {
    let totalBytes = 0;
    let oldest = null;
    let newest = null;

    for (const entry of this._cache.values()) {
      if (this._isExpired(entry)) continue;

      totalBytes += entry.metadata.total_bytes;

      if (!oldest || entry.created_at < oldest.created_at) {
        oldest = entry;
      }
      if (!newest || entry.created_at > newest.created_at) {
        newest = entry;
      }
    }

    return {
      entries: this._cache.size,
      total_bytes: totalBytes,
      oldest_session: oldest?.session_id ?? null,
      newest_session: newest?.session_id ?? null,
    };
  }

  /**
   * Cleanup expired entries.
   * @returns {{ removed: number }}
   */
  cleanupExpired() {
    return this._cleanupExpired();
  }

  /**
   * Clear all cache entries.
   * @returns {{ removed: number }}
   */
  clear() {
    const count = this._cache.size;
    this._cache.clear();
    return { removed: count };
  }

  /**
   * Check if session exists and is valid.
   * @param {string} sessionId
   * @returns {boolean}
   */
  has(sessionId) {
    const entry = this._cache.get(sessionId);
    if (!entry) return false;
    if (this._isExpired(entry)) {
      this._cache.delete(sessionId);
      return false;
    }
    return true;
  }

  /**
   * List all session IDs.
   * @returns {string[]}
   */
  listSessions() {
    return Array.from(this._cache.keys());
  }

  /**
   * Stop cleanup timer (for graceful shutdown / testing).
   */
  destroy() {
    if (this._cleanupInterval) {
      clearInterval(this._cleanupInterval);
      this._cleanupInterval = null;
    }
  }

  // ── Private helpers ────────────────────────────────────────────────────

  /**
   * @param {CacheEntry} entry
   * @param {number} [now]
   * @returns {boolean}
   */
  _isExpired(entry, now) {
    const currentTime = now ?? Date.now();
    return currentTime > entry.created_at + entry.ttl;
  }

  /** Evict the least-recently-accessed entry. */
  _evictOldest() {
    let oldest = null;

    for (const [sessionId, entry] of this._cache.entries()) {
      if (!oldest || entry.accessed_at < oldest[1].accessed_at) {
        oldest = [sessionId, entry];
      }
    }

    if (oldest) {
      this._cache.delete(oldest[0]);
    }
  }

  /**
   * @returns {{ removed: number }}
   */
  _cleanupExpired() {
    let removed = 0;
    const now = Date.now();

    for (const [sessionId, entry] of this._cache.entries()) {
      if (this._isExpired(entry, now)) {
        this._cache.delete(sessionId);
        removed++;
      }
    }

    return { removed };
  }
}

// ── Singleton ─────────────────────────────────────────────────────────────

/** @type {ContextCacheStore|null} */
let _cacheInstance = null;

/**
 * Get the singleton cache instance.
 * @param {{ maxEntries?: number, defaultTTL?: number, cleanupIntervalMs?: number }} [options]
 * @returns {ContextCacheStore}
 */
export function getContextCacheStore(options) {
  if (!_cacheInstance) {
    _cacheInstance = new ContextCacheStore(options);
  }
  return _cacheInstance;
}

/**
 * Reset the cache instance (for testing).
 */
export function resetContextCacheStore() {
  if (_cacheInstance) {
    _cacheInstance.destroy();
    _cacheInstance = null;
  }
}

export { ContextCacheStore };
