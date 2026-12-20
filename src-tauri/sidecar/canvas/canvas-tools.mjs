/**
 * Canvas MCP Tools - AI agent control of canvas panel
 * Story 7.4: Canvas MCP Tools
 * Phase 2: Consolidated from 8 tools to 2 (canvas + sheet_operation)
 *
 * Provides a unified `canvas` tool for the AI agent to control the canvas panel,
 * plus a separate `sheet_operation` tool for spreadsheet-specific operations.
 *
 * NOTE: SDK functions (tool, createSdkMcpServer) are injected as dependencies
 * rather than imported directly, matching the injected-SDK pattern used by the
 * other sidecar-defined MCP servers.
 *
 * Architecture: These tools return results to the agent. The frontend streaming
 * machine intercepts tool completions with names matching mcp__canvas__* and
 * dispatches to the canvas Zustand store. No Rust SidecarEvent changes needed.
 *
 * @param {object} deps
 * @param {function} deps.log - Logging function
 * @param {function} deps.tool - SDK tool() factory
 * @param {function} deps.createSdkMcpServer - SDK createSdkMcpServer() factory
 * @returns {McpSdkServerConfigWithInstance}
 */

import { z } from 'zod';
import { join, basename, isAbsolute } from 'path';
import { homedir } from 'os';
import { createRequire } from 'module';
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { getOrionHome, isWithinOrion } from '../lib/paths.mjs';
import { listMedia } from './list-media.mjs';
import { handleCanvasScreenshot } from './canvas-screenshot.mjs';
import { handleCanvasSnapshot } from './canvas-snapshot.mjs';

const _require = createRequire(import.meta.url);

/**
 * Security (#626): SSRF protection for `social_preview`.
 * Rejects loopback, link-local (including cloud metadata 169.254.169.254),
 * RFC1918 private, CGNAT, multicast, unspecified, and IPv6 ULA/link-local
 * addresses, including IPv4-mapped IPv6 literals.
 */
function isPrivateOrReservedIpv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8 unspecified
  if (a === 10) return true; // 10.0.0.0/8 private
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 private
  if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24 IETF protocol
  if (a >= 224) return true; // multicast & reserved
  return false;
}

export function isPrivateOrReservedIp(rawIp) {
  const ip = String(rawIp || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  const version = isIP(ip);
  if (version === 4) return isPrivateOrReservedIpv4(ip);
  if (version === 6) {
    // Strip zone index if present
    const clean = ip.split('%')[0];
    if (clean === '::' || clean === '::1') return true;
    // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
    if (clean.startsWith('::ffff:')) {
      const tail = clean.slice(7);
      if (isIP(tail) === 4) return isPrivateOrReservedIpv4(tail);
      const hexParts = tail.split(':');
      if (hexParts.length === 2) {
        const hi = parseInt(hexParts[0], 16);
        const lo = parseInt(hexParts[1], 16);
        if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
          const v4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
          return isPrivateOrReservedIpv4(v4);
        }
      }
      return true;
    }
    // Unique local (fc00::/7), link-local (fe80::/10), multicast (ff00::/8)
    const firstWord = parseInt(clean.split(':')[0] || '0', 16);
    if (Number.isNaN(firstWord)) return true;
    if ((firstWord & 0xfe00) === 0xfc00) return true; // fc00::/7
    if ((firstWord & 0xffc0) === 0xfe80) return true; // fe80::/10
    if ((firstWord & 0xff00) === 0xff00) return true; // ff00::/8
    return false;
  }
  return true;
}

export async function assertSafePublicUrl(rawUrl, lookupFn = dnsLookup) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid URL format');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Only http/https URLs are supported');
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new Error('Blocked request to local/internal hostname');
  }
  if (isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error('Blocked request to private or reserved IP address');
    }
    return parsed;
  }
  const records = await lookupFn(host, { all: true });
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error('Could not resolve hostname');
  }
  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error('Blocked request resolving to private or reserved IP address');
    }
  }
  return parsed;
}

async function fetchPublicUrlWithSafeRedirects(rawUrl, headers, maxRedirects = 3) {
  let currentUrl = rawUrl;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    await assertSafePublicUrl(currentUrl);
    const resp = await fetch(currentUrl, {
      headers,
      redirect: 'manual',
    });
    if (resp.status >= 300 && resp.status < 400) {
      const location = resp.headers.get('location');
      if (!location) return resp;
      if (hop === maxRedirects) {
        throw new Error('Too many redirects');
      }
      currentUrl = new URL(location, currentUrl).href;
      continue;
    }
    return resp;
  }
  throw new Error('Too many redirects');
}

/**
 * Open a read-only connection to the Orion SQLite DB.
 * Returns a DatabaseSync instance or null if unavailable.
 * Mirrors pattern from para-context-hook.mjs:690-699.
 */
function openDb() {
  const dbPath = process.env.ORION_DB_PATH;
  if (!dbPath) return null;
  try {
    const { DatabaseSync } = _require('node:sqlite');
    return new DatabaseSync(dbPath, { readOnly: true });
  } catch {
    return null;
  }
}

