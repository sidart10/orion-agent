-- Add external_path support for projects linked to folders outside ~/Orion/
ALTER TABLE para_projects ADD COLUMN external_path TEXT;
ALTER TABLE para_projects ADD COLUMN external_type TEXT;
