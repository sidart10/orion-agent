/**
 * Shared PARA filesystem helpers (vault-aware).
 * All paths are absolute, resolved via path-service.
 * NO BaseDirectory.Home — all functions take absolute paths.
 */
import { mkdir, exists, writeTextFile, rename, copyFile, remove } from '@tauri-apps/plugin-fs';
import { logger } from '@/lib/logger';

/**
 * Create a directory if it doesn't exist.
 * @param absolutePath - Absolute filesystem path
 * @returns true if created, false if already existed
 */
export async function ensureDirectory(absolutePath: string): Promise<boolean> {
  const pathExists = await exists(absolutePath);
  if (pathExists) {
    logger.debug(`[PARA] Directory already exists: ${absolutePath}`);
    return false;
  }
  await mkdir(absolutePath, { recursive: true });
  logger.debug(`[PARA] Created directory: ${absolutePath}`);
  return true;
}

/**
 * Create a file if it doesn't exist.
 * @param absolutePath - Absolute filesystem path
 * @param content - File content
 * @returns true if created, false if already existed
 */
export async function ensureFile(absolutePath: string, content: string): Promise<boolean> {
  const pathExists = await exists(absolutePath);
  if (pathExists) {
    logger.debug(`[PARA] File already exists: ${absolutePath}`);
    return false;
  }
  await writeTextFile(absolutePath, content);
  logger.debug(`[PARA] Created file: ${absolutePath}`);
  return true;
}

/**
 * Atomic write: write to .tmp, then rename.
 * @param absolutePath - Absolute filesystem path
 * @param content - File content
 */
export async function atomicWriteFile(absolutePath: string, content: string): Promise<void> {
  const tmpPath = `${absolutePath}.tmp`;
  await writeTextFile(tmpPath, content);
  await rename(tmpPath, absolutePath);
}

/**
 * Create a backup (.bak) of an existing file.
 * @param absolutePath - Absolute filesystem path
 */
export async function safeBackup(absolutePath: string): Promise<void> {
  const bakPath = `${absolutePath}.bak`;
  await copyFile(absolutePath, bakPath);
}

/**
 * Remove a file.
 * @param absolutePath - Absolute filesystem path
 */
export async function safeRemove(absolutePath: string): Promise<void> {
  await remove(absolutePath);
}
