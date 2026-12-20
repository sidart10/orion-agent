/**
 * Eval Environment Setup — creates a fully functional Orion runtime
 * for eval scenarios: test DB, vault with PARA structure, seed data.
 *
 * The real Tauri app sets ~28 env vars via configure_sidecar_env().
 * This module replicates the critical ones so the `orion` CLI,
 * PARA tools, media tools, and task management all work.
 */

import { join } from 'path';
import { mkdirSync, writeFileSync, copyFileSync, existsSync, rmSync } from 'fs';
import { tmpdir, homedir } from 'os';
import { randomUUID } from 'crypto';
import { mkdtempSync } from 'fs';
import { createRequire } from 'module';

const _require = createRequire(import.meta.url);

const EVAL_UID = 'eval-test-user';
const EVAL_DEVICE_ID = '00000000-eval-0000-0000-000000000000';

// PARA categories — uppercase (critical for path resolution)
const PARA_DIRS = ['Projects', 'Areas', 'Resources', 'Archive', 'Inbox'];

// Structural dirs inside Resources/
const RESOURCE_SUBDIRS = [
  'contacts', 'decisions', 'media', 'media/images', 'media/videos',
  'notes', 'session-logs', 'templates',
];

// Default areas (matches real vault seeding)
const DEFAULT_AREAS = [
  { id: 'area_health_fitness', name: 'Health & Fitness', slug: 'health-fitness' },
  { id: 'area_finances', name: 'Finances', slug: 'finances' },
  { id: 'area_relationships', name: 'Relationships', slug: 'relationships' },
  { id: 'area_career', name: 'Career', slug: 'career' },
  { id: 'area_business', name: 'Business', slug: 'business' },
  { id: 'area_learning', name: 'Learning', slug: 'learning' },
  { id: 'area_home', name: 'Home', slug: 'home' },
  { id: 'area_personal_development', name: 'Personal Development', slug: 'personal-development' },
];

// Test projects for eval scenarios
const TEST_PROJECTS = [
  {
    id: 'proj_moms_crochet',
    name: "Mom's Crochet Business",
    slug: 'moms-crochet-business',
    status: 'active',
    description: 'Helping mom launch her crochet business on Etsy.',
  },
  {
    id: 'proj_orion_launch',
    name: 'Orion Launch',
    slug: 'orion-launch',
    status: 'active',
    description: 'Orion product launch — pricing, marketing, beta users.',
  },
  {
    id: 'proj_apartment_hunt',
    name: 'Apartment Hunt',
    slug: 'apartment-hunt',
    status: 'active',
    description: 'Finding a new apartment in SF before lease ends.',
  },
];

/**
 * Create a fully scaffolded eval environment.
 * @param {Object} opts
 * @param {string} opts.projectDir - Path to the Orion project root
 * @param {string} opts.sidecarDir - Path to src-tauri/sidecar/
 * @param {string} [opts.baseDir] - Base temp dir (default: os.tmpdir())
 * @returns {{ envVars: Record<string, string>, vaultRoot: string, dbPath: string, tmpDir: string }}
 */
