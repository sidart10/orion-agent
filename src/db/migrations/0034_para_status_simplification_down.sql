-- Rollback: revert to old vocabulary. 'todo' is ambiguous (maps to registered+planned),
-- so we pick 'registered' as canonical for rollback. Activity log preserves detail.
UPDATE para_tasks SET status = 'completed' WHERE status = 'done';
UPDATE para_tasks SET status = 'executing' WHERE status = 'in_progress';
UPDATE para_tasks SET status = 'registered' WHERE status = 'todo';
-- 'blocked' -> 'paused' (the less-destructive original; 'failed' is lossy to recover)
UPDATE para_tasks SET status = 'paused' WHERE status = 'blocked';
