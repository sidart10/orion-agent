/**
 * Startup Performance Fixes - Unit Tests
 *
 * Tests the 3 key performance optimizations that reduce startup IPC overhead:
 *
 * Fix 1: Migration skip guard (runner.ts)
 *   - applyMigrations() checks schema_migrations completeness
 *   - If already at LATEST_MIGRATION_VERSION with required stamps, skip the
 *     heavyweight chain while still attesting migration 0063's identity guards
 *
 * Fix 2: Schema creation skip (init.ts)
 *   - _doInitialize() checks sqlite_master for core tables
 *   - If all 3 exist (conversations, messages, session_index), skip createTables
 *
 * Fix 6: Batch catalog upsert (connection-cache.ts)
 *   - upsertCatalog() uses compound INSERT VALUES instead of loop
 *   - N entries = 1 db.execute call
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { IDatabase } from "@/db/types";
import {
  highestChainedMigration,
  parseLatestMigrationVersion,
} from "../../helpers/migration-runner-source";

const runnerSource = readFileSync(join(process.cwd(), "src/db/migrations/runner.ts"), "utf8");
// Fully-migrated MAX(version) for the skip-guard mocks — never a literal.
const LATEST = parseLatestMigrationVersion(runnerSource);

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

// Mock db singleton for connection-cache tests
const mockDbSingleton: IDatabase = {
  execute: vi.fn(),
  select: vi.fn(),
};
vi.mock("@/db", () => ({
  db: mockDbSingleton,
}));

// Mock connection module for init.ts tests
vi.mock("@/db/connection", () => ({
  getDatabase: vi.fn(),
  getVaultDatabase: vi.fn(),
  resetDatabase: vi.fn(),
  setDatabase: vi.fn(),
}));

// Mock initialSchema with a multi-statement string
vi.mock("@/db/migrations/sql", () => ({
  initialSchema: [
    "CREATE TABLE `conversations` (id TEXT PRIMARY KEY)",
    "--> statement-breakpoint",
    "CREATE TABLE `messages` (id TEXT PRIMARY KEY)",
    "--> statement-breakpoint",
    "CREATE TABLE `session_index` (id TEXT PRIMARY KEY)",
  ].join("\n"),
}));

// Mock the migration runner for init.ts tests
vi.mock("@/db/migrations/runner", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/db/migrations/runner")>();
  return {
    ...actual,
    // Keep the real applyMigrations for runner tests; init tests mock at call level
  };
});

// Mock yaml-id-migration
vi.mock("@/db/migrations/yaml-id-migration", () => ({
  migrateYamlIds: vi.fn().mockResolvedValue(undefined),
}));

// Mock seed default areas
vi.mock("@/lib/para/areas", () => ({
  seedDefaultAreas: vi.fn().mockResolvedValue(undefined),
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const CANONICAL_IDENTITY_TRIGGER_ROWS = [
  {
    name: "trg_orion_database_identity_delete_immutable",
    tbl_name: "orion_database_identity",
    sql: "CREATE TRIGGER trg_orion_database_identity_delete_immutable BEFORE DELETE ON orion_database_identity FOR EACH ROW BEGIN SELECT RAISE(ABORT, 'Orion database identity is immutable'); END",
  },
  {
    name: "trg_orion_database_identity_insert_immutable",
    tbl_name: "orion_database_identity",
    sql: "CREATE TRIGGER trg_orion_database_identity_insert_immutable BEFORE INSERT ON orion_database_identity FOR EACH ROW WHEN EXISTS (SELECT 1 FROM orion_database_identity) BEGIN SELECT RAISE(ABORT, 'Orion database identity is immutable'); END",
  },
  {
    name: "trg_orion_database_identity_update_immutable",
    tbl_name: "orion_database_identity",
    sql: "CREATE TRIGGER trg_orion_database_identity_update_immutable BEFORE UPDATE ON orion_database_identity FOR EACH ROW BEGIN SELECT RAISE(ABORT, 'Orion database identity is immutable'); END",
  },
];

function createMockDb(overrides?: Partial<IDatabase>): IDatabase {
  const overriddenExecute = overrides?.execute;
  const overriddenSelect = overrides?.select;
  return {
    ...overrides,
    execute: vi.fn().mockImplementation(async (sql: string, params?: unknown[]) => {
      if (overriddenExecute) {
        return overriddenExecute(sql, params);
      }
    }),
    select: vi.fn().mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes('FROM orion_database_identity')) {
        return [{ singleton: 1, instance_id: 'a'.repeat(64) }];
      }
      if (
        sql.includes('FROM sqlite_master') &&
        sql.includes('trg_orion_database_identity_insert_immutable')
      ) {
        return CANONICAL_IDENTITY_TRIGGER_ROWS;
      }
      if (overriddenSelect) {
        return overriddenSelect(sql, params);
      }
      return [];
    }),
  };
}

// =============================================================================
// Fix 1: Migration Skip Guard (runner.ts)
// =============================================================================

describe("Fix 1: Migration skip guard (applyMigrations)", () => {
  let applyMigrations: typeof import("@/db/migrations/runner").applyMigrations;
  let LATEST_MIGRATION_VERSION: number;

  beforeEach(async () => {
    vi.clearAllMocks();
    // Import the real functions from runner
    const runner = await import("@/db/migrations/runner");
    applyMigrations = runner.applyMigrations;
    LATEST_MIGRATION_VERSION = runner.LATEST_MIGRATION_VERSION;
  });

  it("LATEST_MIGRATION_VERSION equals the highest migration chained in applyMigrations()", () => {
    expect(LATEST_MIGRATION_VERSION).toBe(highestChainedMigration(runnerSource));
  });

  it("skips non-attestation migrations when max version >= LATEST_MIGRATION_VERSION", async () => {
    const db = createMockDb({
      // Fully migrated: at LATEST, both backfilled migrations (48, 49)
      // and current required migrations (56-63) are stamped.
      select: vi
        .fn()
        .mockResolvedValue([{ max_v: LATEST, backfilled: 2, required_current: 8 }]),
    });

    await applyMigrations(db);

    // Completeness check plus bounded 0063 stamp, identity, catalog, and
    // identity re-read attestation, plus the 0064 + 0065 + 0066 stamp probes (#587 Phases B/C2,
    // social-table drop — already stamped here, so each adds one select and no execute). Trigger
    // CREATE IF NOT EXISTS is the only execute work retained on this path.
    expect(db.select).toHaveBeenCalledTimes(8);
    expect(db.select).toHaveBeenNthCalledWith(
      1,
      "SELECT MAX(version) as max_v, SUM(CASE WHEN version IN (48, 49) THEN 1 ELSE 0 END) as backfilled, SUM(CASE WHEN version IN (56, 57, 58, 59, 60, 61, 62, 63) THEN 1 ELSE 0 END) as required_current FROM schema_migrations",
    );
    expect(db.execute).toHaveBeenCalledTimes(3);
    expect(
      (db.execute as ReturnType<typeof vi.fn>).mock.calls.every(([sql]) =>
        String(sql).includes("CREATE TRIGGER IF NOT EXISTS trg_orion_database_identity_"),
      ),
    ).toBe(true);
  });

  it("skips non-attestation migrations when max version > LATEST_MIGRATION_VERSION", async () => {
    const db = createMockDb({
      select: vi
        .fn()
        .mockResolvedValue([{ max_v: 99, backfilled: 2, required_current: 8 }]),
    });

    await applyMigrations(db);

    expect(db.select).toHaveBeenCalledTimes(8);
    expect(db.execute).toHaveBeenCalledTimes(3);
    expect(
      (db.execute as ReturnType<typeof vi.fn>).mock.calls.every(([sql]) =>
        String(sql).includes("CREATE TRIGGER IF NOT EXISTS trg_orion_database_identity_"),
      ),
    ).toBe(true);
  });

  it("repairs missing required current migrations when a future version sentinel exists", async () => {
    const db = createMockDb({
      select: vi
        .fn()
        .mockResolvedValueOnce([
          { max_v: 9009, backfilled: 2, required_current: 0 },
        ])
        .mockResolvedValue([]),
    });

    await applyMigrations(db);

    const executeSql = (db.execute as ReturnType<typeof vi.fn>).mock.calls.map(
      ([sql]) => String(sql),
    );
    // Initial completeness probe + required migration stamp probes + 0063's
    // initial singleton validation, canonical trigger attestation, and final
    // singleton re-read, plus the 0064 + 0065 + 0066 stamp probes.
    expect(db.select).toHaveBeenCalledTimes(15);
    expect(executeSql.some((sql) => sql.includes("social_scheduled_posts"))).toBe(
      true,
    );
    expect(
      executeSql.some((sql) => sql.includes("_migration_0057_status_backup")),
    ).toBe(true);
    expect(executeSql.some((sql) => sql.includes("active_request_id"))).toBe(
      false,
    );
    expect(
      executeSql.some((sql) => sql.includes("session_lineage_operations")),
    ).toBe(true);
  });

  it("runs migrations when max version >= LATEST but backfill (48, 49) incomplete", async () => {
    // An install that reached version 51 *before* migrations 0048 + 0049 were
    // wired into the chain: MAX(version) is 51 but neither 48 nor 49 is
    // stamped. The fast path must NOT skip — the chain has to run once so the
    // backfill guard can stamp 48 + 49 and create their tables.
    const db = createMockDb({
      select: vi.fn().mockResolvedValue([{ max_v: 51, backfilled: 0 }]),
    });

    await applyMigrations(db);

    // Fast path skipped → the full chain ran (many execute calls).
    expect(
      (db.execute as ReturnType<typeof vi.fn>).mock.calls.length,
    ).toBeGreaterThan(10);
  });

  it("runs all migrations when max version < LATEST_MIGRATION_VERSION", async () => {
    const db = createMockDb({
      select: vi.fn().mockResolvedValue([{ max_v: 31 }]),
    });

    await applyMigrations(db);

    // select is called once for MAX check, plus additional selects within migrations
    expect(db.select).toHaveBeenCalled();
    // execute must have been called many times (all the migration SQL statements)
    expect(
      (db.execute as ReturnType<typeof vi.fn>).mock.calls.length,
    ).toBeGreaterThan(10);
  });

  it("runs all migrations when schema_migrations table does not exist (select throws)", async () => {
    const db = createMockDb({
      select: vi
        .fn()
        .mockRejectedValueOnce(new Error("no such table: schema_migrations"))
        .mockResolvedValue([]), // Subsequent selects (e.g., migration 0019 check) succeed
    });

    await applyMigrations(db);

    // Despite the first select failing, migrations should run
    expect(
      (db.execute as ReturnType<typeof vi.fn>).mock.calls.length,
    ).toBeGreaterThan(10);
  });

  it("runs all migrations when MAX(version) returns null (empty table)", async () => {
    const db = createMockDb({
      select: vi
        .fn()
        .mockResolvedValueOnce([{ max_v: null }])
        .mockResolvedValue([]), // Subsequent selects
    });

    await applyMigrations(db);

    expect(
      (db.execute as ReturnType<typeof vi.fn>).mock.calls.length,
    ).toBeGreaterThan(10);
  });

  it("runs all migrations when select returns empty array", async () => {
    const db = createMockDb({
      select: vi.fn().mockResolvedValueOnce([]).mockResolvedValue([]),
    });

    await applyMigrations(db);

    expect(
      (db.execute as ReturnType<typeof vi.fn>).mock.calls.length,
    ).toBeGreaterThan(10);
  });
});

// =============================================================================
// Fix 2: Schema Creation Skip (init.ts)
// =============================================================================

describe("Fix 2: Schema creation skip (_doInitialize)", () => {
  let initializeDatabaseWithConnection: typeof import("@/db/init").initializeDatabaseWithConnection;

  beforeEach(async () => {
    vi.clearAllMocks();
    // Dynamic import to get mocked version
    const init = await import("@/db/init");
    initializeDatabaseWithConnection = init.initializeDatabaseWithConnection;
  });

  it("skips createTables when all 3 core tables exist", async () => {
    const executeCalls: string[] = [];
    const db = createMockDb({
      execute: vi.fn().mockImplementation(async (sql: string) => {
        executeCalls.push(sql);
      }),
      select: vi.fn().mockImplementation(async (sql: string) => {
        // sqlite_master check: return all 3 tables
        if (sql.includes("sqlite_master")) {
          return [
            { name: "conversations" },
            { name: "messages" },
            { name: "session_index" },
          ];
        }
        // MAX(version) check from migration runner — fully migrated.
        // Must report LATEST_MIGRATION_VERSION, both backfilled
        // migrations (48, 49), and current required migrations (56-63),
        // else applyMigrations() falls through to a repair path (which
        // executes CREATE TABLE statements and fails this skip assertion).
        if (sql.includes("MAX(version)")) {
          return [{ max_v: LATEST, backfilled: 2, required_current: 8 }];
        }
        if (sql.includes("SELECT version FROM schema_migrations WHERE version = 63")) {
          return [{ version: 63 }];
        }
        // 0064 (#587 Phase B) is an attestation-path migration too; an
        // already-stamped row makes its applier return before any DDL.
        if (sql.includes("SELECT version FROM schema_migrations WHERE version = 64")) {
          return [{ version: 64 }];
        }
        // 0065 (#587 Phase C2) rides the same attestation path.
        if (sql.includes("SELECT version FROM schema_migrations WHERE version = 65")) {
          return [{ version: 65 }];
        }
        // 0066 (social-table drop) rides the same attestation path.
        if (sql.includes("SELECT version FROM schema_migrations WHERE version = 66")) {
          return [{ version: 66 }];
        }
        // PRAGMA checks
        if (sql.includes("journal_mode")) return [{ journal_mode: "wal" }];
        if (sql.includes("foreign_keys")) return [{ foreign_keys: 1 }];
        // Final table verification
        if (sql.includes("sqlite_master") && sql.includes("?")) {
          return [
            { name: "conversations" },
            { name: "messages" },
            { name: "session_index" },
          ];
        }
        return [];
      }),
    });

    await initializeDatabaseWithConnection(db);

    // Should NOT contain any CREATE TABLE statements (from initialSchema)
    const createTableCalls = executeCalls.filter((sql) =>
      sql.includes("CREATE TABLE"),
    );
    expect(createTableCalls).toHaveLength(0);
  });

  it("runs createTables when some core tables are missing", async () => {
    const executeCalls: string[] = [];
    const db = createMockDb({
      execute: vi.fn().mockImplementation(async (sql: string) => {
        executeCalls.push(sql);
      }),
      select: vi.fn().mockImplementation(async (sql: string) => {
        // sqlite_master check: only 1 of 3 tables exists
        if (sql.includes("sqlite_master") && !sql.includes("?")) {
          return [{ name: "conversations" }];
        }
        // MAX(version) check from migration runner — fully migrated
        if (sql.includes("MAX(version)")) {
          return [{ max_v: 32 }];
        }
        // PRAGMA checks
        if (sql.includes("journal_mode")) return [{ journal_mode: "wal" }];
        if (sql.includes("foreign_keys")) return [{ foreign_keys: 1 }];
        // Final table verification (after createTables runs)
        if (sql.includes("sqlite_master") && sql.includes("?")) {
          return [
            { name: "conversations" },
            { name: "messages" },
            { name: "session_index" },
          ];
        }
        return [];
      }),
    });

    await initializeDatabaseWithConnection(db);

    // Should contain CREATE TABLE statements (from initialSchema mock)
    const createTableCalls = executeCalls.filter((sql) =>
      sql.includes("CREATE TABLE"),
    );
    expect(createTableCalls.length).toBeGreaterThan(0);
  });

  it("runs createTables when no core tables exist (fresh DB)", async () => {
    const executeCalls: string[] = [];
    const db = createMockDb({
      execute: vi.fn().mockImplementation(async (sql: string) => {
        executeCalls.push(sql);
      }),
      select: vi.fn().mockImplementation(async (sql: string) => {
        // sqlite_master check: no tables
        if (sql.includes("sqlite_master") && !sql.includes("?")) {
          return [];
        }
        // MAX(version) — fresh DB, no schema_migrations
        if (sql.includes("MAX(version)")) {
          throw new Error("no such table: schema_migrations");
        }
        // PRAGMA checks
        if (sql.includes("journal_mode")) return [{ journal_mode: "wal" }];
        if (sql.includes("foreign_keys")) return [{ foreign_keys: 1 }];
        // Final table verification
        if (sql.includes("sqlite_master") && sql.includes("?")) {
          return [
            { name: "conversations" },
            { name: "messages" },
            { name: "session_index" },
          ];
        }
        return [];
      }),
    });

    await initializeDatabaseWithConnection(db);

    const createTableCalls = executeCalls.filter((sql) =>
      sql.includes("CREATE TABLE"),
    );
    expect(createTableCalls.length).toBeGreaterThan(0);
  });

  it("always runs PRAGMA statements regardless of table existence", async () => {
    const executeCalls: string[] = [];
    const db = createMockDb({
      execute: vi.fn().mockImplementation(async (sql: string) => {
        executeCalls.push(sql);
      }),
      select: vi.fn().mockImplementation(async (sql: string) => {
        // All tables exist
        if (sql.includes("sqlite_master") && !sql.includes("?")) {
          return [
            { name: "conversations" },
            { name: "messages" },
            { name: "session_index" },
          ];
        }
        if (sql.includes("MAX(version)")) return [{ max_v: 33 }];
        if (sql.includes("journal_mode")) return [{ journal_mode: "wal" }];
        if (sql.includes("foreign_keys")) return [{ foreign_keys: 1 }];
        if (sql.includes("sqlite_master") && sql.includes("?")) {
          return [
            { name: "conversations" },
            { name: "messages" },
            { name: "session_index" },
          ];
        }
        return [];
      }),
    });

    await initializeDatabaseWithConnection(db);

    const pragmaCalls = executeCalls.filter((sql) => sql.startsWith("PRAGMA"));
    // 6 PRAGMA statements should always run
    expect(pragmaCalls).toHaveLength(6);
    expect(pragmaCalls).toContain("PRAGMA journal_mode = WAL");
    expect(pragmaCalls).toContain("PRAGMA foreign_keys = ON");
  });
});

// =============================================================================
// Fix 6: Batch Catalog Upsert (connection-cache.ts)
// =============================================================================

describe("Fix 6: Batch catalog upsert (upsertCatalog)", () => {
  let upsertCatalog: typeof import("@/lib/ipc/connection-cache").upsertCatalog;

  beforeEach(async () => {
    vi.clearAllMocks();
    (mockDbSingleton.execute as ReturnType<typeof vi.fn>).mockResolvedValue(
      undefined,
    );
    (mockDbSingleton.select as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    const cache = await import("@/lib/ipc/connection-cache");
    upsertCatalog = cache.upsertCatalog;
  });

  it("is a no-op for empty array (0 db calls)", async () => {
    await upsertCatalog([]);

    expect(mockDbSingleton.execute).not.toHaveBeenCalled();
    expect(mockDbSingleton.select).not.toHaveBeenCalled();
  });

  it("uses exactly 1 db.execute call for a single entry", async () => {
    await upsertCatalog([
      {
        slug: "gmail",
        displayName: "Gmail",
        fallbackIcon: "mail",
        category: "communication",
        authType: "oauth2",
      },
    ]);

    expect(mockDbSingleton.execute).toHaveBeenCalledTimes(1);
    const [sql, params] = (mockDbSingleton.execute as ReturnType<typeof vi.fn>)
      .mock.calls[0];
    expect(sql).toContain("INSERT INTO service_catalog");
    expect(sql).toContain("VALUES");
    expect(sql).toContain("ON CONFLICT(slug) DO UPDATE");
    // 13 params per entry (slug, display_name, description, iconify_icon, fallback_icon,
    //   category, auth_type, is_available, sort_order, logo_url, catalog_version, created_at, updated_at)
    expect(params).toHaveLength(13);
  });

  it("uses exactly 1 db.execute call for multiple entries (batch)", async () => {
    const entries = [
      {
        slug: "gmail",
        displayName: "Gmail",
        fallbackIcon: "mail",
        category: "communication",
        authType: "oauth2",
      },
      {
        slug: "slack",
        displayName: "Slack",
        fallbackIcon: "chat",
        category: "communication",
        authType: "oauth2",
      },
      {
        slug: "github",
        displayName: "GitHub",
        fallbackIcon: "code",
        category: "developer",
        authType: "oauth2",
      },
    ];

    await upsertCatalog(entries);

    // Still exactly 1 execute call (compound INSERT)
    expect(mockDbSingleton.execute).toHaveBeenCalledTimes(1);
    const [sql, params] = (mockDbSingleton.execute as ReturnType<typeof vi.fn>)
      .mock.calls[0];

    // Should have 3 value groups
    const valueGroups = sql.match(/\([\?,\s]+\)/g);
    expect(valueGroups).toHaveLength(3);

    // 13 params per entry * 3 entries = 39 params
    expect(params).toHaveLength(39);
  });

  it("includes correct field values in params", async () => {
    await upsertCatalog([
      {
        slug: "gmail",
        displayName: "Gmail",
        description: "Email service",
        iconifyIcon: "mdi:gmail",
        fallbackIcon: "mail",
        category: "communication",
        authType: "oauth2",
        isAvailable: 1,
        sortOrder: 50,
        logoUrl: "https://example.com/gmail.png",
        catalogVersion: 2,
      },
    ]);

    const [, params] = (mockDbSingleton.execute as ReturnType<typeof vi.fn>)
      .mock.calls[0];
    expect(params[0]).toBe("gmail"); // slug
    expect(params[1]).toBe("Gmail"); // display_name
    expect(params[2]).toBe("Email service"); // description
    expect(params[3]).toBe("mdi:gmail"); // iconify_icon
    expect(params[4]).toBe("mail"); // fallback_icon
    expect(params[5]).toBe("communication"); // category
    expect(params[6]).toBe("oauth2"); // auth_type
    expect(params[7]).toBe(1); // is_available
    expect(params[8]).toBe(50); // sort_order
    expect(params[9]).toBe("https://example.com/gmail.png"); // logo_url
    expect(params[10]).toBe(2); // catalog_version
    // params[11] and params[12] are created_at/updated_at (ISO timestamp strings)
    expect(typeof params[11]).toBe("string");
    expect(typeof params[12]).toBe("string");
  });

  it("applies defaults for optional fields (null, 1, 100, 1)", async () => {
    await upsertCatalog([
      {
        slug: "test",
        displayName: "Test",
        fallbackIcon: "icon",
        category: "other",
        authType: "api_key",
        // Omit optional fields: description, iconifyIcon, isAvailable, sortOrder, logoUrl, catalogVersion
      },
    ]);

    const [, params] = (mockDbSingleton.execute as ReturnType<typeof vi.fn>)
      .mock.calls[0];
    expect(params[2]).toBeNull(); // description defaults to null
    expect(params[3]).toBeNull(); // iconifyIcon defaults to null
    expect(params[7]).toBe(1); // isAvailable defaults to 1
    expect(params[8]).toBe(100); // sortOrder defaults to 100
    expect(params[9]).toBeNull(); // logoUrl defaults to null
    expect(params[10]).toBe(1); // catalogVersion defaults to 1
  });

  it("swallows db errors without throwing", async () => {
    (mockDbSingleton.execute as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error("SQLITE_ERROR: no such table: service_catalog"),
    );

    // Should not throw
    await expect(
      upsertCatalog([
        {
          slug: "test",
          displayName: "Test",
          fallbackIcon: "x",
          category: "a",
          authType: "b",
        },
      ]),
    ).resolves.toBeUndefined();
  });
});