export function createEvalEnvironment(opts) {
  const { projectDir, sidecarDir, baseDir } = opts;
  const tmpDir = mkdtempSync(join(baseDir || tmpdir(), 'orion-eval-'));

  const vaultRoot = join(tmpDir, 'vault');
  const dbPath = join(tmpDir, 'eval.db');
  const appDataDir = join(tmpDir, 'app-data');

  // 1. Scaffold vault directories
  scaffoldVault(vaultRoot);

  // 2. Seed test data
  seedProjects(vaultRoot);
  seedAreas(vaultRoot);
  seedVaultClaudeMd(vaultRoot);

  // 3. Create SQLite DB with PARA schema + seed tasks
  createAndSeedDatabase(dbPath, vaultRoot);

  // 4. Create app-data subdirs (a subset of those populate_sidecar_env_candidate in src-tauri/src/sidecar/config.rs creates)
  for (const sub of ['bin', 'uv-cache', 'python', 'fastembed', 'sdk-sessions']) {
    mkdirSync(join(appDataDir, sub), { recursive: true });
  }

  // 4. Build env vars (mirrors configure_sidecar_env in config.rs)
  const envVars = {
    // Identity
    FIREBASE_UID: EVAL_UID,
    DEVICE_ID: EVAL_DEVICE_ID,
    FIREBASE_EMAIL: 'eval@orion.test',
    COMPOSIO_ENTITY_ID: EVAL_UID,

    // Vault & DB
    ORION_VAULT_ROOT: vaultRoot,
    ORION_DB_PATH: dbPath,

    // App data
    ORION_APP_DATA_DIR: appDataDir,

    // Directories
    ORION_SIDECAR_DIR: sidecarDir,
    CLAUDE_PROJECT_DIR: projectDir,

    // Python / uv isolation (keep eval from polluting user env)
    UV_CACHE_DIR: join(appDataDir, 'uv-cache'),
    UV_PYTHON_INSTALL_DIR: join(appDataDir, 'python'),
    UV_PYTHON_PREFERENCE: 'managed',
    UV_PYTHON_DOWNLOADS: 'automatic',
    UV_NO_CONFIG: '1',
    UV_LINK_MODE: 'copy',
    FASTEMBED_CACHE_DIR: join(appDataDir, 'fastembed'),

    // Langfuse (set separately by spawner — included here for completeness)
    LANGFUSE_MASK_LEVEL: 'none',
    LANGFUSE_SAMPLE_RATE: '1.0',

    // Optional self-hosted proxy URL (leave unset in standalone local-first mode)
    ...(process.env.ORION_PROXY_URL ? { ORION_PROXY_URL: process.env.ORION_PROXY_URL } : {}),

    // Prevent leaking into child processes
    CLAUDECODE: undefined,
    CLAUDE_CODE_ENTRYPOINT: undefined,
    CLAUDE_CODE_SSE_PORT: undefined,
  };

  return { envVars, vaultRoot, dbPath, tmpDir, appDataDir };
}

/**
 * Create PARA vault directory structure.
 */
