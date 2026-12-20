import { sql } from 'drizzle-orm';
import { check, sqliteTable, text, unique } from 'drizzle-orm/sqlite-core';

export type SessionLineageMode = 'fork' | 'merge';
export type SessionLineageOperationStatus = 'pending' | 'adopted';
export type SessionLineagePreparedAction = 'cloned' | 'seeded' | 'existing';
export type SessionLineagePreparedRuntimeKind = 'pi' | 'unknown';

/**
 * Durable request snapshot and adoption receipt for Pi fork/merge operations.
 *
 * Target IDs deliberately have no foreign keys: a pending operation must exist
 * before its target conversation and session rows. Source/canonical identities
 * are likewise retained as forensic text after source deletion. Executed 0062
 * SQL uses WITHOUT ROWID; operationId is the primary storage key and the
 * Drizzle model intentionally exposes no rowid column.
 */
export const sessionLineageOperations = sqliteTable(
  'session_lineage_operations',
  {
    operationId: text('operation_id').primaryKey(),
    targetSessionId: text('target_session_id').notNull(),
    targetConversationId: text('target_conversation_id').notNull(),
    mode: text('mode', { enum: ['fork', 'merge'] }).notNull(),
    canonicalParentSessionId: text('canonical_parent_session_id').notNull(),
    canonicalParentConversationId: text('canonical_parent_conversation_id').notNull(),
    orderedSourceConversationIdsJson: text('ordered_source_conversation_ids_json').notNull(),
    orderedSourceConversationIdsDigest: text(
      'ordered_source_conversation_ids_digest',
    ).notNull(),
    sourceSnapshotJson: text('source_snapshot_json').notNull(),
    boundedTranscriptJson: text('bounded_transcript_json').notNull(),
    targetCwd: text('target_cwd').notNull(),
    displayName: text('display_name').notNull(),
    requestSnapshotDigest: text('request_snapshot_digest').notNull(),
    status: text('status', { enum: ['pending', 'adopted'] })
      .notNull()
      .default('pending'),
    sidecarInputDigest: text('sidecar_input_digest'),
    preparedAction: text('prepared_action', {
      enum: ['cloned', 'seeded', 'existing'],
    }),
    preparedRuntimeKind: text('prepared_runtime_kind', {
      enum: ['pi', 'unknown'],
    }),
    preparedRuntimeSessionId: text('prepared_runtime_session_id'),
    createdAt: text('created_at')
      .notNull()
      .default(sql`(datetime('now'))`),
    adoptedAt: text('adopted_at'),
  },
  (table) => [
    unique('session_lineage_operations_target_conversation_id_unique').on(
      table.targetConversationId,
    ),
    check('session_lineage_operation_is_target_session', sql`
      ${table.operationId} = ${table.targetSessionId}
    `),
    check('session_lineage_nonempty_identity', sql`
      length(trim(${table.operationId})) > 0 AND
      length(trim(${table.targetSessionId})) > 0 AND
      length(trim(${table.targetConversationId})) > 0 AND
      length(trim(${table.canonicalParentSessionId})) > 0 AND
      length(trim(${table.canonicalParentConversationId})) > 0 AND
      length(trim(${table.targetCwd})) > 0 AND
      length(trim(${table.displayName})) > 0 AND
      length(trim(${table.createdAt})) > 0
    `),
    check('session_lineage_source_arrays', sql`
      json_valid(${table.orderedSourceConversationIdsJson}) AND
      json_type(${table.orderedSourceConversationIdsJson}) = 'array' AND
      json_array_length(${table.orderedSourceConversationIdsJson}) BETWEEN 1 AND 40 AND
      json_valid(${table.sourceSnapshotJson}) AND
      json_type(${table.sourceSnapshotJson}) = 'array' AND
      json_array_length(${table.sourceSnapshotJson}) =
        json_array_length(${table.orderedSourceConversationIdsJson}) AND
      json_valid(${table.boundedTranscriptJson}) AND
      json_type(${table.boundedTranscriptJson}) = 'array' AND
      json_array_length(${table.boundedTranscriptJson}) <= 40
    `),
    check('session_lineage_mode_source_count', sql`
      (${table.mode} = 'fork' AND
        json_array_length(${table.orderedSourceConversationIdsJson}) = 1) OR
      (${table.mode} = 'merge' AND
        json_array_length(${table.orderedSourceConversationIdsJson}) >= 1)
    `),
    check('session_lineage_request_digests', sql`
      length(${table.orderedSourceConversationIdsDigest}) = 64 AND
      ${table.orderedSourceConversationIdsDigest} NOT GLOB '*[^0-9a-f]*' AND
      length(${table.requestSnapshotDigest}) = 64 AND
      ${table.requestSnapshotDigest} NOT GLOB '*[^0-9a-f]*'
    `),
    check('session_lineage_status_result_pairing', sql`
      ${table.status} = 'pending' AND
      ${table.sidecarInputDigest} IS NULL AND
      ${table.preparedAction} IS NULL AND
      ${table.preparedRuntimeKind} IS NULL AND
      ${table.preparedRuntimeSessionId} IS NULL AND
      ${table.adoptedAt} IS NULL
      OR
      ${table.status} = 'adopted' AND
      ${table.sidecarInputDigest} IS NOT NULL AND
      length(${table.sidecarInputDigest}) = 64 AND
      ${table.sidecarInputDigest} NOT GLOB '*[^0-9a-f]*' AND
      ${table.preparedAction} IS NOT NULL AND
      ${table.preparedAction} IN ('cloned', 'seeded', 'existing') AND
      ${table.preparedRuntimeKind} IS NOT NULL AND
      ${table.preparedRuntimeKind} IN ('pi', 'unknown') AND
      ${table.adoptedAt} IS NOT NULL AND
      length(trim(${table.adoptedAt})) > 0 AND
      (
        ${table.preparedAction} = 'cloned' AND
        ${table.preparedRuntimeKind} = 'pi' AND
        ${table.preparedRuntimeSessionId} IS NOT NULL AND
        length(trim(${table.preparedRuntimeSessionId})) > 0
        OR
        ${table.preparedAction} = 'seeded' AND
        ${table.preparedRuntimeKind} = 'unknown' AND
        ${table.preparedRuntimeSessionId} IS NULL
        OR
        ${table.preparedAction} = 'existing' AND
        (
          ${table.preparedRuntimeKind} = 'pi' AND
          ${table.preparedRuntimeSessionId} IS NOT NULL AND
          length(trim(${table.preparedRuntimeSessionId})) > 0
          OR
          ${table.preparedRuntimeKind} = 'unknown' AND
          ${table.preparedRuntimeSessionId} IS NULL
        )
      )
    `),
  ],
);

export type SessionLineageOperation = typeof sessionLineageOperations.$inferSelect;
export type NewSessionLineageOperation = typeof sessionLineageOperations.$inferInsert;
