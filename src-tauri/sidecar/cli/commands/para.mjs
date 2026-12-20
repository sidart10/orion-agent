/**
 * `orion para` — PARA entity and task commands.
 *
 * Read subcommands:
 *   list-entities  List entities [--type project|area|resource] [--status active] [--limit N]
 *   list-tasks     List tasks [--project-id X] [--area-id X] [--status todo|queued|in_progress|done|blocked]
 *                  [--priority 1-5 or urgent|high|medium|low] [--assignee X] [--today] [--today-date YYYY-MM-DD]
 *                  [--sort-by priority|due_date|sort_order|seq] [--limit N] [--offset N]
 *   list-inbox     List inbox items [--limit N] [--processed] [--type X]
 *   list-contacts  List contact cards (para_contacts) [--limit N] — for dedup/merge
 *
 * Entity subcommands:
 *   create-entity  Create a PARA entity --type project|area|resource --name "..." [--metadata '{}'] [--template full]
 *   update-entity  Update entity <slug> [--name X] [--status X] [--description X] ...
 *   archive-entity Archive entity <slug> [--tasks archive|move:<projectId>]
 *   index          Maintain managed index/log regions: doctor|propose|repair
 *
 * Vault Index Maintenance:
 *   index          Doctor/propose/repair managed index.md/log.md regions
 *                  index doctor --json [--path <bundle>]
 *                  index propose --json --path <bundle> [--include-log]
 *                  index repair --path <bundle> [--dry-run|--write] [--include-log]
 *
 * Task subcommands:
 *   create-task    Create a task --title "..." (--entity-path /path | --auto-project) [--priority X] [--status X] ...
 *   update-task    Update a task <taskId> [--title X] [--status X] [--priority X] ...
 *   complete-task  Complete a task <taskId> [--completed-by X]
 *   delete-task    Delete a task <taskId>
 *   add-note       Add note to task <taskId> --message "..."
 *   add-activity   Add typed activity entry <taskId> --action X [--by X] [--detail '{...}']
 *   task-status    Get enriched task status <taskId>
 *   add-solution   Add solution proposal <taskId> --detail '{...}' [--by X]
 *   list-solutions List solutions for <taskId>
 *   bind-solution  Bind a solution <taskId> --solution-id <solId>
 *   task-solution  Get bound solution for <taskId>
 *
 * Inbox & link subcommands:
 *   add-to-inbox   Add item to inbox --type task|note|idea|reference|capture --content "..."
 *                  [--title X] [--source X] [--priority-score N]
 *   process-inbox  Process inbox item <itemId> [--target-entity-slug X]
 *   link-entities  Link entities --from-id X --to-id Y [--relationship X]
 *
 * Capture & context subcommands:
 *   capture-decision  Capture a decision --topic "..." --content "..." [--context "..."]
 *   capture-resource  Fetch+save a URL as a typed resource --url <url> [--type X] [--tags a,b] [--title "..."]
 *   distill-resource  Merge a distillation into a resource --path <Resources/...> --summary "..." [--key-points "a|b"] [--tags x,y]
 *   capture-contact   Capture/update contact --name "..." --details '{"email":"..."}'
 *   learn-preference  Store preference --key "..." --value "..." [--context "..."]
 *   update-context    Append learnings to CLAUDE.md --entity-slug X --learnings "..."
 *   file-to-entity    Write file into entity --entity-slug X --filename "path.md" --content "..."
 *
 * Workflow subcommands (Plan G):
 *   discover       Scan codebase and create tasks --project <path> [--scope X] [--perspectives N] [--tool X]
 *   plan-task      Plan a task <taskId> [--tool gemini|codex|claude] [--review] [--force]
 *   plan-tasks     Plan all tasks --project <path> [--status todo] [--limit 10] [--tool gemini]
 *   queue          Build execution DAG --project <path> [--max-concurrency N]
 *   execute        Dispatch queued tasks --project <path> [--max-concurrency 2] [--tool codex|gemini|claude]
 *   auto           End-to-end pipeline: discover → plan → queue → execute
 */

import { relative } from 'node:path';
import { openDb } from '../db.mjs';
import { getConfig } from '../config.mjs';
import { output, outputTable } from '../output.mjs';
import { exitWithError, exitWithUsage } from '../errors.mjs';
import { listEntities, listTasks, listInbox, listContacts, scanInboxFilesystem } from '../lib/para-db.mjs';
import {
  createTask, updateTask, completeTask, deleteTask,
  addNote, addActivity, getTaskStatus,
  addSolution, listSolutions, bindSolution, getTaskSolution,
} from '../lib/para-write.mjs';
import {
  createEntity, updateEntity, archiveEntity,
} from '../lib/para-entity.mjs';
import { runReconcile } from '../lib/para-reconcile.mjs';
import {
  addToInbox, processInboxItem, linkEntities,
} from '../lib/para-inbox.mjs';
import {
  captureDecision, captureContact, learnPreference, updateContext, fileToEntity, captureResource, distillResource,
} from '../lib/para-capture.mjs';
import { enqueueVaultIndexMaintenance } from '../../vault-index/reconcile-queue.mjs';
import { normalizeRelativePath } from '../../vault-index/ignore-rules.mjs';

