/**
 * Core AST outline parsing engine using web-tree-sitter.
 *
 * Ported from CCW utils/outline-parser.ts -> ESM JavaScript.
 * Parses source files into structured symbol outlines (functions, classes, methods, etc.)
 * with 0-based line offsets compatible with read_file(offset, limit).
 *
 * WASM resolution strategy:
 *   1. Production (Tauri bundle): sidecar/wasm/ directory (selective grammars)
 *   2. Development: node_modules/tree-sitter-wasms/out/ (full package)
 *
 * Singleton init guard — Parser.init() called once. Language grammars cached per name.
 */

import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Singleton init guard (promise-based to prevent double-init on concurrent calls)
let _initPromise = null;

// Language WASM cache (loading is heavy IO, cache aggressively)
const languageCache = new Map();

// Lazily loaded Parser constructor
let Parser = null;

/**
 * Resolve the path to tree-sitter.wasm (the core runtime WASM).
 *
 * web-tree-sitter@0.24.x ships tree-sitter.wasm alongside its main JS entry.
 * We resolve the package's main module path, then find tree-sitter.wasm in the
 * same directory. This works in both dev and prod (Tauri bundle force-includes
 * node_modules under sidecar/node_modules/).
 */
function getTreeSitterWasmPath() {
  const _require = createRequire(import.meta.url);
  const mainModule = _require.resolve('web-tree-sitter');
  return join(dirname(mainModule), 'tree-sitter.wasm');
}

/**
 * Resolve directory containing language grammar .wasm files.
 *
 * Strategy:
 *   1. sidecar/wasm/ — production bundle (selective, ~5 MB vs 49 MB)
 *   2. node_modules/tree-sitter-wasms/out/ — development fallback
 */
function getGrammarWasmDir() {
  // 1. Production: sidecar/wasm/ (relative to sidecar root)
  //    __dirname is sidecar/ccw/tools/ → go up 2 levels to sidecar/
  const productionDir = join(__dirname, '..', '..', 'wasm');
  if (existsSync(productionDir)) {
    return productionDir;
  }

  // 2. Development: resolve from node_modules
  const _require = createRequire(import.meta.url);
  try {
    const pkgJson = _require.resolve('tree-sitter-wasms/package.json');
    return join(dirname(pkgJson), 'out');
  } catch {
    // Package not installed — return production path as best guess
    return productionDir;
  }
}

async function ensureInit() {
  if (!_initPromise) {
    _initPromise = (async () => {
      // Dynamic import — web-tree-sitter is a default export
      const mod = await import('web-tree-sitter');
      Parser = mod.default;

      // Init with explicit path to tree-sitter.wasm
      const wasmPath = getTreeSitterWasmPath();
      await Parser.init({
        locateFile: () => wasmPath,
      });
    })();
  }
  return _initPromise;
}

async function loadLanguage(grammarName) {
  const cached = languageCache.get(grammarName);
  if (cached) return cached;

  const wasmDir = getGrammarWasmDir();
  const wasmPath = join(wasmDir, `tree-sitter-${grammarName}.wasm`);

  if (!existsSync(wasmPath)) {
    throw new Error(
      `Grammar WASM not found: ${wasmPath}. ` +
      `Ensure tree-sitter-${grammarName}.wasm is in sidecar/wasm/ (production) ` +
      `or tree-sitter-wasms is installed (development).`
    );
  }

  const lang = await Parser.Language.load(wasmPath);
  languageCache.set(grammarName, lang);
  return lang;
}

/**
 * Parse a source file into an outline of symbols.
 *
 * @param {string} filePath - File path (used in output, not read here)
 * @param {string} content - File content to parse
 * @param {object} config - Language config from outline-queries.mjs
 * @returns {Promise<{file: string, language: string, symbols: Array, totalSymbols: number}>}
 */
export async function parseOutline(filePath, content, config) {
  await ensureInit();

  const language = await loadLanguage(config.grammarName);
  const parser = new Parser();
  parser.setLanguage(language);

  const tree = parser.parse(content);
  if (!tree) {
    parser.delete();
    return { file: filePath, language: config.grammarName, symbols: [], totalSymbols: 0 };
  }

  let query;
  try {
    query = language.query(config.symbolQuery);
  } catch (err) {
    tree.delete();
    parser.delete();
    throw new Error(`Query compilation failed for ${config.grammarName}: ${err.message}`);
  }

  let symbols;
  try {
    const matches = query.matches(tree.rootNode);
    const contentLines = content.split('\n');
    symbols = [];

    for (const match of matches) {
      const symbol = processMatch(match, contentLines, config.grammarName);
      if (symbol) symbols.push(symbol);
    }

    // Sort by line position
    symbols.sort((a, b) => a.line - b.line);
  } finally {
    query.delete();
    tree.delete();
    parser.delete();
  }

  return {
    file: filePath,
    language: config.grammarName,
    symbols,
    totalSymbols: symbols.length,
  };
}

/**
 * Process a single query match into a symbol object.
 */
function processMatch(match, contentLines, language) {
  let nameNode = null;
  let defNode = null;
  let kind = 'function';

  for (const capture of match.captures) {
    if (capture.name === 'name') {
      nameNode = capture.node;
    } else if (capture.name.startsWith('definition.')) {
      defNode = capture.node;
      kind = capture.name.slice('definition.'.length);
    }
  }

  if (!defNode || !nameNode) return null;

  const name = nameNode.text;
  const line = defNode.startPosition.row;
  const endLine = defNode.endPosition.row;
  const signature = extractSignature(defNode.text, language);
  const doc = extractDoc(defNode, contentLines, language);
  const parent = findParent(defNode);
  const children = countChildren(defNode, kind);

  return {
    kind,
    name,
    line,
    endLine,
    doc,
    signature,
    parent,
    children,
  };
}

