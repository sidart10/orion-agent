/**
 * Orion Tools MCP Server — Exposes file/team tools as MCP tools
 *
 * Provides edit_file, write_file, read_file, read_many_files, team_msg
 * as in-process MCP tools (no sandbox, no subprocess spawn).
 *
 * DI factory pattern matching canvas-tools.mjs and memory/tools.mjs.
 *
 * @param {object} deps
 * @param {function} deps.log - Logging function
 * @param {function} deps.tool - SDK tool() factory
 * @param {function} deps.createSdkMcpServer - SDK createSdkMcpServer() factory
 * @param {string} deps.cwd - Effective working directory (project path)
 * @returns {McpSdkServerConfigWithInstance}
 */

import { z } from "zod";
import { readFileSync } from "node:fs";
import { editFile } from "./tools/edit-file.mjs";
import { writeFile } from "./tools/write-file.mjs";
import { readManyFiles } from "./tools/read-many-files.mjs";
import {
  readFileContent,
  isBinaryFile,
  MAX_CONTENT_LENGTH,
} from "./tools/file-reader.mjs";
import { parseOutline } from "./tools/outline-parser.mjs";
import { detectLanguage } from "./tools/outline-queries.mjs";
import { validatePath } from "./cli/shell-utils.mjs";
import { teamMsg } from "./services/team-msg.mjs";
import {
  getContextCacheStore,
  resetContextCacheStore,
} from "./tools/context-cache-store.mjs";
import { handlePack } from "./tools/context-packer.mjs";
import {
  startDelegation,
  cancelDelegation,
  listActiveDelegations,
} from "./services/delegation-manager.mjs";
import { startCliRun } from "./services/cli-runner.mjs";
import { getModulesByDepth } from "./tools/get-modules-by-depth.mjs";
import { classifyFolders } from "./tools/classify-folders.mjs";
import { detectChangedModules } from "./tools/detect-changed-modules.mjs";
import { sessionManager, SESSION_ID_PATTERN } from "./services/session-manager.mjs";

// ── Helpers ─────────────────────────────────────────────────────────────

function textResult(text, isError = false) {
  const result = { content: [{ type: "text", text }] };
  if (isError) result.isError = true;
  return result;
}

/**
 * Wrap a { success, result?, error? } handler as a CallToolResult handler.
 */
function wrapHandler(handlerFn) {
  return async (input) => {
    try {
      const result = await handlerFn(input);
      if (!result.success) {
        return textResult(result.error || "Unknown error", true);
      }
      return textResult(
        typeof result.result === "string"
          ? result.result
          : JSON.stringify(result.result, null, 2),
      );
    } catch (err) {
      return textResult(`Unexpected error: ${err.message}`, true);
    }
  };
}

// ── Schemas ─────────────────────────────────────────────────────────────

const editFileSchema = z.object({
  path: z.string().describe("Absolute path to the file to edit"),
  mode: z
    .enum(["update", "line"])
    .optional()
    .describe(
      "Edit mode: update (text replacement) or line (position-based). Default: update",
    ),
  // Update mode params
  oldText: z
    .string()
    .optional()
    .describe("Text to find and replace (update mode)"),
  newText: z.string().optional().describe("Replacement text (update mode)"),
  edits: z
    .array(
      z.object({
        oldText: z.string(),
        newText: z.string(),
      }),
    )
    .optional()
    .describe(
      "Array of {oldText, newText} pairs for batch edits (update mode)",
    ),
  replaceAll: z
    .boolean()
    .optional()
    .describe("Replace all occurrences, not just the first (update mode)"),
  // Line mode params
  operation: z
    .enum(["insert_before", "insert_after", "replace", "delete"])
    .optional()
    .describe("Line operation (line mode)"),
  line: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Target line number, 1-based (line mode)"),
  end_line: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("End line for range operations (line mode)"),
  text: z
    .string()
    .optional()
    .describe("Text to insert or use as replacement (line mode)"),
  // Shared
  dryRun: z
    .boolean()
    .optional()
    .describe("Preview changes without writing to disk"),
});

