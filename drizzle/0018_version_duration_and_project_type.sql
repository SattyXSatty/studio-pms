-- 0018_version_duration_and_project_type.sql
-- Store real probed media duration on versions (never default to 15s)
-- and track project_type ('video' | 'stills' | '3d') on projects for type-specific deliverables & brief checklists.

ALTER TABLE versions
  ADD COLUMN IF NOT EXISTS duration_seconds DOUBLE PRECISION;

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS project_type TEXT NOT NULL DEFAULT 'video'
    CHECK (project_type IN ('video', 'stills', '3d'));