const USAGE = `Usage: orion para <command> [options] [--json]

Read commands:
  list-entities  --type project|area|resource [--status X] [--limit N]
  list-tasks     [--project-id X] [--area-id X] [--status X] [--priority X]
                 [--assignee X] [--today] [--today-date YYYY-MM-DD]
                 [--sort-by priority|due_date|sort_order|seq] [--limit N] [--offset N]
  list-inbox     [--limit N] [--processed] [--type X]  (shows DB items + filesystem files)
  list-contacts  [--limit N]  (contact cards from para_contacts — used for dedup/merge)

Entity commands:
  create-entity  --type project|area|resource --name "..." [--metadata '{}'] [--template full]
  update-entity  <slug> [--name X] [--status X] [--description X] [--priority X] [--kind X] ...
  archive-entity <slug> [--tasks archive|move:<projectId>]  (projects with OPEN tasks
                 refuse to archive until --tasks says what happens to them —
                 ask the user first: archive = freeze with project, move = re-parent)
  index          Vault Index Maintenance: doctor|propose|repair [--path <bundle>]
  reconcile-archive  [--apply]  (RC3 repair: relocate non-canonical archived dirs +
                 fix stale DB status/path; DRY-RUN by default, writes a JSON report)
Task commands:
  create-task    --title "..." (--entity-path /path | --auto-project) [--priority X] [--status X]
                 [--assignee X] [--due-date X] [--do-date X] [--notes "..."]
                 [--tags a b c] [--parent-id X] [--url X] [--estimate N]
                 [--session-id X]
  update-task    <taskId> [--title X] [--status X] [--priority X] [--due-date X]
                 [--notes X] [--tags a b] [--url X] [--blocked-by X] [--session-id X]
  complete-task  <taskId> [--completed-by X]
  delete-task    <taskId>
  add-note       <taskId> --message "..."  [--by X]
  add-activity   <taskId> --action context|solution|queued|progress|review|failed|paused
                 [--by X] [--detail '{...}']
  task-status    <taskId>
  add-solution   <taskId> --detail '{...}' [--by X]
  list-solutions <taskId>
  bind-solution  <taskId> --solution-id <solId>
  task-solution  <taskId>

Inbox & link commands:
  add-to-inbox   --type task|note|idea|reference|capture --content "..."
                 [--title X] [--source X] [--priority-score N]
  process-inbox  <itemId> [--target-entity-slug X]
  link-entities  --from-id X --to-id Y [--relationship X]

Capture & context commands:
  capture-decision  --topic "..." --content "..." [--context "..."]
  capture-resource  --url <url> [--type bookmark|paper|transcript|note|collection] [--tags a,b] [--title "..."]
  distill-resource  --path <Resources/...file> --summary "..." [--key-points "a|b|c"] [--tags x,y]
  capture-contact   --name "..." --details '{"email":"...","role":"..."}'
  learn-preference  --key "..." --value "..." [--context "..."]
  update-context    --entity-slug X --learnings "..."
  file-to-entity    --entity-slug X --filename "path/file.md" --content "..."

Workflow commands:
  discover       Scan codebase → create tasks --project <path> [--scope X] [--perspectives N] [--tool X]
  plan-task      Plan a task <taskId> [--tool gemini|codex|claude] [--review] [--force]
  plan-tasks     Plan all tasks --project <path> [--status todo] [--limit 10] [--tool gemini]
  queue          Build execution DAG --project <path> [--max-concurrency N]
  execute        Dispatch queued tasks --project <path> [--max-concurrency 2] [--tool codex|gemini|claude]
  auto           End-to-end pipeline --project <path> [--scope X] [--tool gemini] [--max-concurrency 2]`;

function bundlePathForVaultRelativePath(relPath) {
  const parts = normalizeRelativePath(relPath).split('/').filter(Boolean);
  if (parts.length === 0) return null;
  if (parts[0] === 'Archive' && parts.length >= 4) return parts.slice(0, 4).join('/');
  if (parts.length >= 3) return `${parts[0]}/${parts[1]}`;
  if (parts.length === 2 && !parts[1].includes('.')) return `${parts[0]}/${parts[1]}`;
  return parts[0];
}

function enqueueCliVaultIndexChange(vaultRoot, targetPath, event = {}) {
  if (!vaultRoot || !targetPath) return;
  const relPath = normalizeRelativePath(relative(vaultRoot, targetPath));
  if (!relPath || relPath.startsWith('..')) return;
  const bundlePath = bundlePathForVaultRelativePath(relPath);
  if (!bundlePath) return;
  try {
    enqueueVaultIndexMaintenance(vaultRoot, {
      kind: 'file_updated',
      ...event,
      path: relPath,
      bundlePath,
    });
  } catch {
    // Queueing is best-effort; successful PARA writes must not fail afterward.
  }
}

/**
 * @param {string|null} command
 * @param {string[]} positional
 * @param {Record<string, string|boolean>} flags
 * @param {boolean} jsonMode
 */
export async function run(command, positional, flags, jsonMode) {
  if (!command || flags.help) {
    exitWithUsage('para', USAGE, jsonMode);
  }

  switch (command) {
    // Read commands
    case 'list-entities':
      return handleListEntities(flags, jsonMode);
    case 'list-tasks':
      return handleListTasks(flags, jsonMode);
    case 'list-inbox':
      return handleListInbox(flags, jsonMode);
    case 'list-contacts':
      return handleListContacts(flags, jsonMode);

    // Entity commands
    case 'create-entity':
      return handleCreateEntity(flags, jsonMode);
    case 'update-entity':
      return handleUpdateEntity(positional, flags, jsonMode);
    case 'archive-entity':
      return handleArchiveEntity(positional, flags, jsonMode);
    case 'index': {
      const { handleIndexCommand } = await import('./para-index.mjs');
      return handleIndexCommand(positional, flags, jsonMode);
    }
    case 'reconcile-archive':
      return handleReconcileArchive(flags, jsonMode);

    // Task commands
    case 'create-task':
      return handleCreateTask(flags, jsonMode);
    case 'update-task':
      return handleUpdateTask(positional, flags, jsonMode);
    case 'complete-task':
      return handleCompleteTask(positional, flags, jsonMode);
    case 'delete-task':
      return handleDeleteTask(positional, flags, jsonMode);
    case 'add-note':
      return handleAddNote(positional, flags, jsonMode);
    case 'add-activity':
      return handleAddActivity(positional, flags, jsonMode);
    case 'task-status':
      return handleTaskStatus(positional, flags, jsonMode);
    case 'add-solution':
      return handleAddSolution(positional, flags, jsonMode);
    case 'list-solutions':
      return handleListSolutions(positional, flags, jsonMode);
    case 'bind-solution':
      return handleBindSolution(positional, flags, jsonMode);
    case 'task-solution':
      return handleTaskSolution(positional, flags, jsonMode);

    // Inbox & link commands
    case 'add-to-inbox':
      return handleAddToInbox(flags, jsonMode);
    case 'process-inbox':
      return handleProcessInbox(positional, flags, jsonMode);
    case 'link-entities':
      return handleLinkEntities(flags, jsonMode);

    // Capture & context commands
    case 'capture-decision':
      return handleCaptureDecision(flags, jsonMode);
    case 'capture-resource':
      return handleCaptureResource(flags, jsonMode);
    case 'distill-resource':
      return handleDistillResource(flags, jsonMode);
    case 'capture-contact':
      return handleCaptureContact(flags, jsonMode);
    case 'learn-preference':
      return handleLearnPreference(flags, jsonMode);
    case 'update-context':
      return handleUpdateContext(flags, jsonMode);
    case 'file-to-entity':
      return handleFileToEntity(flags, jsonMode);

    // Workflow commands (Plan G)
    case 'discover': {
      const { handleDiscover } = await import('./para-discover.mjs');
      return handleDiscover(flags, jsonMode);
    }
    case 'plan-task': {
      const { handlePlanTask } = await import('./para-plan.mjs');
      return handlePlanTask(positional, flags, jsonMode);
    }
    case 'plan-tasks': {
      const { handlePlanTasks } = await import('./para-plan.mjs');
      return handlePlanTasks(flags, jsonMode);
    }
    case 'queue': {
      const { handleQueue } = await import('./para-queue.mjs');
      return handleQueue(flags, jsonMode);
    }
    case 'execute': {
      const { handleExecute } = await import('./para-execute.mjs');
      return handleExecute(flags, jsonMode);
    }
    case 'auto': {
      const { handleAuto } = await import('./para-auto.mjs');
      return handleAuto(flags, jsonMode);
    }

    default:
      exitWithError(
        `Unknown para command: '${command}'. Run 'orion para --help' for usage.`,
        jsonMode
      );
  }
}