const writeFileSchema = z.object({
  path: z.string().describe("Absolute path to the file to create or overwrite"),
  content: z.string().describe("File content to write"),
  createDirectories: z
    .boolean()
    .optional()
    .describe("Create parent directories if they do not exist (default: true)"),
  backup: z
    .boolean()
    .optional()
    .describe("Create timestamped backup before overwriting an existing file"),
  encoding: z
    .enum(["utf8", "utf-8", "ascii", "latin1", "binary", "hex", "base64"])
    .optional()
    .describe("File encoding (default: utf8)"),
});

const readFileSchema = z.object({
  path: z.string().describe("Absolute path to the file to read"),
  offset: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("Start reading from this line number (0-based)"),
  limit: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Maximum number of lines to read"),
});

const readManyFilesSchema = z.object({
  paths: z
    .union([z.array(z.string()), z.string()])
    .describe("Array of file/directory paths to read, or a single path string"),
  pattern: z
    .string()
    .optional()
    .describe('Glob pattern to filter files (e.g., "*.ts", "*.{md,json}")'),
  contentPattern: z
    .string()
    .optional()
    .describe("Regex pattern to filter files by content"),
  maxDepth: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("Maximum directory traversal depth (default: 3)"),
  includeContent: z
    .boolean()
    .optional()
    .describe("Include file contents in results (default: true)"),
  maxFiles: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Maximum number of files to return (default: 50)"),
});

const readOutlineSchema = z.object({
  path: z.string().describe("Absolute or project-relative path to source file"),
  language: z
    .string()
    .optional()
    .describe(
      "Optional language hint (e.g. 'typescript'); auto-detected from extension if omitted",
    ),
});

const contextCacheSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("pack"),
    patterns: z
      .array(z.string())
      .describe("@file or glob patterns to pack into cache"),
    session_id: z
      .string()
      .optional()
      .describe("Optional explicit session id; auto-generated if omitted"),
    ttl_ms: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("TTL in ms (default: 30 min)"),
    maxDepth: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("Max directory traversal depth"),
    includeExtensions: z
      .array(z.string())
      .optional()
      .describe("Only include files with these extensions"),
    excludePatterns: z
      .array(z.string())
      .optional()
      .describe("Glob patterns to exclude"),
  }),
  z.object({
    op: z.literal("read"),
    session_id: z.string().describe("Cache session id to read"),
    offset: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("Byte offset to start reading from (default: 0)"),
    limit: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("Max bytes to return (default: 64KB)"),
  }),
  z.object({
    op: z.literal("status"),
    session_id: z
      .string()
      .optional()
      .describe(
        "If set, returns per-session status; otherwise returns global cache status",
      ),
  }),
  z.object({
    op: z.literal("release"),
    session_id: z.string().describe("Cache session id to release"),
  }),
  z.object({
    op: z.literal("cleanup"),
  }),
]);

const getModulesByDepthSchema = z.object({
  path: z
    .string()
    .describe("Root directory to scan (absolute or project-relative)"),
  format: z
    .enum(["list", "grouped", "json"])
    .optional()
    .describe("Output format: list (default), grouped by depth, or json"),
});

const classifyFoldersSchema = z.object({
  path: z.string().optional().describe("Single directory path to classify"),
  input: z
    .string()
    .optional()
    .describe(
      "Piped output from get_modules_by_depth (line-delimited or JSON)",
    ),
});

const detectChangedModulesSchema = z.object({
  path: z.string().describe("Git repo / project root path"),
  format: z
    .enum(["list", "grouped", "paths"])
    .optional()
    .describe("Output format: paths (default), list, or grouped"),
});

const teamMsgSchema = z.object({
  operation: z
    .enum([
      "log",
      "read",
      "list",
      "status",
      "delete",
      "clear",
      "broadcast",
      "get_state",
    ])
    .describe("Operation to perform on the team message bus"),
  session_id: z
    .string()
    .regex(SESSION_ID_PATTERN)
    .max(100)
    .describe("Team session identifier (letters, digits, '-' and '_' only)"),
  from: z
    .string()
    .optional()
    .describe("Sender role name (required for log/broadcast)"),
  to: z
    .string()
    .optional()
    .describe('Recipient role name (default: "coordinator")'),
  type: z.string().optional().describe('Message type (default: "message")'),
  summary: z
    .string()
    .optional()
    .describe("Message summary (auto-generated if omitted)"),
  data: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Arbitrary data payload"),
  id: z
    .string()
    .optional()
    .describe('Message ID for read/delete operations (e.g., "MSG-001")'),
  last: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Number of recent messages to return (default: 20)"),
  role: z
    .string()
    .optional()
    .describe("Role name to get state for (omit for all roles)"),
});