/**
 * Check if canvas_artifacts table exists.
 * Returns false on fresh installs where Drizzle migrations haven't run yet.
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {boolean}
 */
function hasArtifactsTable(db) {
  try {
    const row = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='canvas_artifacts'"
    ).get();
    return !!row;
  } catch {
    return false;
  }
}

/**
 * Wrap text as a proper MCP CallToolResult.
 * The MCP CallToolResult schema requires an object with a content array.
 */
function textResult(text, isError = false) {
  const result = { content: [{ type: 'text', text }] };
  if (isError) result.isError = true;
  return result;
}

/** Supported canvas file extensions and their modes.
 *  SYNC: Must match EXTENSION_MAP in src/lib/canvas/file-router.ts */
const CANVAS_EXTENSIONS = {
  // Document (Tiptap editor)
  md: 'document',

  // HTML preview (sandboxed iframe)
  html: 'htmlpreview',
  htm: 'htmlpreview',

  // Plain text
  txt: 'plaintext',
  log: 'plaintext',

  // Code files (Shiki syntax highlighting)
  js: 'code',
  jsx: 'code',
  ts: 'code',
  tsx: 'code',
  py: 'code',
  rs: 'code',
  go: 'code',
  json: 'code',
  toml: 'code',
  css: 'code',
  sh: 'code',
  bash: 'code',
  zsh: 'code',
  sql: 'code',
  c: 'code',
  cpp: 'code',
  h: 'code',
  java: 'code',
  rb: 'code',
  swift: 'code',
  xml: 'code',
  env: 'code',
  ini: 'code',
  cfg: 'code',
  dockerfile: 'code',
  yaml: 'code',
  yml: 'code',

  // PDF (read-only viewer)
  pdf: 'pdf',

  // Spreadsheets
  csv: 'spreadsheet',
  tsv: 'spreadsheet',
  xlsx: 'spreadsheet',

  // Presentations
  pptx: 'presentation',

  // Media files render as file-backed artifact tabs in the canvas shell.
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  bmp: 'image',
  ico: 'image',
  svg: 'image',
  mp4: 'video',
  mov: 'video',
  webm: 'video',
  avi: 'video',
  mkv: 'video',
  mp3: 'audio',
  wav: 'audio',
  aac: 'audio',
  flac: 'audio',
  ogg: 'audio',
  m4a: 'audio',
};

/** Get canvas mode from file path */
function getCanvasMode(filePath) {
  const fileName = basename(filePath) || '';
  const parts = fileName.split('.');
  const ext = parts.length > 1 ? parts[parts.length - 1].toLowerCase() : '';
  return CANVAS_EXTENSIONS[ext] || null;
}

/** Resolve file path for open_file action (handles ~ expansion, validates absolute) */
function resolveAndValidateFilePath(inputPath, log) {
  const filePath = inputPath.startsWith('~/')
    ? join(homedir(), inputPath.slice(2))
    : inputPath;

  if (!isAbsolute(filePath)) {
    return {
      error: `File path must be absolute. Got: ${inputPath}. Use the full path starting with / or ~/.`,
      filePath: null,
    };
  }

  const orionHome = getOrionHome();
  const withinOrion = isWithinOrion(filePath) || filePath === orionHome;
  if (!withinOrion) {
    log(`Canvas: warning — file outside ~/Orion/: ${filePath}`);
  }

  return { error: null, filePath };
}

/** Resolve open_file action result based on extension */
function resolveOpenFileResult(filePath, log) {
  const fileName = basename(filePath);
  const parts = fileName.split('.');
  const ext = parts.length > 1 ? parts[parts.length - 1].toLowerCase() : '';

  const mode = getCanvasMode(filePath);
  if (!mode) {
    return {
      success: false,
      error: `Unsupported file type: .${ext || 'unknown'}. Supported types include code files (.ts, .py, .rs, .json, etc.), documents (.md, .html, .txt, .pdf), spreadsheets (.csv, .xlsx), presentations (.pptx), images (.png, .jpg, .svg), videos (.mp4, .mov), and audio (.mp3, .wav, .flac). For binary office formats, suggest the user open them with the system default app.`,
      action: 'open_file',
    };
  }
  log(`Canvas: opening ${filePath} in ${mode} mode`);
  return { success: true, filePath, mode, action: 'open_file' };
}

