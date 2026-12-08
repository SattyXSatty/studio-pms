-- 0008_m5_asset_pipeline_renditions.sql
-- M5: Explicit VersionAsset joins, rendition processing/retry jobs, version share/unshare tracking, and forced RLS.

ALTER TABLE versions
  ADD COLUMN IF NOT EXISTS shared_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS shared_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS unshared_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS unshared_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS superseded_by_version_id TEXT REFERENCES versions(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS version_assets (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version_id TEXT NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  file_asset_id TEXT NOT NULL REFERENCES file_assets(id) ON DELETE RESTRICT,
  ordinal INTEGER NOT NULL DEFAULT 1,
  source_fps NUMERIC(8,3),
  frame_count INTEGER,
  width INTEGER,
  height INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (version_id, ordinal)
);

CREATE TABLE IF NOT EXISTS rendition_jobs (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version_id TEXT NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  file_asset_id TEXT REFERENCES file_assets(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'processing', 'ready', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  output_storage_key TEXT,
  watermark_applied BOOLEAN NOT NULL DEFAULT false,
  idempotency_key TEXT UNIQUE,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_rendition_jobs_version ON rendition_jobs(version_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON version_assets, rendition_jobs TO pipeline_app;

-- Forced RLS on version_assets
ALTER TABLE version_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE version_assets FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS version_assets_select_policy ON version_assets;
CREATE POLICY version_assets_select_policy ON version_assets FOR SELECT
  USING (
    studio_id = app_studio_id() AND EXISTS (
      SELECT 1 FROM versions v
      JOIN projects p ON p.id = v.project_id
      WHERE v.id = version_assets.version_id
        AND app_can_see_project(p.id, p.stage)
        AND (v.visibility = 'shared' OR (app_side() = 'studio' AND app_studio_user_active()))
    )
  );
DROP POLICY IF EXISTS version_assets_insert_policy ON version_assets;
CREATE POLICY version_assets_insert_policy ON version_assets FOR INSERT
  WITH CHECK (studio_id = app_studio_id() AND app_side() = 'studio' AND app_studio_user_active());

-- Forced RLS on rendition_jobs (Studio only)
ALTER TABLE rendition_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE rendition_jobs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS rendition_jobs_select_policy ON rendition_jobs;
CREATE POLICY rendition_jobs_select_policy ON rendition_jobs FOR SELECT
  USING (
    studio_id = app_studio_id() AND app_side() = 'studio' AND app_studio_user_active() AND EXISTS (
      SELECT 1 FROM projects p WHERE p.id = rendition_jobs.project_id AND app_can_see_project(p.id, p.stage)
    )
  );
DROP POLICY IF EXISTS rendition_jobs_write_policy ON rendition_jobs;
CREATE POLICY rendition_jobs_write_policy ON rendition_jobs FOR INSERT
  WITH CHECK (studio_id = app_studio_id() AND app_side() = 'studio' AND app_studio_user_active());
DROP POLICY IF EXISTS rendition_jobs_update_policy ON rendition_jobs;
CREATE POLICY rendition_jobs_update_policy ON rendition_jobs FOR UPDATE
  USING (studio_id = app_studio_id() AND app_side() = 'studio' AND app_studio_user_active());