// ── Factory ─────────────────────────────────────────────────────────────

export function createOrionToolsMcpServer({
  log,
  tool,
  createSdkMcpServer,
  cwd,
  getRequestId,
}) {
  // Tool 1: edit_file
  const editFileTool = tool(
    "edit_file",
    "Edit an existing file using text replacement or line-based operations. Supports single edits, batch edits, and dry-run preview.",
    editFileSchema,
    wrapHandler(editFile),
    { annotations: { readOnly: false, destructive: false, openWorld: false } },
  );

  // Tool 2: write_file
  const writeFileTool = tool(
    "write_file",
    "Create a new file or overwrite an existing file. Optionally creates parent directories and can make timestamped backups.",
    writeFileSchema,
    wrapHandler(writeFile),
    { annotations: { readOnly: false, destructive: false, openWorld: false } },
  );

  // Tool 3: read_file (thin wrapper over readFileContent + validatePath)
  const readFileTool = tool(
    "read_file",
    "Read a single file with optional line-based pagination. Returns file content with metadata.",
    readFileSchema,
    async (input) => {
      try {
        const vaultRoot = process.env.ORION_VAULT_ROOT;
        const pathValidation = validatePath(input.path, {
          mustExist: true,
          allowHome: true,
          ...(vaultRoot && { baseDir: vaultRoot }),
        });
        if (!pathValidation.valid) {
          return textResult(pathValidation.error, true);
        }

        if (isBinaryFile(pathValidation.path)) {
          return textResult(`[Binary file: ${pathValidation.path}]`);
        }

        const result = readFileContent(pathValidation.path, {
          maxLength: MAX_CONTENT_LENGTH,
          offset: input.offset,
          limit: input.limit,
        });

        const parts = [`File: ${pathValidation.path}`];
        if (result.totalLines !== undefined)
          parts.push(`Total lines: ${result.totalLines}`);
        if (result.lineRange)
          parts.push(
            `Lines: ${result.lineRange.start}-${result.lineRange.end}`,
          );
        if (result.truncated) parts.push("(truncated)");
        parts.push("", result.content);

        return textResult(parts.join("\n"));
      } catch (err) {
        return textResult(`Unexpected error: ${err.message}`, true);
      }
    },
    { annotations: { readOnly: true, destructive: false, openWorld: false } },
  );

  // Tool 4: read_many_files
  const readManyFilesTool = tool(
    "read_many_files",
    "Read multiple files or directories at once. Supports glob patterns, content filtering, and depth limits.",
    readManyFilesSchema,
    wrapHandler(readManyFiles),
    { annotations: { readOnly: true, destructive: false, openWorld: false } },
  );

  // Tool 4.5: read_outline
  const readOutlineTool = tool(
    "read_outline",
    "Parse a source file into a structured symbol outline (functions, classes, methods) with 0-based line offsets. Pair with read_file(offset, limit) for token-efficient navigation. Supports TypeScript, JavaScript, Python, Rust, Go, Java, C, C++, C#, Ruby.",
    readOutlineSchema,
    async (input) => {
      try {
        const vaultRoot = process.env.ORION_VAULT_ROOT;
        const pathValidation = validatePath(input.path, {
          mustExist: true,
          allowHome: true,
          ...(vaultRoot && { baseDir: vaultRoot }),
        });
        if (!pathValidation.valid) {
          return textResult(pathValidation.error, true);
        }
        const config = detectLanguage(pathValidation.path, input.language);
        if (!config) {
          return textResult(
            `Unsupported file type: ${pathValidation.path}. Supported: TypeScript, JavaScript, Python, Rust, Go, Java, C, C++, C#, Ruby.`,
            true,
          );
        }
        const content = readFileSync(pathValidation.path, "utf-8");
        const outline = await parseOutline(
          pathValidation.path,
          content,
          config,
        );
        return textResult(JSON.stringify(outline, null, 2));
      } catch (err) {
        return textResult(`Unexpected error: ${err.message}`, true);
      }
    },
    { annotations: { readOnly: true, destructive: false, openWorld: false } },
  );

  // Tool 4.6: context_cache — 5-op cache lifecycle (pack/read/status/release/cleanup)
  const contextCacheTool = tool(
    "context_cache",
    "Manage a session-scoped in-memory context cache. Pack files into a cache entry identified by session_id, then read/page through them, check status, release, or run TTL cleanup. Useful for large file sets that need to be referenced across multiple tool calls without re-reading them.",
    contextCacheSchema,
    async (input) => {
      try {
        const store = getContextCacheStore();

        if (input.op === "pack") {
          const sessionId = input.session_id ?? crypto.randomUUID();
          // handlePack returns { content, packed_files, total_bytes, errors?, ... }
          // (not a { success, result } envelope)
          const packResult = handlePack(input.patterns, {
            maxDepth: input.maxDepth,
            includeExtensions: input.includeExtensions,
            excludePatterns: input.excludePatterns,
            cwd,
          });
          if (packResult.error) {
            return textResult(packResult.error, true);
          }
          const content = packResult.content ?? "";
          const files = packResult.packed_files ?? [];
          const metadata = {
            files,
            patterns: input.patterns,
            total_bytes: Buffer.byteLength(content, "utf-8"),
            file_count: files.length,
          };
          store.set(sessionId, content, metadata, input.ttl_ms);
          return textResult(
            JSON.stringify({
              session_id: sessionId,
              file_count: metadata.file_count,
              total_bytes: metadata.total_bytes,
            }),
          );
        }

        if (input.op === "read") {
          const result = store.read(
            input.session_id,
            input.offset,
            input.limit,
          );
          if (!result) {
            return textResult(
              `No cache entry found for session_id: ${input.session_id}`,
              true,
            );
          }
          return textResult(JSON.stringify(result));
        }

        if (input.op === "status") {
          if (input.session_id) {
            return textResult(
              JSON.stringify(store.getSessionStatus(input.session_id)),
            );
          }
          return textResult(JSON.stringify(store.getStatus()));
        }

        if (input.op === "release") {
          const result = store.release(input.session_id);
          return textResult(JSON.stringify(result));
        }

        if (input.op === "cleanup") {
          const result = store.cleanupExpired();
          return textResult(JSON.stringify(result));
        }

        return textResult(`Unknown op: ${input.op}`, true);
      } catch (err) {
        return textResult(`context_cache error: ${err.message}`, true);
      }
    },
    { annotations: { readOnly: false, destructive: false, openWorld: false } },
  );

  // Tool 4.7: get_modules_by_depth — scan project structure organized by depth
  const getModulesByDepthTool = tool(
    "get_modules_by_depth",
    "Scan a project directory and organize modules by directory depth (deepest first). Respects .gitignore patterns and excludes common system directories. Useful for understanding project structure before generating documentation.",
    getModulesByDepthSchema,
    async (input) => {
      try {
        const vaultRoot = process.env.ORION_VAULT_ROOT;
        const pathValidation = validatePath(input.path, {
          mustExist: true,
          allowHome: true,
          ...(vaultRoot && { baseDir: vaultRoot }),
        });
        if (!pathValidation.valid) {
          return textResult(pathValidation.error, true);
        }
        const result = getModulesByDepth({
          path: pathValidation.path,
          format: input.format,
        });
        if (result.error) {
          return textResult(result.error, true);
        }
        return textResult(JSON.stringify(result, null, 2));
      } catch (err) {
        return textResult(`Unexpected error: ${err.message}`, true);
      }
    },
    { annotations: { readOnly: true, destructive: false, openWorld: false } },
  );

  // Tool 4.8: classify_folders — categorize folders as code/navigation/skip
  const classifyFoldersTool = tool(
    "classify_folders",
    "Categorize folders by type for documentation generation: 'code' (contains source files), 'navigation' (subdirectories only), or 'skip' (empty/irrelevant). Accepts a directory path or piped output from get_modules_by_depth.",
    classifyFoldersSchema,
    async (input) => {
      try {
        if (!input.path && !input.input) {
          return textResult(
            'Either "path" or "input" parameter is required',
            true,
          );
        }
        if (input.path) {
          const vaultRoot = process.env.ORION_VAULT_ROOT;
          const pathValidation = validatePath(input.path, {
            mustExist: true,
            allowHome: true,
            ...(vaultRoot && { baseDir: vaultRoot }),
          });
          if (!pathValidation.valid) {
            return textResult(pathValidation.error, true);
          }
          const result = classifyFolders({
            path: pathValidation.path,
            input: input.input,
          });
          if (result.error) {
            return textResult(result.error, true);
          }
          return textResult(JSON.stringify(result, null, 2));
        }
        // input-only mode (piped text) — no path validation needed
        const result = classifyFolders({ input: input.input });
        if (result.error) {
          return textResult(result.error, true);
        }
        return textResult(JSON.stringify(result, null, 2));
      } catch (err) {
        return textResult(`Unexpected error: ${err.message}`, true);
      }
    },
    { annotations: { readOnly: true, destructive: false, openWorld: false } },
  );

  // Tool 4.9: detect_changed_modules — find modules affected by git changes or recent mtime
  const detectChangedModulesTool = tool(
    "detect_changed_modules",
    "Find modules affected by recent git changes (staged, unstaged, or last commit) or files modified in the last 24 hours as a fallback. Useful for targeted documentation updates.",
    detectChangedModulesSchema,
    async (input) => {
      try {
        const vaultRoot = process.env.ORION_VAULT_ROOT;
        const pathValidation = validatePath(input.path, {
          mustExist: true,
          allowHome: true,
          ...(vaultRoot && { baseDir: vaultRoot }),
        });
        if (!pathValidation.valid) {
          return textResult(pathValidation.error, true);
        }
        const result = detectChangedModules({
          path: pathValidation.path,
          format: input.format,
        });
        if (result.error) {
          return textResult(result.error, true);
        }
        return textResult(JSON.stringify(result, null, 2));
      } catch (err) {
        return textResult(`Unexpected error: ${err.message}`, true);
      }
    },
    { annotations: { readOnly: true, destructive: false, openWorld: false } },
  );

  // Tool 4.10: session_manager — 9-op workflow session lifecycle (IMPL-006)
  const VALID_SESSION_OPS = [
    "init",
    "list",
    "read",
    "write",
    "update",
    "archive",
    "mkdir",
    "delete",
    "stats",
  ];

  // Hardened 2026-05-28: every known per-op param is now declared (was a bare
  // `.passthrough()` with only `operation` validated, giving the model zero
  // parameter guidance). `.passthrough()` is RETAINED so the handler — which
  // does its own per-op required-param checks at runtime — never loses a field.
  // Kept as a flat optional schema (NOT z.discriminatedUnion) on purpose: a
  // discriminated union emits JSON-Schema `oneOf`, which the OpenAI Responses
  // strict validator rejects and would force this tool behind the `mcp` proxy.
  const sessionManagerSchema = z
    .object({
      operation: z
        .enum(VALID_SESSION_OPS)
        .describe(
          "Session lifecycle operation: init | list | read | write | update | archive | mkdir | delete | stats",
        ),
      session_id: z
        .string()
        .optional()
        .describe(
          "Session identifier. Required by init/read/write/update/archive/mkdir/delete; optional for stats; unused by list.",
        ),
      content_type: z
        .string()
        .optional()
        .describe("Content type key for read / write / update."),
      content: z
        .any()
        .optional()
        .describe("Content body (string or object) for write / update."),
      path_params: z
        .record(z.string(), z.string())
        .optional()
        .describe("Dynamic path parameters for read / write / update."),
      metadata: z
        .record(z.string(), z.any())
        .optional()
        .describe("Session metadata object (init)."),
      location: z
        .string()
        .optional()
        .describe("Location filter for list (e.g. 'both')."),
      include_metadata: z
        .boolean()
        .optional()
        .describe("Include metadata in list results."),
      dirs: z
        .array(z.string())
        .optional()
        .describe("Directories to create (mkdir)."),
      update_status: z
        .boolean()
        .optional()
        .describe("Whether to update status on archive (default true)."),
      file_path: z
        .string()
        .optional()
        .describe("Relative file path to delete (delete)."),
    })
    .passthrough();

  const sessionManagerTool = tool(
    "session_manager",
    "Manage workflow session lifecycle (9 ops: init, list, read, write, update, archive, mkdir, delete, stats). " +
      "Uses vault-aware paths via getCcwProjectPaths/getCcwProjectPathsForRead. " +
      "NOTE: destructive:true — write/archive/delete/mkdir/update mutate vault filesystem. " +
      "Key params per op: init(session_id, metadata?), list(location?, include_metadata?), " +
      "read(session_id, content_type, path_params?), write(session_id, content_type, content, path_params?), " +
      "update(session_id, content_type, content, path_params?), archive(session_id, update_status?), " +
      "mkdir(session_id, dirs), delete(session_id, file_path?), stats(session_id?).",
    sessionManagerSchema,
    wrapHandler((input) => sessionManager(input, { projectPath: cwd })),
    { annotations: { destructive: true, readOnly: false, openWorld: false } },
  );

  // Tool 5: team_msg
  const teamMsgTool = tool(
    "team_msg",
    "Send and manage messages on the team coordination bus. Supports log, read, list, status, delete, clear, broadcast, and get_state operations.",
    teamMsgSchema,
    wrapHandler((input) => teamMsg(input, { projectPath: cwd })),
    // `clear` and `delete` remove data.
    { annotations: { readOnly: false, destructive: true, openWorld: false } },
  );

  // ── Delegation tools (Phase 4: Unified Delegation Pipeline) ───────────
  // These run IN-PROCESS in the sidecar, so delegation-manager's emit()
  // writes to the correct stdout (Rust IPC pipe). This is the fix for C1:
  // unlike `orion delegate` (CLI subprocess), MCP tools share the sidecar's
  // process.stdout.

  let delegateToCliTool = null;
  let executeCliInprocessTool = null;
  let cancelDelegationTool = null;
  let checkDelegationsTool = null;
  try {
    const delegateSchema = z.object({
      tool: z
        .enum(["gemini", "codex", "claude", "qwen", "opencode"])
        .describe("CLI tool to delegate to"),
      prompt: z.string().describe("The prompt to send to the CLI tool"),
      mode: z
        .enum(["analysis", "write"])
        .optional()
        .describe("Execution mode (default: analysis)"),
      model: z.string().optional().describe("Model override"),
      dir: z.string().optional().describe("Working directory for the CLI tool"),
    });

    delegateToCliTool = tool(
      "delegate_to_cli",
      "Start a background delegation to an external CLI tool (Gemini, Codex, Claude, Qwen). Returns immediately with a delegationId — the user will be notified via toast and inline result when the delegation completes. Use this instead of `orion delegate` for background tasks.",
      delegateSchema,
      async (input) => {
        try {
          const requestId = getRequestId
            ? getRequestId()
            : `mcp-dlg-${Date.now()}`;
          const result = startDelegation(
            { ...input, mode: input.mode || "analysis", dir: input.dir || cwd },
            requestId,
          );
          return textResult(
            JSON.stringify({
              ...result,
              status: "started",
              message: `Delegation started. You will be notified when ${input.tool} completes.`,
            }),
          );
        } catch (err) {
          return textResult(`Failed to start delegation: ${err.message}`, true);
        }
      },
      { annotations: { readOnly: false, destructive: false, openWorld: true } },
    );

    const executeCliInprocessSchema = z.object({
      tool: z
        .enum(["gemini", "codex", "claude", "qwen", "opencode"])
        .describe("CLI tool to execute in-process"),
      prompt: z.string().describe("The prompt to send to the CLI tool"),
      mode: z
        .enum(["analysis", "write", "review"])
        .optional()
        .describe("Execution mode (default: analysis)"),
      model: z.string().optional().describe("Model override"),
      dir: z.string().optional().describe("Working directory for the CLI tool"),
      includeDirs: z
        .array(z.string())
        .optional()
        .describe("Additional directories to include in context"),
      rule: z
        .string()
        .optional()
        .describe("Optional rule or constraint context"),
    });

    executeCliInprocessTool = tool(
      "execute_cli_inprocess",
      "Run an external CLI tool in-process inside the sidecar, stream orionCliOutput events through Rust IPC, and return the final result envelope when execution completes.",
      executeCliInprocessSchema,
      async (input) => {
        try {
          const requestId = getRequestId
            ? getRequestId()
            : `mcp-cli-${Date.now()}`;
          const result = await startCliRun(input, requestId);
          return textResult(
            JSON.stringify(
              {
                success: result.success,
                executionId: result.executionId,
                tool: result.tool,
                exitCode: result.exitCode,
                durationMs: result.durationMs,
                output:
                  result.agentOutput ||
                  result.parsedOutput ||
                  result.stdout ||
                  result.stderr ||
                  "",
              },
              null,
              2,
            ),
          );
        } catch (err) {
          const errorMessage = err instanceof Error ? err.message : String(err);
          return textResult(
            JSON.stringify(
              {
                success: false,
                tool: input.tool,
                error: errorMessage,
                executionId: null,
                exitCode: null,
                durationMs: null,
                output: "",
              },
              null,
              2,
            ),
            true,
          );
        }
      },
      { annotations: { readOnly: false, destructive: false, openWorld: true } },
    );

    const cancelSchema = z.object({
      delegationId: z
        .string()
        .describe(
          "The delegation ID to cancel (returned from delegate_to_cli)",
        ),
    });

    cancelDelegationTool = tool(
      "cancel_delegation",
      "Cancel a running background CLI delegation by its delegationId.",
      cancelSchema,
      async (input) => {
        const cancelled = cancelDelegation(input.delegationId);
        return textResult(
          JSON.stringify({ delegationId: input.delegationId, cancelled }),
        );
      },
      { annotations: { readOnly: false, destructive: true, openWorld: false } },
    );
    // Status check tool — lists all active delegations with elapsed time
    checkDelegationsTool = tool(
      "check_delegations",
      "List all active background delegations with their status and elapsed time. Use when the user asks about delegation progress or you need to check if a delegation is still running.",
      z.object({}),
      async () => {
        const active = listActiveDelegations();
        if (active.length === 0) {
          return textResult("No active delegations running.");
        }
        return textResult(JSON.stringify(active, null, 2));
      },
      { annotations: { readOnly: true, destructive: false, openWorld: false } },
    );
  } catch (err) {
    log(`Failed to initialize delegation tools: ${err.message}`);
  }

  return createSdkMcpServer({
    name: "orion-tools",
    version: "1.0.0",
    tools: [
      editFileTool,
      writeFileTool,
      readFileTool,
      readManyFilesTool,
      readOutlineTool,
      contextCacheTool,
      getModulesByDepthTool,
      classifyFoldersTool,
      detectChangedModulesTool,
      sessionManagerTool,
      teamMsgTool,
      ...(delegateToCliTool ? [delegateToCliTool] : []),
      ...(executeCliInprocessTool ? [executeCliInprocessTool] : []),
      ...(cancelDelegationTool ? [cancelDelegationTool] : []),
      ...(checkDelegationsTool ? [checkDelegationsTool] : []),
    ],
  });
}