function scaffoldVault(vaultRoot) {
  // Main PARA categories
  for (const dir of PARA_DIRS) {
    mkdirSync(join(vaultRoot, dir), { recursive: true });
  }

  // Resources subdirectories
  for (const sub of RESOURCE_SUBDIRS) {
    mkdirSync(join(vaultRoot, 'Resources', sub), { recursive: true });
  }

  // SDK isolation boundary (.git with minimal structure)
  const gitDir = join(vaultRoot, '.git');
  mkdirSync(join(gitDir, 'refs', 'heads'), { recursive: true });
  mkdirSync(join(gitDir, 'refs', 'tags'), { recursive: true });
  mkdirSync(join(gitDir, 'objects', 'info'), { recursive: true });
  mkdirSync(join(gitDir, 'objects', 'pack'), { recursive: true });
  writeFileSync(join(gitDir, 'HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(join(gitDir, 'config'), '[core]\n\trepositoryformatversion = 0\n');

  // .gitignore to keep git status clean
  writeFileSync(join(vaultRoot, '.gitignore'), '*\n');

  // Seed fixture media files for media edit/animate eval scenarios.
  // These are tiny placeholder files — the eval only checks that the model
  // attempts the right CLI command, not that the media actually renders.
  const mediaImages = join(vaultRoot, 'Resources', 'media', 'images');
  writeFileSync(join(mediaImages, 'sunset-landscape.png'), 'PLACEHOLDER_PNG');
  writeFileSync(join(mediaImages, 'mountain-landscape.png'), 'PLACEHOLDER_PNG');
  writeFileSync(join(mediaImages, 'product-candle-01.png'), 'PLACEHOLDER_PNG');
}

/**
 * Seed test projects with _meta.yaml files.
 */
function seedProjects(vaultRoot) {
  for (const proj of TEST_PROJECTS) {
    const projDir = join(vaultRoot, 'Projects', proj.slug);
    mkdirSync(projDir, { recursive: true });

    writeFileSync(join(projDir, '_meta.yaml'), [
      `id: ${proj.id}`,
      `name: ${proj.name}`,
      `status: ${proj.status}`,
      `slug: ${proj.slug}`,
      `heartbeat_cadence: daily`,
      `review_cadence: weekly`,
    ].join('\n') + '\n');

    // Add a CLAUDE.md for project context
    if (proj.description) {
      writeFileSync(join(projDir, 'CLAUDE.md'), `# ${proj.name}\n\n${proj.description}\n`);
    }
  }
}

/**
 * Seed default areas with _meta.yaml files.
 */
function seedAreas(vaultRoot) {
  for (const area of DEFAULT_AREAS) {
    const areaDir = join(vaultRoot, 'Areas', area.slug);
    mkdirSync(areaDir, { recursive: true });

    writeFileSync(join(areaDir, '_meta.yaml'), [
      `id: ${area.id}`,
      `name: ${area.name}`,
      `slug: ${area.slug}`,
    ].join('\n') + '\n');
  }
}

/**
 * Create a vault-level CLAUDE.md with eval context.
 */
function seedVaultClaudeMd(vaultRoot) {
  writeFileSync(join(vaultRoot, 'CLAUDE.md'), `# Orion Vault (Eval Environment)

This is a test vault for eval scenarios. It contains:
- 3 projects: Mom's Crochet Business, Orion Launch, Apartment Hunt
- 8 default areas: Health & Fitness, Finances, Relationships, Career, Business, Learning, Home, Personal Development
- Standard PARA directory structure

You can create, modify, and delete entities freely — this vault is disposable.
`);
}

/**
 * Create SQLite database with PARA schema and seed data.
 * Matches the Drizzle schema in src/db/schema/paraTasks.ts.
 */
function createAndSeedDatabase(dbPath, vaultRoot) {
  const { DatabaseSync } = _require('node:sqlite');
  const db = new DatabaseSync(dbPath);

  db.exec('PRAGMA journal_mode = WAL');

  // Create para_tasks table (matches Drizzle schema exactly)
  db.exec(`
    CREATE TABLE IF NOT EXISTS para_tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      status TEXT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 3,
      due_date TEXT,
      do_date TEXT,
      assignee TEXT,
      blocked_by TEXT,
      project_id TEXT,
      area_id TEXT,
      parent_id TEXT,
      url TEXT,
      notes TEXT,
      tags TEXT,
      is_archived INTEGER NOT NULL DEFAULT 0,
      source_path TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT,
      seq INTEGER,
      created_by TEXT,
      completed_by TEXT,
      estimate_minutes INTEGER,
      recurrence TEXT,
      sort_order INTEGER,
      activity TEXT,
      session_id TEXT,
      bound_solution_id TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_para_tasks_status ON para_tasks(status);
    CREATE INDEX IF NOT EXISTS idx_para_tasks_project ON para_tasks(project_id);
    CREATE INDEX IF NOT EXISTS idx_para_tasks_source ON para_tasks(source_path);
    CREATE INDEX IF NOT EXISTS idx_para_tasks_archived ON para_tasks(is_archived);
  `);

  // Create para_contacts table (used by capture-contact)
  db.exec(`
    CREATE TABLE IF NOT EXISTS para_contacts (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT,
      phone TEXT,
      company TEXT,
      role TEXT,
      details TEXT,
      source_path TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  // Seed realistic tasks across projects
  const now = new Date().toISOString();
  const yesterday = new Date(Date.now() - 86400000).toISOString();
  const lastWeek = new Date(Date.now() - 7 * 86400000).toISOString();
  const nextWeek = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);

  const tasks = [
    // Mom's Crochet Business — active tasks
    { id: 'task_crochet_01', title: 'Source wool suppliers for winter collection', status: 'queued', priority: 2, project_id: 'proj_moms_crochet', source_path: join(vaultRoot, 'Projects', 'moms-crochet-business'), due_date: nextWeek, assignee: 'user', notes: 'Need organic wool in pastel colors', seq: 1 },
    { id: 'task_crochet_02', title: 'Photograph sample items for Etsy', status: 'queued', priority: 1, project_id: 'proj_moms_crochet', source_path: join(vaultRoot, 'Projects', 'moms-crochet-business'), due_date: tomorrow, assignee: 'user', notes: 'Need natural lighting setup', seq: 2 },
    { id: 'task_crochet_03', title: 'Write product descriptions for 5 items', status: 'registered', priority: 3, project_id: 'proj_moms_crochet', source_path: join(vaultRoot, 'Projects', 'moms-crochet-business'), assignee: 'orion', notes: 'Beanie, scarf, baby booties, tote bag, blanket', seq: 3 },
    { id: 'task_crochet_04', title: 'Research Etsy SEO best practices', status: 'completed', priority: 3, project_id: 'proj_moms_crochet', source_path: join(vaultRoot, 'Projects', 'moms-crochet-business'), completed_at: yesterday, assignee: 'orion', seq: 4 },
    { id: 'task_crochet_05', title: 'Set up Etsy shop page', status: 'queued', priority: 2, project_id: 'proj_moms_crochet', source_path: join(vaultRoot, 'Projects', 'moms-crochet-business'), blocked_by: 'task_crochet_02', assignee: 'user', seq: 5 },

    // Orion Launch — active tasks
    { id: 'task_orion_01', title: 'Finalize pricing page copy', status: 'queued', priority: 1, project_id: 'proj_orion_launch', source_path: join(vaultRoot, 'Projects', 'orion-launch'), due_date: tomorrow, assignee: 'orion', notes: '$29/month starter tier confirmed with Sarah', seq: 1 },
    { id: 'task_orion_02', title: 'Design landing page mockup', status: 'registered', priority: 2, project_id: 'proj_orion_launch', source_path: join(vaultRoot, 'Projects', 'orion-launch'), blocked_by: 'task_orion_01', assignee: 'orion', seq: 2 },
    { id: 'task_orion_03', title: 'Set up analytics tracking', status: 'registered', priority: 3, project_id: 'proj_orion_launch', source_path: join(vaultRoot, 'Projects', 'orion-launch'), assignee: 'orion', seq: 3 },
    { id: 'task_orion_04', title: 'Prepare investor pitch deck', status: 'queued', priority: 1, project_id: 'proj_orion_launch', source_path: join(vaultRoot, 'Projects', 'orion-launch'), due_date: nextWeek, assignee: 'collaborative', notes: 'Meeting with potential investor next Tuesday', seq: 4 },
    { id: 'task_orion_05', title: 'Write beta user onboarding guide', status: 'completed', priority: 2, project_id: 'proj_orion_launch', source_path: join(vaultRoot, 'Projects', 'orion-launch'), completed_at: lastWeek, assignee: 'orion', seq: 5 },

    // Apartment Hunt — active tasks
    { id: 'task_apt_01', title: 'Schedule viewing at Mission St apartment', status: 'queued', priority: 1, project_id: 'proj_apartment_hunt', source_path: join(vaultRoot, 'Projects', 'apartment-hunt'), due_date: tomorrow, assignee: 'user', notes: '$3200/mo, 1BR, 600sqft', seq: 1 },
    { id: 'task_apt_02', title: 'Schedule viewing at Valencia St apartment', status: 'queued', priority: 1, project_id: 'proj_apartment_hunt', source_path: join(vaultRoot, 'Projects', 'apartment-hunt'), due_date: tomorrow, assignee: 'user', notes: '$2800/mo, studio, 450sqft', seq: 2 },
    { id: 'task_apt_03', title: 'Gather documents for rental application', status: 'queued', priority: 2, project_id: 'proj_apartment_hunt', source_path: join(vaultRoot, 'Projects', 'apartment-hunt'), assignee: 'user', notes: 'Pay stubs, ID, references, credit report', seq: 3 },
    { id: 'task_apt_04', title: 'Compare apartments on commute and cost', status: 'registered', priority: 2, project_id: 'proj_apartment_hunt', source_path: join(vaultRoot, 'Projects', 'apartment-hunt'), assignee: 'orion', notes: 'Mission St $3200, Valencia $2800, Dolores $3500 (has parking)', seq: 4 },
    { id: 'task_apt_05', title: 'Research neighborhood safety ratings', status: 'completed', priority: 3, project_id: 'proj_apartment_hunt', source_path: join(vaultRoot, 'Projects', 'apartment-hunt'), completed_at: yesterday, assignee: 'orion', seq: 5 },
  ];

  const insert = db.prepare(`
    INSERT INTO para_tasks (id, title, status, priority, project_id, source_path, due_date, assignee, blocked_by, notes, seq, created_at, updated_at, completed_at, is_archived, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'eval-seed')
  `);

  for (const t of tasks) {
    insert.run(t.id, t.title, t.status, t.priority, t.project_id, t.source_path, t.due_date || null, t.assignee || null, t.blocked_by || null, t.notes || null, t.seq || null, t.completed_at || now, now, t.completed_at || null);
  }

  // Seed a contact
  db.prepare(`
    INSERT INTO para_contacts (id, name, email, phone, role, details, source_path, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run('contact_maria', 'Maria Rodriguez', 'maria@bayrealty.com', '415-555-0199', 'Real Estate Agent', '{"company":"Bay Realty","relationship":"apartment search agent"}', join(vaultRoot, 'Resources', 'contacts'), now, now);

  db.close();
}

/**
 * Clean up the eval environment.
 * @param {string} tmpDir - The temp directory to remove
 */
export function cleanupEvalEnvironment(tmpDir) {
  try {
    rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // Best effort — temp dirs are cleaned by OS eventually
  }
}