/** Handle artifact list action (DB query) */
function handleArtifactList(input, log) {
  log(`Canvas: listing artifacts (search=${input.search || 'none'}, project=${input.projectId || 'all'})`);
  const db = openDb();
  if (!db) {
    return textResult('Canvas artifacts require database access. ORION_DB_PATH is not set or node:sqlite is unavailable.', true);
  }
  if (!hasArtifactsTable(db)) {
    db.close();
    return textResult('No canvas artifacts saved yet. Use canvas with action "save_artifact" to save one.');
  }
  try {
    let rows;
    if (input.search) {
      const pattern = `%${input.search}%`;
      rows = db.prepare(
        `SELECT id, name, description, tags, project_id, created_at, updated_at
         FROM canvas_artifacts
         WHERE is_archived = 0 AND (name LIKE ? OR tags LIKE ? OR description LIKE ?)
         ORDER BY updated_at DESC LIMIT 20`
      ).all(pattern, pattern, pattern);
    } else if (input.projectId) {
      rows = db.prepare(
        `SELECT id, name, description, tags, project_id, created_at, updated_at
         FROM canvas_artifacts
         WHERE is_archived = 0 AND project_id = ?
         ORDER BY updated_at DESC LIMIT 20`
      ).all(input.projectId);
    } else {
      rows = db.prepare(
        `SELECT id, name, description, tags, project_id, created_at, updated_at
         FROM canvas_artifacts
         WHERE is_archived = 0
         ORDER BY updated_at DESC LIMIT 20`
      ).all();
    }
    db.close();

    if (!rows || rows.length === 0) {
      return textResult('No canvas artifacts found.');
    }

    const lines = rows.map((r, i) => {
      const desc = r.description ? ` — ${r.description}` : '';
      const tags = r.tags ? ` [${r.tags}]` : '';
      const proj = r.project_id ? ` (project: ${r.project_id})` : '';
      return `${i + 1}. "${r.name}" (${r.id})${desc}${tags}${proj}\n   Updated: ${r.updated_at}`;
    });
    return textResult(`Found ${rows.length} artifact(s):\n\n${lines.join('\n\n')}`);
  } catch (err) {
    db.close();
    return textResult(`Error listing artifacts: ${err.message}`, true);
  }
}

/** Handle artifact load action (DB query) */
function handleArtifactLoad(input, log) {
  log(`Canvas: loading artifact "${input.nameOrId}"`);
  const db = openDb();
  if (!db) {
    return textResult('Canvas artifacts require database access. ORION_DB_PATH is not set or node:sqlite is unavailable.', true);
  }
  if (!hasArtifactsTable(db)) {
    db.close();
    return textResult('No canvas artifacts saved yet. Use canvas with action "save_artifact" to save one first.', true);
  }
  try {
    let artifact = null;
    if (input.nameOrId && input.nameOrId.startsWith('art_')) {
      const rows = db.prepare(
        'SELECT id, name, description, tags, project_id, created_at, updated_at FROM canvas_artifacts WHERE id = ?'
      ).all(input.nameOrId);
      if (rows.length > 0) artifact = rows[0];
    }
    if (!artifact && input.nameOrId) {
      const pattern = `%${input.nameOrId}%`;
      const rows = db.prepare(
        `SELECT id, name, description, tags, project_id, created_at, updated_at
         FROM canvas_artifacts
         WHERE is_archived = 0 AND (name LIKE ? OR tags LIKE ?)
         ORDER BY updated_at DESC LIMIT 1`
      ).all(pattern, pattern);
      if (rows.length > 0) artifact = rows[0];
    }
    db.close();

    if (!artifact) {
      return textResult(`Artifact not found: "${input.nameOrId}". Use canvas with action "list_artifacts" to see available artifacts.`, true);
    }

    const desc = artifact.description ? `\nDescription: ${artifact.description}` : '';
    const tags = artifact.tags ? `\nTags: ${artifact.tags}` : '';
    const proj = artifact.project_id ? `\nProject: ${artifact.project_id}` : '';

    return textResult(
      `Loaded artifact "${artifact.name}" (${artifact.id})${desc}${tags}${proj}\n` +
      `Created: ${artifact.created_at} | Updated: ${artifact.updated_at}\n` +
      `The artifact is now displayed in the canvas panel.`
    );
  } catch (err) {
    db.close();
    return textResult(`Error loading artifact: ${err.message}`, true);
  }
}