/**
 * buildOrionToolsToolDefs — engine-neutral RAW tool definitions for the
 * `orion-tools` MCP server (Spec 2 / mega-plan Task 5).
 *
 * Source of truth for both engines: the neutral catalog
 * (query/neutral-mcp-catalog.mjs) and the Pi bridge
 * (engine/mcp-bridge.mjs::extractMcpToolDefs) consume these raw defs;
 * the Pi bridge wraps them into runtime tool objects.
 *
 * The 4 delegation tools stay behind the factory's try/catch import gate;
 * `sessionManagerSchema` stays the deliberately-flat `.passthrough()` shape
 * (OpenAI-strict constraint) — both owned by the factory, untouched here.
 *
 * @param {object} deps
 * @param {Function} deps.log
 * @param {string} deps.cwd
 * @param {Function} deps.getRequestId
 * @returns {Array<{name: string, description: string, schema: object, handler: Function, annotations?: object}>}
 */
export function buildOrionToolsToolDefs(deps = {}) {
  const captureRawToolDef = (name, description, schema, handler, options) => {
    const def = { name, description, schema, handler };
    if (options && options.annotations !== undefined) {
      def.annotations = options.annotations;
    }
    return def;
  };
  const server = createOrionToolsMcpServer({
    ...deps,
    tool: captureRawToolDef,
    createSdkMcpServer: (opts) => opts,
  });
  return server?.tools ?? [];
}
