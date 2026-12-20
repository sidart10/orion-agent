import { mkdtemp, mkdir, rm, writeFile } from 'fs/promises';
import { join } from 'path';
import { tmpdir } from 'os';

const APP_DATA_DIRS = ['bin', 'uv-cache', 'python', 'fastembed', 'sdk-sessions'];
const VAULT_DIRS = ['Projects', 'Areas', 'Resources', 'Archive', 'Inbox'];

function safeId(value) {
  return String(value || 'run').replace(/[^a-zA-Z0-9_-]/g, '-');
}

export async function buildFixtureEnvironment(options = {}) {
  const {
    baseDir = tmpdir(),
    runId = `fixture-${Date.now()}`,
    packId = 'unknown-pack',
    _deps = {},
  } = options;

  const deps = {
    mkdtemp: _deps.mkdtemp || mkdtemp,
    mkdir: _deps.mkdir || mkdir,
    writeFile: _deps.writeFile || writeFile,
    rm: _deps.rm || rm,
  };

  const tmpDir = await deps.mkdtemp(join(baseDir, `orion-release-gates-${safeId(runId)}-`));
  const appDataDir = join(tmpDir, 'app-data');
  const vaultRoot = join(tmpDir, 'vault');
  const dbDir = join(tmpDir, 'profile-db');
  const dbPath = join(dbDir, 'orion-eval.sqlite');

  await deps.mkdir(appDataDir, { recursive: true });
  await deps.mkdir(dbDir, { recursive: true });
  for (const dirName of APP_DATA_DIRS) {
    await deps.mkdir(join(appDataDir, dirName), { recursive: true });
  }
  for (const dirName of VAULT_DIRS) {
    await deps.mkdir(join(vaultRoot, dirName), { recursive: true });
  }

  await deps.writeFile(dbPath, '', 'utf-8');

  const fixtureIdentity = {
    runId,
    packId,
    appDataDir,
    vaultRoot,
    dbPath,
  };

  await deps.writeFile(
    join(tmpDir, 'fixture-identity.json'),
    `${JSON.stringify(fixtureIdentity, null, 2)}\n`,
    'utf-8',
  );

  const env = {
    ORION_EVAL_RUN_ID: runId,
    ORION_EVAL_PACK_ID: packId,
    ORION_APP_DATA_DIR: appDataDir,
    ORION_VAULT_ROOT: vaultRoot,
    ORION_DB_PATH: dbPath,
    FIREBASE_UID: 'eval-release-gates-user',
    FIREBASE_EMAIL: 'eval-release-gates@orion.test',
  };

  return {
    runId,
    packId,
    tmpDir,
    appDataDir,
    vaultRoot,
    dbPath,
    fixtureIdentity,
    env,
    cleanup: () => deps.rm(tmpDir, { recursive: true, force: true }),
  };
}

export function assertFixtureEnvMatches(fixtureEnvironment, env = fixtureEnvironment?.env || {}) {
  const problems = [];

  if (!fixtureEnvironment || typeof fixtureEnvironment !== 'object') {
    throw new Error('fixtureEnvironment is required');
  }

  if (env.ORION_DB_PATH !== fixtureEnvironment.dbPath) {
    problems.push(`ORION_DB_PATH must point at fixture DB: expected ${fixtureEnvironment.dbPath}, got ${env.ORION_DB_PATH || '<unset>'}`);
  }
  if (env.ORION_VAULT_ROOT !== fixtureEnvironment.vaultRoot) {
    problems.push(`ORION_VAULT_ROOT must point at fixture vault: expected ${fixtureEnvironment.vaultRoot}, got ${env.ORION_VAULT_ROOT || '<unset>'}`);
  }
  if (env.ORION_APP_DATA_DIR !== fixtureEnvironment.appDataDir) {
    problems.push(`ORION_APP_DATA_DIR must point at fixture app-data: expected ${fixtureEnvironment.appDataDir}, got ${env.ORION_APP_DATA_DIR || '<unset>'}`);
  }

  if (problems.length > 0) {
    throw new Error(problems.join('; '));
  }

  return true;
}
