-- Round 11 #1 & #4:
-- 1. Keep processing/failed versions out of version numbering until proxy_status = 'ready'
ALTER TABLE versions
  ALTER COLUMN number DROP NOT NULL;

-- 2. Track previous prospect code (e.g. PROS-2611-001) after conversion to XP-YYMM-NNN for redirects
ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS previous_code TEXT;

CREATE INDEX IF NOT EXISTS idx_projects_code ON projects(studio_id, code);
CREATE INDEX IF NOT EXISTS idx_projects_previous_code ON projects(studio_id, previous_code);
