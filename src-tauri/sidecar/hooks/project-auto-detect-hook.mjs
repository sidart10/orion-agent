/**
 * UserPromptSubmit hook: Auto-detect project context from message content.
 *
 * Runs on the first user message in a conversation. Matches the user's
 * message against known PARA projects using keyword extraction and name
 * matching. On high-confidence match, emits projectContextChange to
 * auto-select the project in the UI.
 *
 * Uses the same keyword matching logic as para-context-hook.mjs but
 * runs in-process (SDK callback) so it can call emit() directly.
 */
import { readdirSync, readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { getOrionHome } from '../lib/paths.mjs';
import { readManifest } from '../para/manifest-frontmatter.mjs';

const PROJECTS_DIR = join(getOrionHome(), 'Projects');
const MIN_KEYWORD_LENGTH = 3;

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'this', 'that', 'are', 'was',
  'were', 'been', 'has', 'have', 'had', 'not', 'but', 'all', 'can',
  'her', 'his', 'its', 'our', 'they', 'you', 'your', 'will', 'would',
  'could', 'should', 'may', 'might', 'shall', 'into', 'about', 'over',
  'after', 'before', 'between', 'under', 'again', 'then', 'than',
  'also', 'just', 'more', 'some', 'other', 'what', 'which', 'when',
  'where', 'how', 'who', 'whom', 'why', 'each', 'every', 'both',
  'few', 'many', 'much', 'most', 'own', 'same', 'such', 'only',
  'please', 'help', 'want', 'need', 'make', 'know', 'think', 'look',
  'tell', 'give', 'find', 'show', 'work', 'working', 'start', 'let',
  'hey', 'like', 'going', 'gonna', 'gotta',
]);

// Cache for project data (30s TTL, matching para-context-hook)
let projectCache = null;
let projectCacheTime = 0;
const CACHE_TTL_MS = 30_000;

// Track conversations that already have a project assigned
const assignedConversations = new Set();
const MAX_TRACKED = 500;

/** @internal — reset module state between tests */
export function _resetAutoDetectState() {
  assignedConversations.clear();
  projectCache = null;
  projectCacheTime = 0;
}

/**
 * Resolve the manifest file inside a project directory, preferring the new
 * `index.md` over the legacy `_meta.yaml`. Returns the `index.md` path even
 * when neither exists so callers keep their existing catch/fallback behavior.
 */
function resolveManifestPath(entityDir) {
  const indexMd = join(entityDir, 'index.md');
  if (existsSync(indexMd)) return indexMd;
  const legacy = join(entityDir, '_meta.yaml');
  if (existsSync(legacy)) return legacy;
  return indexMd;
}

function parseMetaName(content) {
  const v = readManifest(content).data?.name;
  if (v === undefined || v === null) return null;
  return typeof v === 'string' ? v.trim() : String(v);
}

function parseMetaTags(content) {
  const v = readManifest(content).data?.tags;
  if (!Array.isArray(v)) return [];
  return v.map((item) => (typeof item === 'string' ? item.trim() : String(item)));
}

function parseMetaDescription(content) {
  const v = readManifest(content).data?.description;
  if (v === undefined || v === null) return null;
  return typeof v === 'string' ? v.trim() : String(v);
}

