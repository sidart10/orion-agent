-- Rollback: Remove seeded skill commands, recreate table with old CHECK
DELETE FROM slash_commands WHERE name IN (
  '/brief', '/plan', '/delegate', '/discovery', '/superdesign',
  '/recall', '/remember', '/continuity', '/handoff', '/resume',
  '/help', '/inbox', '/inbox-process', '/overview', '/tour'
);
DELETE FROM schema_migrations WHERE version = 21;