// ---------------------------------------------------------------------------
// Read Handlers (unchanged)
// ---------------------------------------------------------------------------

function handleListEntities(flags, jsonMode) {
  const type = flags.type;
  if (!type) {
    exitWithUsage(
      'para list-entities',
      'orion para list-entities --type project|area|resource [--status X] [--limit N]',
      jsonMode
    );
  }

  const opts = {
    type,
    status: typeof flags.status === 'string' ? flags.status : undefined,
    limit: flags.limit ? parseInt(flags.limit, 10) : undefined,
  };

  const db = openDb(true);
  try {
    const result = listEntities(db, opts);
    if (jsonMode) {
      output(result, true);
    } else {
      outputTable(result.entities, ['id', 'name', 'status', 'updatedAt'], false);
    }
  } finally {
    db.close();
  }
}

function handleListTasks(flags, jsonMode) {
  // Auto-compute today's date if --today is passed without --today-date
  let todayDate = typeof flags['today-date'] === 'string' ? flags['today-date'] : undefined;
  const todayOnly = !!flags.today;

  if (todayOnly && !todayDate) {
    // Use local date, not UTC
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    todayDate = `${y}-${m}-${d}`;
  }

  const opts = {
    projectId: typeof flags['project-id'] === 'string' ? flags['project-id'] : undefined,
    areaId: typeof flags['area-id'] === 'string' ? flags['area-id'] : undefined,
    status: typeof flags.status === 'string' ? flags.status : undefined,
    priority: typeof flags.priority === 'string' ? flags.priority : undefined,
    assignee: typeof flags.assignee === 'string' ? flags.assignee : undefined,
    todayOnly,
    todayDate,
    sortBy: typeof flags['sort-by'] === 'string' ? flags['sort-by'] : undefined,
    limit: flags.limit ? parseInt(flags.limit, 10) : undefined,
    offset: flags.offset ? parseInt(flags.offset, 10) : undefined,
  };

  const db = openDb(true);
  try {
    const result = listTasks(db, opts);
    if (jsonMode) {
      output(result, true);
    } else {
      outputTable(
        result.tasks,
        ['id', 'title', 'status', 'priority', 'dueDate', 'projectId'],
        false
      );
    }
  } finally {
    db.close();
  }
}

function handleListInbox(flags, jsonMode) {
  const opts = {
    processed: flags.processed === true ? true : flags.processed === 'true' ? true : flags.processed === 'false' ? false : undefined,
    type: typeof flags.type === 'string' ? flags.type : undefined,
    limit: flags.limit ? parseInt(flags.limit, 10) : undefined,
  };

  const { vaultRoot } = getConfig();
  const db = openDb(true);
  try {
    // Source 1: DB items — fetch with headroom so merge limit is accurate
    const userLimit = opts.limit ?? 20;
    const dbResult = listInbox(db, { ...opts, limit: userLimit + 200 });

    // Source 2: Filesystem scan (skip if --processed flag is set, since fs files are always unprocessed)
    let fsItems = [];
    if (opts.processed !== true) {
      fsItems = scanInboxFilesystem(vaultRoot);
      if (opts.type) {
        fsItems = fsItems.filter(item => item.type === opts.type);
      }
    }

    // Merge: deduplicate by path — prefer DB record (has metadata)
    const dbPaths = new Set(dbResult.items.map(i => i.path));
    const dedupedFsItems = fsItems.filter(i => !dbPaths.has(i.path));
    const merged = [...dbResult.items, ...dedupedFsItems];

    // Apply user's limit to merged result
    const limited = merged.slice(0, userLimit);

    const result = {
      items: limited,
      count: limited.length,
      totalCount: merged.length,
      sources: { db: dbResult.items.length, filesystem: dedupedFsItems.length },
    };

    if (jsonMode) {
      output(result, true);
    } else {
      // Phase 3: Enhanced display with title column
      const displayItems = limited.map(item => {
        let title = item.fileName || '';
        if (!title && item.metadata) {
          try {
            title = JSON.parse(item.metadata).title || '';
          } catch { /* ignore */ }
        }
        return { ...item, title };
      });

      outputTable(
        displayItems,
        ['type', 'source', 'title', 'processed', 'createdAt'],
        false
      );
      if (merged.length > limited.length) {
        process.stdout.write(`\n(showing ${limited.length} of ${merged.length} — use --limit to see more)\n`);
      }
    }
  } finally {
    db.close();
  }
}