/**
 * Extract a concise signature from the node text.
 * Takes the first line, removes the body start, truncates to 200 chars.
 */
function extractSignature(nodeText, language) {
  const firstLine = nodeText.split('\n')[0].trimEnd();
  let sig = firstLine;

  if (language === 'python') {
    // Remove trailing colon (body start)
    if (sig.endsWith(':')) {
      sig = sig.slice(0, -1).trimEnd();
    }
  } else {
    // Remove opening brace and everything after
    const braceIdx = sig.indexOf('{');
    if (braceIdx > 0) {
      sig = sig.substring(0, braceIdx).trimEnd();
    }
  }

  if (sig.length > 200) {
    sig = sig.substring(0, 200) + '...';
  }

  return sig;
}

/**
 * Extract documentation comment for a definition node.
 */
function extractDoc(defNode, contentLines, language) {
  if (language === 'python') {
    return extractPythonDocstring(defNode);
  }
  return extractCommentDoc(defNode, contentLines);
}

/**
 * Extract comment doc by looking at lines before the definition.
 */
function extractCommentDoc(defNode, contentLines) {
  const defLine = defNode.startPosition.row;
  let endIdx = defLine - 1;
  if (endIdx < 0) return null;

  // Skip at most one blank line
  if (contentLines[endIdx].trim() === '') {
    endIdx--;
    if (endIdx < 0) return null;
  }

  const endText = contentLines[endIdx].trim();

  // Block comment ending with */
  if (endText.endsWith('*/')) {
    let startIdx = endIdx;
    while (startIdx > 0 && !contentLines[startIdx].trim().startsWith('/*')) {
      startIdx--;
    }
    return cleanBlockComment(contentLines.slice(startIdx, endIdx + 1).join('\n'));
  }

  // Line comments (// or /// or #)
  if (endText.startsWith('//') || endText.startsWith('#')) {
    let startIdx = endIdx;
    while (startIdx > 0) {
      const prevText = contentLines[startIdx - 1].trim();
      if (prevText.startsWith('//') || prevText.startsWith('#')) {
        startIdx--;
      } else {
        break;
      }
    }
    return cleanLineComments(contentLines.slice(startIdx, endIdx + 1).join('\n'));
  }

  return null;
}

/**
 * Extract Python docstring from function/class body.
 */
function extractPythonDocstring(defNode) {
  const body = defNode.childForFieldName('body');
  if (!body) return null;

  const firstChild = body.namedChildren[0];
  if (!firstChild || firstChild.type !== 'expression_statement') return null;

  const expr = firstChild.namedChildren[0];
  if (!expr || (expr.type !== 'string' && expr.type !== 'concatenated_string')) return null;

  let text = expr.text;
  // Remove triple-quote markers
  for (const quote of ['"""', "'''"]) {
    if (text.startsWith(quote) && text.endsWith(quote)) {
      text = text.slice(3, -3);
      break;
    }
  }
  text = text.trim();
  return text || null;
}

/**
 * Clean block comment text.
 */
function cleanBlockComment(text) {
  let lines = text.split('\n');
  // Remove /* and */
  lines[0] = lines[0].replace(/^\s*\/\*\*?\s?/, '');
  lines[lines.length - 1] = lines[lines.length - 1].replace(/\s*\*\/\s*$/, '');
  // Remove leading * from middle lines
  lines = lines.map(l => l.replace(/^\s*\*\s?/, ''));
  const result = lines.join('\n').trim();
  return result || null;
}

/**
 * Clean line comment (// or #) text.
 */
function cleanLineComments(text) {
  const lines = text.split('\n').map(l => l.replace(/^\s*(?:\/\/\/?\s?|#\s?)/, ''));
  const result = lines.join('\n').trim();
  return result || null;
}

/**
 * Find the parent class/interface/impl name for a definition node.
 */
function findParent(defNode) {
  let current = defNode.parent;
  while (current) {
    const type = current.type;

    // Common parent types across languages
    if (
      type === 'class_declaration' || type === 'interface_declaration' ||
      type === 'class_definition' || type === 'enum_declaration' ||
      type === 'impl_item' || type === 'class_specifier' || type === 'struct_specifier'
    ) {
      // Try 'name' field first, then 'type' field (for Rust impl_item)
      const nameNode = current.childForFieldName('name') || current.childForFieldName('type');
      if (nameNode) return nameNode.text;
    }

    current = current.parent;
  }

  return null;
}

/**
 * Count direct children (methods/properties) for class/interface nodes.
 */
function countChildren(defNode, kind) {
  if (kind !== 'class' && kind !== 'interface') return 0;

  // Find the body node (class_body, interface_body, block, declaration_list, etc.)
  let body = defNode.childForFieldName('body');
  if (!body) {
    for (const child of defNode.namedChildren) {
      if (
        child.type === 'class_body' || child.type === 'interface_body' ||
        child.type === 'declaration_list' || child.type === 'block' ||
        child.type === 'enum_body' || child.type === 'field_declaration_list'
      ) {
        body = child;
        break;
      }
    }
  }

  if (!body) return 0;
  return body.namedChildCount;
}
