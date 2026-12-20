CREATE TABLE IF NOT EXISTS toolkit_safety_policy (
  toolkit TEXT PRIMARY KEY NOT NULL,
  policy TEXT NOT NULL DEFAULT 'full_access',
  updated_at TEXT NOT NULL
);