function handleListContacts(flags, jsonMode) {
  const limit = flags.limit ? parseInt(String(flags.limit), 10) : undefined;
  const db = openDb(true);
  try {
    const result = listContacts(db, { limit });
    if (jsonMode) {
      output(result, true);
    } else if (result.contacts.length === 0) {
      process.stdout.write('No contacts.\n');
    } else {
      outputTable(result.contacts, ['name', 'type', 'email', 'relationship'], false);
    }
  } finally {
    db.close();
  }
}

// ---------------------------------------------------------------------------
// Entity Handlers
// ---------------------------------------------------------------------------

function handleCreateEntity(flags, jsonMode) {
  const type = typeof flags.type === 'string' ? flags.type : null;
  const name = typeof flags.name === 'string' ? flags.name : null;

  if (!type || !name) {
    exitWithUsage(
      'para create-entity',
      'orion para create-entity --type project|area|resource --name "..." [--kind software|writing|business|learning|creative|event|research|general] [--metadata \'{"key":"val"}\'] [--template minimal|full] [--json]',
      jsonMode
    );
  }

  let metadata;
  if (typeof flags.metadata === 'string') {
    try {
      metadata = JSON.parse(flags.metadata);
    } catch {
      exitWithError('Invalid --metadata JSON', jsonMode);
    }
  }

  // Parse --kind flag and merge into metadata
  const kind = typeof flags.kind === 'string' ? flags.kind : undefined;
  if (kind) {
    const validKinds = ['software', 'writing', 'business', 'learning', 'creative', 'event', 'research', 'general'];
    if (!validKinds.includes(kind)) {
      exitWithError(`Invalid --kind value: ${kind}. Must be one of: ${validKinds.join(', ')}`, jsonMode);
    }
    metadata = { ...(metadata || {}), kind };
  }

  const template = typeof flags.template === 'string' ? flags.template : undefined;
  const { vaultRoot } = getConfig();

  const db = openDb(false);
  try {
    const result = createEntity(db, { type, name, metadata, template, vaultRoot });
    enqueueCliVaultIndexChange(vaultRoot, result.path, { kind: 'entity_created', entityEvent: true });
    if (jsonMode) {
      output(result, true);
    } else {
      process.stdout.write(`Created ${type}: ${result.name} (${result.slug}) → ${result.path}\n`);
    }
  } finally {
    db.close();
  }
}

function handleUpdateEntity(positional, flags, jsonMode) {
  const slug = positional[0];
  if (!slug) {
    exitWithUsage(
      'para update-entity',
      'orion para update-entity <slug> [--name X] [--status X] [--description X] [--priority X] [--json]',
      jsonMode
    );
  }

  // Build changes object: --changes '{"key":"val"}' takes precedence, else individual flags
  let changes = {};
  if (typeof flags.changes === 'string') {
    try {
      changes = JSON.parse(flags.changes);
    } catch {
      exitWithError('Invalid JSON for --changes flag', jsonMode);
    }
  } else {
    const skipKeys = new Set(['json', 'help', 'changes']);
    for (const [key, val] of Object.entries(flags)) {
      if (skipKeys.has(key) || typeof val === 'boolean') continue;
      // Convert kebab-case flag names to camelCase
      const camelKey = key.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      changes[camelKey] = val;
    }
  }

  // Validate --kind if present
  if (changes.kind) {
    const validKinds = ['software', 'writing', 'business', 'learning', 'creative', 'event', 'research', 'general'];
    if (!validKinds.includes(changes.kind)) {
      exitWithError(`Invalid --kind value: ${changes.kind}. Must be one of: ${validKinds.join(', ')}`, jsonMode);
    }
  }

  if (Object.keys(changes).length === 0) {
    exitWithError('No fields to update. Provide --changes \'{"key":"val"}\' or individual --field flags.', jsonMode);
  }

  const { vaultRoot } = getConfig();
  const db = openDb(false);
  try {
    const result = updateEntity(db, slug, changes, vaultRoot);
    enqueueCliVaultIndexChange(vaultRoot, result.path, { kind: 'frontmatter_updated', frontmatterChanged: true });
    if (jsonMode) {
      output(result, true);
    } else {
      process.stdout.write(`Updated entity: ${result.slug}\n`);
    }
  } finally {
    db.close();
  }
}

function handleArchiveEntity(positional, flags, jsonMode) {
  const slug = positional[0];
  if (!slug) {
    exitWithUsage(
      'para archive-entity',
      'orion para archive-entity <slug> [--tasks archive|move:<projectId>] [--json]',
      jsonMode
    );
  }

  // Open-tasks seam: --tasks archive | --tasks move:<projectId>. Omitted while
  // the project has open tasks → archiveEntity throws with the list (ask the
  // user, then retry with a decision).
  let openTaskAction;
  let moveToProjectId;
  if (typeof flags.tasks === 'string' && flags.tasks.length > 0) {
    if (flags.tasks === 'archive') {
      openTaskAction = 'archive';
    } else if (flags.tasks.startsWith('move:')) {
      openTaskAction = 'move';
      moveToProjectId = flags.tasks.slice('move:'.length);
    } else {
      exitWithUsage(
        'para archive-entity',
        "invalid --tasks value (allowed: 'archive' or 'move:<projectId>')",
        jsonMode
      );
    }
  }

  const { vaultRoot } = getConfig();
  const db = openDb(false);
  try {
    const result = archiveEntity(db, slug, vaultRoot, { openTaskAction, moveToProjectId });
    enqueueCliVaultIndexChange(vaultRoot, result.archivedFromPath, { kind: 'entity_archived', entityEvent: true });
    enqueueCliVaultIndexChange(vaultRoot, result.newPath, { kind: 'entity_archived', entityEvent: true });
    if (jsonMode) {
      output(result, true);
    } else {
      process.stdout.write(`Archived: ${result.slug} (from ${result.archivedFrom}/) → Archive/\n`);
    }
  } finally {
    db.close();
  }
}

