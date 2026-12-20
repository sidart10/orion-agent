-- Migrate task statuses to simplified vocabulary
-- Old: registered, planned, queued, executing, paused, completed, failed
-- New: todo, queued, in_progress, done, blocked
UPDATE para_tasks SET status = 'todo' WHERE status = 'registered';
UPDATE para_tasks SET status = 'todo' WHERE status = 'planned';
UPDATE para_tasks SET status = 'in_progress' WHERE status = 'executing';
UPDATE para_tasks SET status = 'blocked' WHERE status IN ('paused', 'failed');
-- 'queued' stays as-is. Rename 'completed' -> 'done'.
UPDATE para_tasks SET status = 'done' WHERE status = 'completed';