export function createCanvasMcpServer({ log, tool, createSdkMcpServer }) {

  // ── Unified canvas tool (Phase 2 consolidation) ─────────────────────────────────
  const canvasTool = tool(
    'canvas',
    `Unified canvas panel control. Use the "action" field to specify what to do.

Canvas renders generated visual artifacts as sandboxed HTML/CSS/JS. Use semantic
HTML, responsive CSS, accessible controls, and the active design-template guidance
from your system context. Dashboards, reports, decks, timelines, forms, prototypes,
and interactive visualizations all belong in the HTML lane.

Actions:

1. html — Render HTML/CSS/JS in the canvas as a sandboxed artifact.
   Required: html (string). Optional: title.
   Return a complete, polished artifact. Inline CSS and JavaScript are supported,
   along with the libraries provided by the Canvas HTML runtime.

2. open_file — Open a file in Orion's canvas editor panel for visual display.
   Required: filePath (absolute path).
   Supported: .md, .html/.htm, .txt/.log, code files (.ts, .py, .rs, .json, etc.), .pdf, .csv/.tsv/.xlsx, .pptx, images (.png, .jpg, .svg), videos (.mp4, .mov), audio (.mp3, .wav, .flac).
   Call directly with the absolute path — do NOT search first. For binary office formats (.xls, .docx, .doc, .ppt), suggest the system default app.

3. close — Close the canvas editor panel. Unsaved changes are auto-saved.
   No additional params needed.

4. save_artifact — Save the current HTML artifact as a named gallery item.
   Required: name (string). Optional: html, description, tags, projectId.

5. list_artifacts — List saved canvas artifacts.
   Optional: search (filter string), projectId.

6. load_artifact — Load a saved HTML artifact by name or ID.
   Required: nameOrId (string).

To enumerate media files that already exist in the vault (so you can embed them in an "html" artifact with a ready-to-use asset URL), use the separate "list_media" tool — do NOT guess or fabricate media file paths.`,
    z.object({
      action: z.enum([
        'html', 'open_file', 'close',
        'save_artifact', 'list_artifacts', 'load_artifact',
      ]),
      title: z.string().optional().describe('Title for html or save_artifact'),
      // html params
      html: z.string().optional().describe('Raw HTML content for the html action'),
      // open_file params
      filePath: z.string().optional().describe('Absolute file path for open_file'),
      // artifact params
      name: z.string().optional().describe('Artifact name for save_artifact'),
      description: z.string().optional().describe('Artifact description for save_artifact'),
      tags: z.string().optional().describe('Comma-separated tags for save_artifact'),
      projectId: z.string().optional().describe('Project ID for save_artifact or list_artifacts'),
      search: z.string().optional().describe('Search filter for list_artifacts'),
      nameOrId: z.string().optional().describe('Artifact name or ID for load_artifact'),
    }),
    async (input) => {
      switch (input.action) {
        // ── html ──────────────────────────────────────────────────────────
        case 'html': {
          if (!input.html) {
            return textResult('html action requires "html" parameter with HTML content', true);
          }
          log(`Canvas: rendering HTML artifact "${input.title || 'untitled'}" (${input.html.length} chars)`);
          // WS-E: the HTML render happens client-side in the canvas interceptor.
          // render happens client-side in the canvas interceptor; the sidecar
          // cannot confirm it. Say "dispatched", not "rendered".
          return {
            success: true,
            action: 'html_artifact',
            title: input.title || 'HTML Artifact',
            contentLength: input.html.length,
            dispatched: true,
            message: `HTML artifact "${input.title || 'HTML Artifact'}" (${input.html.length} chars) dispatched to the canvas for client-side rendering. Do not claim it is rendered until the user confirms seeing it.`,
          };
        }

        // ── open_file ─────────────────────────────────────────────────────
        case 'open_file': {
          if (!input.filePath) {
            return textResult('open_file requires "filePath" parameter', true);
          }
          // Normalize ~ to $HOME
          const filePath = input.filePath.startsWith('~/')
            ? join(homedir(), input.filePath.slice(2))
            : input.filePath;

          // Reject relative paths
          if (!isAbsolute(filePath)) {
            return {
              success: false,
              error: `File path must be absolute. Got: ${input.filePath}. Use the full path starting with / or ~/.`,
              action: 'open_file',
            };
          }

          // Path validation: warn if outside ~/Orion/ but don't hard-reject.
          const orionHome = getOrionHome();
          const withinOrion = isWithinOrion(filePath) || filePath === orionHome;
          if (!withinOrion) {
            log(`Canvas: warning — file outside ~/Orion/: ${filePath}`);
          }

          // Check for image/video/audio files
          const fileName = basename(filePath);
          const parts = fileName.split('.');
          const ext = parts.length > 1 ? parts[parts.length - 1].toLowerCase() : '';

          const mode = getCanvasMode(filePath);
          if (!mode) {
            return {
              success: false,
              error: `Unsupported file type: .${ext || 'unknown'}. Supported types include code files (.ts, .py, .rs, .json, etc.), documents (.md, .html, .txt, .pdf), spreadsheets (.csv, .xlsx), presentations (.pptx), images (.png, .jpg, .svg), videos (.mp4, .mov), and audio (.mp3, .wav, .flac). For binary office formats, suggest the user open them with the system default app.`,
              action: 'open_file',
            };
          }
          log(`Canvas: opening ${filePath} in ${mode} mode`);
          return { success: true, filePath, mode, action: 'open_file' };
        }

        // ── close ─────────────────────────────────────────────────────────
        case 'close': {
          log('Canvas: closing');
          return { success: true, action: 'close_canvas' };
        }

        // ── save_artifact ─────────────────────────────────────────────────
        case 'save_artifact': {
          if (!input.name) {
            return textResult('save_artifact requires "name" parameter', true);
          }
          log(`Canvas: saving artifact "${input.name}"`);
          return textResult(
            `Saving artifact "${input.name}" to canvas gallery.${input.projectId ? ` Project: ${input.projectId}` : ' (global)'}`
          );
        }

        // ── list_artifacts ────────────────────────────────────────────────
        case 'list_artifacts': {
          log(`Canvas: listing artifacts (search=${input.search || 'none'}, project=${input.projectId || 'all'})`);
          const db = openDb();
          if (!db) {
            return textResult('Canvas artifacts require database access. ORION_DB_PATH is not set or node:sqlite is unavailable.', true);
          }
          if (!hasArtifactsTable(db)) {
            db.close();
            return textResult('No canvas artifacts saved yet. Use canvas with action "save_artifact" to save one.');
          }
          try {
            let rows;
            if (input.search) {
              const pattern = `%${input.search}%`;
              rows = db.prepare(
                `SELECT id, name, description, tags, project_id, created_at, updated_at
                 FROM canvas_artifacts
                 WHERE is_archived = 0 AND (name LIKE ? OR tags LIKE ? OR description LIKE ?)
                 ORDER BY updated_at DESC LIMIT 20`
              ).all(pattern, pattern, pattern);
            } else if (input.projectId) {
              rows = db.prepare(
                `SELECT id, name, description, tags, project_id, created_at, updated_at
                 FROM canvas_artifacts
                 WHERE is_archived = 0 AND project_id = ?
                 ORDER BY updated_at DESC LIMIT 20`
              ).all(input.projectId);
            } else {
              rows = db.prepare(
                `SELECT id, name, description, tags, project_id, created_at, updated_at
                 FROM canvas_artifacts
                 WHERE is_archived = 0
                 ORDER BY updated_at DESC LIMIT 20`
              ).all();
            }
            db.close();

            if (!rows || rows.length === 0) {
              return textResult('No canvas artifacts found.');
            }

            const lines = rows.map((r, i) => {
              const desc = r.description ? ` — ${r.description}` : '';
              const tags = r.tags ? ` [${r.tags}]` : '';
              const proj = r.project_id ? ` (project: ${r.project_id})` : '';
              return `${i + 1}. "${r.name}" (${r.id})${desc}${tags}${proj}\n   Updated: ${r.updated_at}`;
            });
            return textResult(`Found ${rows.length} artifact(s):\n\n${lines.join('\n\n')}`);
          } catch (err) {
            db.close();
            return textResult(`Error listing artifacts: ${err.message}`, true);
          }
        }

        // ── load_artifact ─────────────────────────────────────────────────
        case 'load_artifact': {
          if (!input.nameOrId) {
            return textResult('load_artifact requires "nameOrId" parameter', true);
          }
          log(`Canvas: loading artifact "${input.nameOrId}"`);
          const db = openDb();
          if (!db) {
            return textResult('Canvas artifacts require database access. ORION_DB_PATH is not set or node:sqlite is unavailable.', true);
          }
          if (!hasArtifactsTable(db)) {
            db.close();
            return textResult('No canvas artifacts saved yet. Use canvas with action "save_artifact" to save one first.', true);
          }
          try {
            let artifact = null;
            if (input.nameOrId && input.nameOrId.startsWith('art_')) {
              const rows = db.prepare(
                'SELECT id, name, description, tags, project_id, created_at, updated_at FROM canvas_artifacts WHERE id = ?'
              ).all(input.nameOrId);
              if (rows.length > 0) artifact = rows[0];
            }
            if (!artifact && input.nameOrId) {
              const pattern = `%${input.nameOrId}%`;
              const rows = db.prepare(
                `SELECT id, name, description, tags, project_id, created_at, updated_at
                 FROM canvas_artifacts
                 WHERE is_archived = 0 AND (name LIKE ? OR tags LIKE ?)
                 ORDER BY updated_at DESC LIMIT 1`
              ).all(pattern, pattern);
              if (rows.length > 0) artifact = rows[0];
            }
            db.close();

            if (!artifact) {
              return textResult(`Artifact not found: "${input.nameOrId}". Use canvas with action "list_artifacts" to see available artifacts.`, true);
            }

            const desc = artifact.description ? `\nDescription: ${artifact.description}` : '';
            const tags = artifact.tags ? `\nTags: ${artifact.tags}` : '';
            const proj = artifact.project_id ? `\nProject: ${artifact.project_id}` : '';

            return textResult(
              `Loaded artifact "${artifact.name}" (${artifact.id})${desc}${tags}${proj}\n` +
              `Created: ${artifact.created_at} | Updated: ${artifact.updated_at}\n` +
              `The artifact is now displayed in the canvas panel.`
            );
          } catch (err) {
            db.close();
            return textResult(`Error loading artifact: ${err.message}`, true);
          }
        }

        default:
          return textResult(`Unknown canvas action: ${input.action}`, true);
      }
    },
    { annotations: { readOnly: false, destructive: false, openWorld: false } },
  );

  // ── Tool 2: Spreadsheet operations (separate schema) ────────────────────────

  const sheetOperationTool = tool(
    'sheet_operation',
    `Perform an operation on the spreadsheet open in canvas.

Operations:
- get_data: Read rows. Params: range?, columns?, limit?, offset?, sheetName?
- set_cell: Set a cell value (A1 notation). Params: cell, value, sheetName?
- add_row: Append a row. Params: data (column→value map), sheetName?
- delete_rows: Delete rows by indices or filter. Params: indices?, filter?, confirm?, sheetName?
- query: Filter rows. Params: conditions[], columns?, sortBy?, sortOrder?, limit?, sheetName?

Operators for query: eq, ne, gt, lt, gte, lte, contains, startsWith, endsWith`,
    z.object({
      operation: z.enum(['get_data', 'set_cell', 'add_row', 'delete_rows', 'query']),
      sheetName: z.string().optional().describe('Sheet name (defaults to active sheet)'),
      range: z.string().optional().describe('Cell range for get_data, e.g. "A1:C10"'),
      columns: z.array(z.string()).optional().describe('Columns to include/return'),
      limit: z.number().optional().describe('Max rows to return'),
      offset: z.number().optional().describe('Row offset for pagination'),
      cell: z.string().optional().describe('Cell reference for set_cell, e.g. "B3"'),
      value: z.string().optional().describe('Value for set_cell (prefix "=" for formulas)'),
      data: z.record(z.string(), z.string()).optional().describe('Column→value map for add_row'),
      indices: z.array(z.number()).optional().describe('Row indices for delete_rows (0-based)'),
      filter: z.object({ column: z.string(), value: z.string() }).optional().describe('Filter for delete_rows'),
      confirm: z.boolean().optional().describe('Required when deleting >50% of rows'),
      conditions: z.array(z.object({
        column: z.string(),
        operator: z.enum(['eq', 'ne', 'gt', 'lt', 'gte', 'lte', 'contains', 'startsWith', 'endsWith']),
        value: z.string(),
      })).optional().describe('Filter conditions for query (ANDed)'),
      sortBy: z.string().optional().describe('Sort column for query'),
      sortOrder: z.enum(['asc', 'desc']).optional().describe('Sort direction for query'),
    }),
    async (input) => {
      const op = input.operation;
      switch (op) {
        case 'get_data':
          log(`Canvas: reading sheet data (range=${input.range || 'all'}, limit=${input.limit || 100})`);
          return {
            success: true,
            action: 'sheet_get_data',
            sheetName: input.sheetName || null,
            range: input.range || null,
            columns: input.columns || null,
            limit: input.limit || 100,
            offset: input.offset || 0,
          };
        case 'set_cell':
          log(`Canvas: setting cell ${input.cell} = ${input.value}`);
          return {
            success: true,
            action: 'sheet_set_cell',
            cell: input.cell,
            value: input.value,
            sheetName: input.sheetName || null,
          };
        case 'add_row': {
          const colCount = input.data ? Object.keys(input.data).length : 0;
          log(`Canvas: adding row with ${colCount} columns`);
          return {
            success: true,
            action: 'sheet_add_row',
            data: input.data,
            sheetName: input.sheetName || null,
          };
        }
        case 'delete_rows':
          log(`Canvas: deleting rows (indices=${JSON.stringify(input.indices)}, filter=${JSON.stringify(input.filter)}, confirm=${input.confirm})`);
          return {
            success: true,
            action: 'sheet_delete_rows',
            indices: input.indices || null,
            filter: input.filter || null,
            confirm: input.confirm || false,
            sheetName: input.sheetName || null,
          };
        case 'query':
          log(`Canvas: querying sheet with ${(input.conditions || []).length} conditions`);
          return {
            success: true,
            action: 'sheet_query',
            conditions: input.conditions,
            columns: input.columns || null,
            sortBy: input.sortBy || null,
            sortOrder: input.sortOrder || 'asc',
            limit: input.limit || 100,
            sheetName: input.sheetName || null,
          };
        default:
          return { success: false, error: `Unknown sheet operation: ${op}` };
      }
    },
    { annotations: { readOnly: false, destructive: false, openWorld: false } },
  );

  // ── Social preview data-fetching tool ──────────────────────────────────────
  const socialPreviewTool = tool(
    'social_preview',
    `Fetch metadata for a social media URL to use in an HTML Canvas artifact.

Supports:
- tweet: Fetch tweet data by ID (uses Twitter syndication API)
- youtube: Fetch video metadata by ID (uses YouTube oEmbed)
- opengraph: Fetch Open Graph metadata from any URL

Returns structured metadata that can be rendered as semantic HTML.`,
    z.object({
      type: z.enum(['tweet', 'youtube', 'opengraph']),
      id: z.string().optional().describe('Tweet ID or YouTube video ID'),
      url: z.string().optional().describe('Full URL for opengraph fetching'),
    }),
    async (input) => {
      const { type, id, url } = input;

      try {
        switch (type) {
          case 'tweet': {
            if (!id) return textResult('Error: tweet type requires "id" field', true);
            const encodedId = encodeURIComponent(id);
            const resp = await fetch(
              `https://cdn.syndication.twimg.com/tweet-result?id=${encodedId}&token=x`,
              { headers: { 'User-Agent': 'Orion/1.0' } },
            );
            if (!resp.ok) return textResult(`Twitter API error: ${resp.status}`, true);
            const data = await resp.json();
            const result = {
              tweetId: id,
              text: data.text || '',
              authorName: data.user?.name || '',
              authorHandle: data.user?.screen_name || '',
              avatarUrl: data.user?.profile_image_url_https || '',
              mediaUrls: (data.mediaDetails || []).map(m => m.media_url_https),
              likeCount: data.favorite_count || 0,
              retweetCount: data.retweet_count || 0,
              createdAt: data.created_at || '',
            };
            return textResult(JSON.stringify(result, null, 2));
          }

          case 'youtube': {
            if (!id) return textResult('Error: youtube type requires "id" field', true);
            const encodedId = encodeURIComponent(id);
            const resp = await fetch(
              `https://www.youtube.com/oembed?url=https://youtube.com/watch?v=${encodedId}&format=json`,
              { headers: { 'User-Agent': 'Orion/1.0' } },
            );
            if (!resp.ok) return textResult(`YouTube oEmbed error: ${resp.status}`, true);
            const data = await resp.json();
            const result = {
              videoId: id,
              title: data.title || '',
              channelName: data.author_name || '',
              thumbnailUrl: `https://img.youtube.com/vi/${encodedId}/maxresdefault.jpg`,
            };
            return textResult(JSON.stringify(result, null, 2));
          }

          case 'opengraph': {
            if (!url) return textResult('Error: opengraph type requires "url" field', true);
            const resp = await fetchPublicUrlWithSafeRedirects(url, {
              'User-Agent': 'Mozilla/5.0 (compatible; OrionBot/1.0)',
              'Accept': 'text/html',
            });
            if (!resp.ok) return textResult(`Fetch error: ${resp.status}`, true);
            const html = await resp.text();

            // Parse Open Graph meta tags
            const ogMatch = (prop) => {
              const re = new RegExp(`<meta[^>]+property=["']og:${prop}["'][^>]+content=["']([^"']*)["']`, 'i');
              const re2 = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+property=["']og:${prop}["']`, 'i');
              return (html.match(re) || html.match(re2) || [])[1] || '';
            };

            // Fallback to <title> and <meta name="description">
            const titleFallback = (html.match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1] || '';
            const descFallback = (html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i) || [])[1] || '';

            // Extract favicon
            const faviconMatch = html.match(/<link[^>]+rel=["'](?:shortcut )?icon["'][^>]+href=["']([^"']*)["']/i);
            let favicon = faviconMatch ? faviconMatch[1] : '';
            if (favicon && !favicon.startsWith('http')) {
              try {
                favicon = new URL(favicon, url).href;
              } catch { /* keep relative */ }
            }

            const result = {
              url,
              title: ogMatch('title') || titleFallback,
              description: ogMatch('description') || descFallback,
              imageUrl: ogMatch('image'),
              siteName: ogMatch('site_name'),
              favicon: favicon || '',
            };
            return textResult(JSON.stringify(result, null, 2));
          }

          default:
            return textResult(`Unknown social preview type: ${type}`, true);
        }
      } catch (err) {
        return textResult(`Social preview fetch failed: ${err.message}`, true);
      }
    },
    { annotations: { readOnly: true, destructive: false, openWorld: true } },
  );

  // ── Media enumeration tool (sibling, NOT a canvas action) ───────────────────
  // Lets the agent discover media that already exists in the vault instead of
  // fabricating plausible filenames. Each item carries a ready-to-use assetUrl
  // the model can drop straight into an <img src="..."> in an html artifact.
  const listMediaTool = tool(
    'list_media',
    `List media files that already exist in the active vault (Resources/media).

Use this BEFORE embedding any image/video/audio in an "html" canvas artifact —
never guess or fabricate a media path. Each returned item includes an "assetUrl"
you can drop directly into <img src="...">, <video src="...">, or <audio src="...">.

Params:
- category: 'images' | 'videos' | 'audio' | 'all' (required)
- query: optional case-insensitive filename substring filter (e.g. "logo")
- limit: optional max items, default 50, hard cap 200

Returns { items: [ { name, path, assetUrl, sizeBytes, mtime, mimeType } ] },
sorted most-recently-modified first.`,
    z.object({
      category: z.enum(['images', 'videos', 'audio', 'all']).describe(
        'Which media category to list. "all" walks images, videos, and audio.'
      ),
      query: z.string().optional().describe(
        'Optional case-insensitive substring to filter filenames by.'
      ),
      limit: z.number().int().min(1).max(200).default(50).describe(
        'Max items to return (default 50, hard cap 200).'
      ),
    }),
    async (input) => {
      try {
        const vaultRoot = getOrionHome();
        const { items } = await listMedia({
          category: input.category,
          query: input.query,
          limit: input.limit,
          vaultRoot,
        });
        log(`Canvas: list_media category=${input.category} query=${input.query || 'none'} → ${items.length} item(s)`);
        if (items.length === 0) {
          return textResult(
            `No ${input.category === 'all' ? '' : input.category + ' '}media found in the vault${input.query ? ` matching "${input.query}"` : ''}. Generate media first, or check the category.`
          );
        }
        return textResult(JSON.stringify({ items }, null, 2));
      } catch (err) {
        return textResult(`list_media failed: ${err.message}`, true);
      }
    },
    { annotations: { readOnly: true, destructive: false, openWorld: false } },
  );

  // ── Screenshot tool (sibling — agent PERCEPTION loop, IMPL-002b) ────────────
  // Captures the live canvas and returns { path, width, height, sizeBytes }
  // pointing at a real PNG in tmpdir. The agent reads that path to visually
  // verify and iterate on what it rendered. Returns the PATH ONLY — never the
  // raw PNG bytes (inlining bytes would blow up activity-stream token cost).
  // Like sheet_operation, this returns an action descriptor the frontend
  // interceptor acts on (capture DOM → invoke canvas_capture_screenshot Tauri
  // command → resolve { path, width, height, sizeBytes } back to the agent).
  const canvasScreenshotTool = tool(
    'canvas_screenshot',
    `Capture a screenshot of the live canvas and save it to a temp PNG file.

Use this AFTER you render to the canvas with the "html" action
to SEE what you produced so you can critique and iterate. Returns:
  { path, width, height, sizeBytes }
where "path" is an absolute path to a real PNG on disk — Read that path to
visually inspect the rendered output. It does NOT return the image bytes inline
(that would be expensive); always Read the returned path instead.

No parameters — it captures whatever is currently rendered in the canvas.`,
    z.object({}),
    async () => {
      try {
        const result = await handleCanvasScreenshot({}, { log });
        log('Canvas: canvas_screenshot → capture requested');
        return result;
      } catch (err) {
        return textResult(`canvas_screenshot failed: ${err.message}`, true);
      }
    },
    { annotations: { readOnly: true, destructive: false, openWorld: false } },
  );

  // ── Snapshot tool (sibling — agent PERCEPTION loop, IMPL-002c) ──────────────
  // Replaces the deleted state-stub action (IMPL-002 S2) with REAL, structured,
  // queryable canvas state. Returns { tabs:[{ id, mode, filePath, contentType,
  // htmlContentLength }], activeTabId, dimensions, scrollPosition }
  // describing every open tab, the active tab, canvas dimensions, and scroll
  // position — actual data the agent can reason about ("what is currently in the
  // canvas?"). This is the cheap structural half of the perception loop;
  // canvas_screenshot (IMPL-002b) is the expensive visual half ("how does it
  // look?"). Like sheet_operation and canvas_screenshot, this returns an action
  // descriptor the frontend interceptor acts on (read the live Zustand store via
  // the getCanvasSnapshot() selector → resolve the structured snapshot back to the
  // agent). NEVER returns the old "managed on the frontend" prose.
  const canvasSnapshotTool = tool(
    'canvas_snapshot',
    `Get a structured snapshot of the current canvas state (what is open right now).

Use this to inspect what is currently rendered in the canvas WITHOUT a visual
capture — it is the cheap, structural diagnostic counterpart to canvas_screenshot
(which is the expensive visual proof). Returns:
  {
    tabs: [{ id, mode, filePath, contentType, htmlContentLength }],
    activeTabId,
    dimensions,      // { width, height } of the canvas, or null
    scrollPosition   // { x, y } of the canvas scroll, or null
  }
where each tab describes an open canvas tab: its mode (htmlpreview, code,
document, …), backing file path, content type, and the length of its in-memory HTML
content (0 when none). Call this to answer
"what is currently in the canvas?" before deciding what to render or change.

No parameters — it reports whatever is currently open in the canvas.`,
    z.object({}),
    async () => {
      try {
        const result = await handleCanvasSnapshot({}, { log });
        log('Canvas: canvas_snapshot → state read requested');
        return result;
      } catch (err) {
        return textResult(`canvas_snapshot failed: ${err.message}`, true);
      }
    },
    { annotations: { readOnly: true, destructive: false, openWorld: false } },
  );

  return createSdkMcpServer({
    name: 'canvas',
    version: '2.0.0',
    tools: [
      canvasTool,
      sheetOperationTool,
      socialPreviewTool,
      listMediaTool,
      canvasScreenshotTool,
      canvasSnapshotTool,
    ],
  });
}

/**
 * buildCanvasToolDefs — engine-neutral RAW tool definitions for the `canvas`
 * MCP server (Spec 2 / mega-plan Task 5).
 *
 * Source of truth for both engines: the neutral catalog
 * (query/neutral-mcp-catalog.mjs) and the Pi bridge
 * (engine/mcp-bridge.mjs::extractMcpToolDefs) consume these raw defs;
 * the Pi bridge wraps them into runtime tool objects.
 *
 * RawToolDef shape: `{ name, description, schema (zod), handler,
 * annotations? }` — annotations preserved exactly as the factory's 5th
 * `tool()` arg. The heterogeneous handler returns (raw action-descriptor
 * objects for html/open_file/close/sheet_operation, verbatim pass-through
 * for screenshot/snapshot) are the factory's — untouched here.
 *
 * @param {object} deps
 * @param {Function} deps.log
 * @returns {Array<{name: string, description: string, schema: object, handler: Function, annotations?: object}>}
 */
export function buildCanvasToolDefs(deps = {}) {
  const captureRawToolDef = (name, description, schema, handler, options) => {
    const def = { name, description, schema, handler };
    if (options && options.annotations !== undefined) {
      def.annotations = options.annotations;
    }
    return def;
  };
  const server = createCanvasMcpServer({
    ...deps,
    tool: captureRawToolDef,
    createSdkMcpServer: (opts) => opts,
  });
  return server?.tools ?? [];
}