/**
 * RC3 Step 4 — reconcile archived entities. DRY-RUN by default (prints a plan +
 * writes a JSON report under `<vault>/Archive/`); pass `--apply` to execute.
 * Relocates non-canonical archived dirs to `Archive/<Category>/<YYYY-MM>/<slug>`
 * and repairs stale DB rows (`status='archived'` + `path`).
 */
function handleReconcileArchive(flags, jsonMode) {
  const { vaultRoot } = getConfig();
  const apply = flags.apply === true || flags.apply === 'true';
  const db = openDb(false);
  try {
    const result = runReconcile({ db, vaultRoot, apply });
    if (jsonMode) {
      output(result, true);
      return;
    }
    const { plan } = result;
    if (result.dryRun) {
      process.stdout.write(
        `DRY-RUN — ${plan.actions.length} action(s), ${plan.skipped} already-canonical, ` +
          `${plan.warnings.length} warning(s).\n`
      );
      for (const a of plan.actions) {
        const bits = [];
        if (a.move) bits.push(`move → ${a.move.to}`);
        if (a.dbUpdate) bits.push(`db: ${a.dbUpdate.fromStatus}→archived`);
        if (a.manifestFix) bits.push('manifest: archived_from');
        process.stdout.write(`  • ${a.slug} [${a.category}] — ${bits.join(', ')}\n`);
      }
      for (const w of plan.warnings) process.stdout.write(`  ⚠ ${w}\n`);
      if (result.reportPath) process.stdout.write(`\nReport: ${result.reportPath}\n`);
      process.stdout.write(`\nRe-run with --apply to execute.\n`);
    } else {
      process.stdout.write(
        `Applied ${result.applied.length}/${plan.actions.length} action(s); ` +
          `${result.errors.length} error(s).\n`
      );
      for (const e of result.errors) process.stdout.write(`  ✗ ${e.slug}: ${e.error}\n`);
    }
  } finally {
    db.close();
  }
}

// ---------------------------------------------------------------------------
// Task Handlers
// ---------------------------------------------------------------------------

function handleCreateTask(flags, jsonMode) {
  const title = typeof flags.title === 'string' ? flags.title : null;
  let entityPath = typeof flags['entity-path'] === 'string' ? flags['entity-path'] : null;

  // --auto-project: resolve entity path from session context or DB
  if (!entityPath && flags['auto-project']) {
    const config = getConfig();

    if (config.activeProjectDir) {
      // Strategy A: session is scoped to a project — use directly
      entityPath = config.activeProjectDir;
    } else {
      // Strategy B: ad-hoc session — find single unambiguous active project
      const lookupDb = openDb(true);
      try {
        const { entities } = listEntities(lookupDb, { type: 'project', status: 'active' });
        if (entities.length === 1) {
          entityPath = entities[0].path;
        } else {
          exitWithError(
            entities.length === 0
              ? '--auto-project: no active projects found. Use --entity-path explicitly.'
              : `--auto-project: ${entities.length} active projects — ambiguous. Use --entity-path explicitly.`,
            jsonMode
          );
        }
      } finally { lookupDb.close(); }
    }
  }

  if (!title || !entityPath) {
    exitWithUsage(
      'para create-task',
      'orion para create-task --title "..." (--entity-path /path | --auto-project) [--priority X] [--json]',
      jsonMode
    );
  }

  // Parse tags: can be a string (single tag) or array (multi-value)
  let tags;
  if (flags.tags) {
    tags = Array.isArray(flags.tags) ? flags.tags : [flags.tags];
  }

  const opts = {
    title,
    entityPath,
    priority: typeof flags.priority === 'string' ? flags.priority : undefined,
    status: typeof flags.status === 'string' ? flags.status : undefined,
    assignee: typeof flags.assignee === 'string' ? flags.assignee : undefined,
    dueDate: typeof flags['due-date'] === 'string' ? flags['due-date'] : undefined,
    doDate: typeof flags['do-date'] === 'string' ? flags['do-date'] : undefined,
    notes: typeof flags.notes === 'string' ? flags.notes : undefined,
    tags,
    parentId: typeof flags['parent-id'] === 'string' ? flags['parent-id'] : undefined,
    url: typeof flags.url === 'string' ? flags.url : undefined,
    estimateMinutes: flags.estimate ? parseInt(flags.estimate, 10) : undefined,
    sessionId: typeof flags['session-id'] === 'string' ? flags['session-id'] : undefined,
  };

  const db = openDb(false); // read-write
  try {
    const task = createTask(db, opts);
    if (jsonMode) {
      output(task, true);
    } else {
      process.stdout.write(`Created task: ${task.id} — ${task.title}\n`);
    }
  } finally {
    db.close();
  }
}

function handleUpdateTask(positional, flags, jsonMode) {
  const taskId = positional[0] ?? flags['task-id'];
  if (!taskId) {
    exitWithUsage(
      'para update-task',
      'orion para update-task <taskId> [--title X] [--status X] [--priority X] [--json]',
      jsonMode
    );
  }

  // Build changes object from flags
  const changes = {};
  if (typeof flags.title === 'string') changes.title = flags.title;
  if (typeof flags.status === 'string') changes.status = flags.status;
  if (typeof flags.priority === 'string') changes.priority = flags.priority;
  if (typeof flags['due-date'] === 'string') changes.dueDate = flags['due-date'];
  if (typeof flags['do-date'] === 'string') changes.doDate = flags['do-date'];
  if (typeof flags.notes === 'string') changes.notes = flags.notes;
  if (typeof flags.assignee === 'string') changes.assignee = flags.assignee;
  if (typeof flags['blocked-by'] === 'string') changes.blockedBy = flags['blocked-by'];
  if (typeof flags.url === 'string') changes.url = flags.url;
  if (typeof flags['session-id'] === 'string') changes.sessionId = flags['session-id'];
  if (flags.tags) {
    changes.tags = Array.isArray(flags.tags) ? flags.tags : [flags.tags];
  }

  if (Object.keys(changes).length === 0) {
    exitWithError('No fields to update. Provide at least one --field value.', jsonMode);
  }

  const db = openDb(false);
  try {
    const task = updateTask(db, taskId, changes);
    if (jsonMode) {
      output(task, true);
    } else {
      process.stdout.write(`Updated task: ${task.id} — ${task.title}\n`);
    }
  } finally {
    db.close();
  }
}