export function extractKeywords(name, slug, tags, description) {
  const words = new Set();
  const addWords = (text) => {
    if (!text) return;
    for (const w of text.toLowerCase().split(/[\s&,/\\-]+/)) {
      const clean = w.replace(/[^a-z0-9']/g, '');
      if (clean.length >= MIN_KEYWORD_LENGTH && !STOPWORDS.has(clean)) {
        words.add(clean);
      }
    }
  };
  addWords(name);
  if (slug) {
    for (const w of slug.toLowerCase().split('-')) {
      if (w.length >= MIN_KEYWORD_LENGTH && !STOPWORDS.has(w)) words.add(w);
    }
  }
  if (tags) tags.forEach(t => { if (t.length >= MIN_KEYWORD_LENGTH) words.add(t.toLowerCase()); });
  addWords(description);
  return [...words];
}

export function scanProjects() {
  const now = Date.now();
  if (projectCache && (now - projectCacheTime) < CACHE_TTL_MS) return projectCache;

  const projects = [];
  try {
    const dirs = readdirSync(PROJECTS_DIR, { withFileTypes: true })
      .filter(d => d.isDirectory() && !d.name.startsWith('.'));
    for (const d of dirs) {
      const metaPath = resolveManifestPath(join(PROJECTS_DIR, d.name));
      try {
        const content = readFileSync(metaPath, 'utf-8');
        const name = parseMetaName(content) || d.name;
        const tags = parseMetaTags(content);
        const description = parseMetaDescription(content);
        projects.push({
          name,
          slug: d.name,
          path: join(PROJECTS_DIR, d.name),
          keywords: extractKeywords(name, d.name, tags, description),
        });
      } catch {
        projects.push({
          name: d.name,
          slug: d.name,
          path: join(PROJECTS_DIR, d.name),
          keywords: extractKeywords(d.name, d.name, null, null),
        });
      }
    }
  } catch { /* projects dir missing */ }

  projectCache = projects;
  projectCacheTime = now;
  return projects;
}

export function matchProject(prompt, projects) {
  if (!prompt || projects.length === 0) return null;

  const promptLower = prompt.toLowerCase();
  const promptWords = new Set(
    promptLower
      .split(/[\s,.:;!?()\[\]{}"'`\-/\\]+/)
      .filter(w => w.length >= MIN_KEYWORD_LENGTH && !STOPWORDS.has(w))
  );

  if (promptWords.size === 0) return null;

  let bestMatch = null;
  let bestScore = 0;

  for (const project of projects) {
    let score = 0;

    // Exact name match in prompt (strongest signal, additive with keywords)
    if (project.name.length >= MIN_KEYWORD_LENGTH && promptLower.includes(project.name.toLowerCase())) {
      score += 5;
    }

    // Keyword overlap (additive)
    for (const keyword of project.keywords) {
      if (promptWords.has(keyword)) score++;
    }

    if (score > bestScore) {
      bestScore = score;
      bestMatch = project;
    }
  }

  // Only emit on high confidence (score >= 3 = exact name match OR 3+ keyword hits)
  if (bestScore >= 3 && bestMatch) {
    return bestMatch;
  }

  return null;
}

/**
 * Create the project auto-detect hook.
 *
 * @param {Function} emitFn - Protocol emit function
 * @param {Function} logFn - Logging function
 * @param {Function} getRequestId - Returns current request ID
 * @param {Function} getConversationId - Returns current conversation ID
 * @param {Function} getProjectPath - Returns current session's project path (null if ad-hoc)
 */
export function createProjectAutoDetectHook(emitFn, logFn, getRequestId, getConversationId, getProjectPath) {
  const orionHome = getOrionHome();

  return {
    matcher: '*',
    hooks: [async (input) => {
      try {
        const conversationId = getConversationId?.() || '';

        // Can't deduplicate without a conversation ID — skip detection
        if (!conversationId) return {};

        // Skip if conversation already has a project assigned via this hook
        if (assignedConversations.has(conversationId)) return {};

        // Skip if session is already in project mode
        const currentProjectPath = getProjectPath?.();
        if (currentProjectPath && currentProjectPath !== orionHome) {
          assignedConversations.add(conversationId);
          return {};
        }

        const prompt = input?.prompt || '';
        if (!prompt || prompt.length < 10) return {};

        const projects = scanProjects();
        if (projects.length === 0) return {};

        const match = matchProject(prompt, projects);
        if (!match) return {};

        // Mark as assigned to prevent re-triggering on subsequent messages
        assignedConversations.add(conversationId);

        // Evict oldest entries to prevent unbounded growth
        if (assignedConversations.size > MAX_TRACKED) {
          const iter = assignedConversations.values();
          for (let i = 0; i < 100; i++) {
            const entry = iter.next();
            if (entry.done) break;
            assignedConversations.delete(entry.value);
          }
        }

        logFn(`[PROJECT-AUTO-DETECT] Matched project "${match.name}" (${match.slug}) from message`);

        emitFn({
          type: 'projectContextChange',
          id: getRequestId?.() || '',
          conversationId,
          projectPath: match.path,
          projectSlug: match.slug,
          action: 'detected',
        });
      } catch (err) {
        // Never block on detection errors
        logFn?.(`[PROJECT-AUTO-DETECT] Error: ${err?.message}`);
      }

      return {};
    }],
  };
}