function handleCompleteTask(positional, flags, jsonMode) {
  const taskId = positional[0] ?? flags['task-id'];
  if (!taskId) {
    exitWithUsage(
      'para complete-task',
      'orion para complete-task <taskId> [--completed-by X] [--json]',
      jsonMode
    );
  }

  const completedBy = typeof flags['completed-by'] === 'string' ? flags['completed-by'] : 'user';

  const db = openDb(false);
  try {
    const task = completeTask(db, taskId, completedBy);
    if (jsonMode) {
      output(task, true);
    } else {
      process.stdout.write(`Completed task: ${task.id} — ${task.title}\n`);
    }
  } finally {
    db.close();
  }
}

function handleDeleteTask(positional, flags, jsonMode) {
  const taskId = positional[0] ?? flags['task-id'];
  if (!taskId) {
    exitWithUsage(
      'para delete-task',
      'orion para delete-task <taskId> [--json]',
      jsonMode
    );
  }

  const db = openDb(false);
  try {
    const result = deleteTask(db, taskId);
    if (jsonMode) {
      output(result, true);
    } else {
      process.stdout.write(`Deleted task: ${result.id} — ${result.title}\n`);
    }
  } finally {
    db.close();
  }
}

function handleAddNote(positional, flags, jsonMode) {
  const taskId = positional[0] ?? flags['task-id'];
  const message = typeof flags.message === 'string' ? flags.message : null;

  if (!taskId || !message) {
    exitWithUsage(
      'para add-note',
      'orion para add-note <taskId> --message "..." [--by X] [--json]',
      jsonMode
    );
  }

  const by = typeof flags.by === 'string' ? flags.by : 'user';

  const db = openDb(false);
  try {
    const result = addNote(db, taskId, message, by);
    if (jsonMode) {
      output(result, true);
    } else {
      process.stdout.write(`Note added to ${result.id}: "${message}"\n`);
    }
  } finally {
    db.close();
  }
}

function handleAddActivity(positional, flags, jsonMode) {
  const taskId = positional[0] ?? flags['task-id'];
  const action = typeof flags.action === 'string' ? flags.action : null;

  if (!taskId || !action) {
    exitWithUsage(
      'para add-activity',
      'orion para add-activity <taskId> --action context|solution|... [--by X] [--detail \'{...}\'] [--json]',
      jsonMode
    );
  }

  const by = typeof flags.by === 'string' ? flags.by : 'orion';

  // Parse detail: can be JSON string or plain text
  let detail = null;
  if (typeof flags.detail === 'string') {
    try {
      detail = JSON.parse(flags.detail);
    } catch {
      detail = flags.detail; // Use as plain string if not valid JSON
    }
  }

  const db = openDb(false);
  try {
    const result = addActivity(db, taskId, action, by, detail);
    if (jsonMode) {
      output(result, true);
    } else {
      process.stdout.write(`Activity '${action}' added to ${result.id}\n`);
    }
  } finally {
    db.close();
  }
}

function handleTaskStatus(positional, flags, jsonMode) {
  const taskId = positional[0] ?? flags['task-id'];
  if (!taskId) {
    exitWithUsage(
      'para task-status',
      'orion para task-status <taskId> [--json]',
      jsonMode
    );
  }

  const db = openDb(true); // Read-only — task-status is a read operation
  try {
    const result = getTaskStatus(db, taskId);
    if (jsonMode) {
      output(result, true);
    } else {
      // Human-readable summary
      const t = result.task;
      process.stdout.write(`Task: ${t.id} — ${t.title}\n`);
      process.stdout.write(`Status: ${t.status} | Priority: ${t.priority} | Stage: ${result.pipeline_stage}\n`);
      if (t.assignee) process.stdout.write(`Assignee: ${t.assignee}\n`);
      if (t.dueDate) process.stdout.write(`Due: ${t.dueDate}\n`);
      if (result.context) process.stdout.write(`Context: ${typeof result.context === 'object' ? JSON.stringify(result.context) : result.context}\n`);
      if (result.solution) process.stdout.write(`Solution: ${typeof result.solution === 'object' ? JSON.stringify(result.solution) : result.solution}\n`);
      if (result.progress.length > 0) process.stdout.write(`Progress entries: ${result.progress.length}\n`);
      if (result.review) process.stdout.write(`Review: ${typeof result.review === 'object' ? JSON.stringify(result.review) : result.review}\n`);
      if (result.subtasks.length > 0) {
        process.stdout.write(`Subtasks (${result.subtasks.length}):\n`);
        for (const st of result.subtasks) {
          process.stdout.write(`  ${st.id} [${st.status}] ${st.title}\n`);
        }
      }
    }
  } finally {
    db.close();
  }
}

// ---------------------------------------------------------------------------
// Solution Lifecycle Handlers
// ---------------------------------------------------------------------------

function handleAddSolution(positional, flags, jsonMode) {
  const taskId = positional[0] ?? flags['task-id'];
  if (!taskId) {
    exitWithUsage(
      'para add-solution',
      "orion para add-solution <taskId> --detail '{...}' [--by X] [--json]",
      jsonMode
    );
  }

  const detailRaw = flags.detail;
  if (!detailRaw) {
    exitWithError('--detail is required for add-solution', jsonMode);
  }

  let detail;
  try {
    detail = JSON.parse(detailRaw);
  } catch {
    detail = detailRaw; // treat as plain string
  }

  const by = flags.by || 'orion';
  const db = openDb(false); // read-write — addSolution writes to activity + DB
  try {
    const result = addSolution(db, taskId, detail, by);
    output(result, jsonMode);
  } finally {
    db.close();
  }
}

function handleListSolutions(positional, flags, jsonMode) {
  const taskId = positional[0] ?? flags['task-id'];
  if (!taskId) {
    exitWithUsage(
      'para list-solutions',
      'orion para list-solutions <taskId> [--json]',
      jsonMode
    );
  }

  const db = openDb(true); // read-only
  try {
    const result = listSolutions(db, taskId);
    if (jsonMode) {
      output(result, true);
    } else {
      process.stdout.write(`Solutions for ${taskId} (${result.count}):\n`);
      if (result.boundSolutionId) {
        process.stdout.write(`Bound: ${result.boundSolutionId}\n`);
      }
      for (const s of result.solutions) {
        const bound = s.isBound ? ' [BOUND]' : '';
        const detail = typeof s.detail === 'object' ? JSON.stringify(s.detail) : s.detail;
        process.stdout.write(`  ${s.id}${bound} by ${s.by} at ${s.at}: ${detail}\n`);
      }
    }
  } finally {
    db.close();
  }
}

function handleBindSolution(positional, flags, jsonMode) {
  const taskId = positional[0] ?? flags['task-id'];
  if (!taskId) {
    exitWithUsage(
      'para bind-solution',
      'orion para bind-solution <taskId> <solutionId> [--json]',
      jsonMode
    );
  }

  const solutionId = positional[1] || flags['solution-id'];
  if (!solutionId) {
    exitWithError('solutionId is required: orion para bind-solution <taskId> <solutionId>', jsonMode);
  }

  const db = openDb(false); // read-write — bindSolution updates bound_solution_id + status
  try {
    const result = bindSolution(db, taskId, solutionId);
    output(result, jsonMode);
  } finally {
    db.close();
  }
}

function handleTaskSolution(positional, flags, jsonMode) {
  const taskId = positional[0] ?? flags['task-id'];
  if (!taskId) {
    exitWithUsage(
      'para task-solution',
      'orion para task-solution <taskId> [--json]',
      jsonMode
    );
  }

  const db = openDb(true); // read-only
  try {
    const result = getTaskSolution(db, taskId);
    if (jsonMode) {
      output(result, true);
    } else {
      if (result.solutionId) {
        process.stdout.write(`Bound solution: ${result.solutionId}\n`);
        if (result.boundAt) process.stdout.write(`Bound at: ${result.boundAt}\n`);
        const detail = typeof result.solution === 'object' ? JSON.stringify(result.solution) : result.solution;
        process.stdout.write(`Detail: ${detail}\n`);
      } else {
        process.stdout.write(`No solution bound for task ${taskId}\n`);
      }
    }
  } finally {
    db.close();
  }
}

// ---------------------------------------------------------------------------
// Inbox & Link Handlers
// ---------------------------------------------------------------------------

function handleAddToInbox(flags, jsonMode) {
  const type = typeof flags.type === 'string' ? flags.type : null;
  const content = typeof flags.content === 'string' ? flags.content : null;

  if (!type || !content) {
    exitWithUsage(
      'para add-to-inbox',
      'orion para add-to-inbox --type task|note|idea|reference|capture --content "..." [--title X] [--source X] [--priority-score N] [--json]',
      jsonMode
    );
  }

  const { vaultRoot } = getConfig();

  const opts = {
    vaultRoot,
    type,
    content,
    title: typeof flags.title === 'string' ? flags.title : undefined,
    source: typeof flags.source === 'string' ? flags.source : undefined,
    priorityScore: flags['priority-score'] ? parseInt(flags['priority-score'], 10) : undefined,
  };

  const db = openDb(false);
  try {
    const result = addToInbox(db, opts);
    if (jsonMode) {
      output(result, true);
    } else {
      process.stdout.write(`Added to inbox: ${result.id} (${result.type}) → ${result.filename}\n`);
    }
  } finally {
    db.close();
  }
}

function handleProcessInbox(positional, flags, jsonMode) {
  const itemId = positional[0];
  if (!itemId) {
    exitWithUsage(
      'para process-inbox',
      'orion para process-inbox <itemId> [--target-entity-slug X] [--json]',
      jsonMode
    );
  }

  const { vaultRoot } = getConfig();

  const opts = {
    vaultRoot,
    itemId,
    targetEntitySlug: typeof flags['target-entity-slug'] === 'string' ? flags['target-entity-slug'] : undefined,
  };

  const db = openDb(false);
  try {
    const result = processInboxItem(db, opts);
    if (jsonMode) {
      output(result, true);
    } else {
      let msg = `Processed inbox item: ${result.id}`;
      if (result.filedTo) msg += ` → filed to ${result.filedTo}`;
      process.stdout.write(msg + '\n');
    }
  } finally {
    db.close();
  }
}

function handleLinkEntities(flags, jsonMode) {
  const fromId = typeof flags['from-id'] === 'string' ? flags['from-id'] : null;
  const toId = typeof flags['to-id'] === 'string' ? flags['to-id'] : null;

  if (!fromId || !toId) {
    exitWithUsage(
      'para link-entities',
      'orion para link-entities --from-id X --to-id Y [--relationship X] [--json]',
      jsonMode
    );
  }

  const opts = {
    fromId,
    toId,
    relationship: typeof flags.relationship === 'string' ? flags.relationship : undefined,
  };

  const db = openDb(false);
  try {
    const result = linkEntities(db, opts);
    if (jsonMode) {
      output(result, true);
    } else {
      process.stdout.write(`Linked ${result.fromId} ↔ ${result.toId} (${result.relationship}, ${result.linkType})\n`);
    }
  } finally {
    db.close();
  }
}

// ---------------------------------------------------------------------------
// Capture & Context Handlers
// ---------------------------------------------------------------------------

function handleCaptureDecision(flags, jsonMode) {
  const topic = typeof flags.topic === 'string' ? flags.topic : null;
  const content = typeof flags.content === 'string' ? flags.content : null;

  if (!topic || !content) {
    exitWithUsage(
      'para capture-decision',
      'orion para capture-decision --topic "..." --content "..." [--context "..."] [--json]',
      jsonMode
    );
  }

  const context = typeof flags.context === 'string' ? flags.context : undefined;
  const { vaultRoot } = getConfig();

  const result = captureDecision({ vaultRoot, topic, content, context });
  enqueueCliVaultIndexChange(vaultRoot, result.path, { kind: 'file_added' });
  if (jsonMode) {
    output(result, true);
  } else {
    process.stdout.write(`Decision captured: ${result.filename}\n`);
  }
}

async function handleCaptureResource(flags, jsonMode) {
  const url = typeof flags.url === 'string' ? flags.url : null;
  if (!url) {
    exitWithUsage(
      'para capture-resource',
      'orion para capture-resource --url <url> [--type bookmark|paper|transcript|note|collection] [--tags a,b] [--title "..."] [--json]',
      jsonMode
    );
  }

  const type = typeof flags.type === 'string' ? flags.type : undefined;
  const tags = typeof flags.tags === 'string' ? flags.tags : undefined;
  const title = typeof flags.title === 'string' ? flags.title : undefined;
  const { vaultRoot } = getConfig();

  try {
    const result = await captureResource({ vaultRoot, url, type, tags, title });
    if (!result.deduped) enqueueCliVaultIndexChange(vaultRoot, result.path, { kind: 'file_added' });
    if (jsonMode) {
      output(result, true);
    } else if (result.deduped) {
      process.stdout.write(`Already captured (dedup by ${result.reason}): ${result.path}\n`);
    } else {
      process.stdout.write(`Captured ${result.resourceType}: ${result.title} → ${result.path}\n`);
    }
  } catch (err) {
    exitWithError(err instanceof Error ? err.message : String(err), jsonMode);
  }
}

function handleDistillResource(flags, jsonMode) {
  const path = typeof flags.path === 'string' ? flags.path : null;
  const summary = typeof flags.summary === 'string' ? flags.summary : null;
  if (!path || !summary) {
    exitWithUsage(
      'para distill-resource',
      'orion para distill-resource --path <Resources/...file> --summary "..." [--key-points "a|b|c"] [--tags x,y] [--json]',
      jsonMode
    );
  }

  const keyPoints = typeof flags['key-points'] === 'string' ? flags['key-points'] : undefined;
  const tags = typeof flags.tags === 'string' ? flags.tags : undefined;
  const { vaultRoot } = getConfig();

  try {
    const result = distillResource({ vaultRoot, path, summary, keyPoints, tags });
    enqueueCliVaultIndexChange(vaultRoot, result.path, { kind: 'file_updated', frontmatterChanged: true });
    if (jsonMode) {
      output(result, true);
    } else {
      process.stdout.write(`Distilled: ${result.path} (${result.keyPointCount} key point(s))\n`);
    }
  } catch (err) {
    exitWithError(err instanceof Error ? err.message : String(err), jsonMode);
  }
}

function handleCaptureContact(flags, jsonMode) {
  const name = typeof flags.name === 'string' ? flags.name : null;
  const detailsRaw = typeof flags.details === 'string' ? flags.details : null;

  if (!name) {
    exitWithUsage(
      'para capture-contact',
      "orion para capture-contact --name \"...\" --details '{\"email\":\"...\"}' [--json]",
      jsonMode
    );
  }

  let details = {};
  if (detailsRaw) {
    try {
      details = JSON.parse(detailsRaw);
    } catch {
      exitWithError('Invalid --details JSON', jsonMode);
    }
  }

  const { vaultRoot } = getConfig();
  const db = openDb(false);
  try {
    const result = captureContact(db, { vaultRoot, name, details });
    enqueueCliVaultIndexChange(vaultRoot, result.path, { kind: result.action === 'created' ? 'file_added' : 'file_updated' });
    if (jsonMode) {
      output(result, true);
    } else {
      process.stdout.write(`Contact ${result.action}: ${result.slug} → ${result.path}\n`);
    }
  } finally {
    db.close();
  }
}

function handleLearnPreference(flags, jsonMode) {
  const key = typeof flags.key === 'string' ? flags.key : null;
  const value = typeof flags.value === 'string' ? flags.value : null;

  if (!key || !value) {
    exitWithUsage(
      'para learn-preference',
      'orion para learn-preference --key "..." --value "..." [--context "..."] [--json]',
      jsonMode
    );
  }

  const context = typeof flags.context === 'string' ? flags.context : undefined;
  const { vaultRoot } = getConfig();

  const db = openDb(false);
  try {
    const result = learnPreference(db, { vaultRoot, key, value, context });
    enqueueCliVaultIndexChange(vaultRoot, result.path, { kind: 'file_updated' });
    if (jsonMode) {
      output(result, true);
    } else {
      process.stdout.write(`Preference learned: ${result.key} = ${result.value}\n`);
    }
  } finally {
    db.close();
  }
}

function handleUpdateContext(flags, jsonMode) {
  const entitySlug = typeof flags['entity-slug'] === 'string' ? flags['entity-slug'] : null;
  const learnings = typeof flags.learnings === 'string' ? flags.learnings : null;

  if (!entitySlug || !learnings) {
    exitWithUsage(
      'para update-context',
      'orion para update-context --entity-slug X --learnings "..." [--json]',
      jsonMode
    );
  }

  const { vaultRoot } = getConfig();

  const result = updateContext({ vaultRoot, entitySlug, learnings });
  enqueueCliVaultIndexChange(vaultRoot, result.path, { kind: 'file_updated' });
  if (jsonMode) {
    output(result, true);
  } else {
    process.stdout.write(`Context updated for: ${result.entitySlug} → ${result.path}\n`);
  }
}

function handleFileToEntity(flags, jsonMode) {
  const entitySlug = typeof flags['entity-slug'] === 'string' ? flags['entity-slug'] : null;
  const filename = typeof flags.filename === 'string' ? flags.filename : null;
  const content = typeof flags.content === 'string' ? flags.content : null;

  if (!entitySlug || !filename || !content) {
    exitWithUsage(
      'para file-to-entity',
      'orion para file-to-entity --entity-slug X --filename "path/file.md" --content "..." [--json]',
      jsonMode
    );
  }

  const { vaultRoot } = getConfig();

  const result = fileToEntity({ vaultRoot, entitySlug, filename, content });
  enqueueCliVaultIndexChange(vaultRoot, result.path, { kind: 'file_added' });
  if (jsonMode) {
    output(result, true);
  } else {
    process.stdout.write(`File written: ${result.path}\n`);
  }
}
