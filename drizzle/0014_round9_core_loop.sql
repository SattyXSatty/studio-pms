-- Round 9 Core Loop Migration:
-- 1. Track version uploader and creative approval timestamps/actor
-- 2. Add per-file visibility ('client' | 'studio'), category, and uploader on file_assets with strict RLS
-- 3. Support comment replies (parent_comment_id) and studio resolution metadata on comments

ALTER TABLE versions
  ADD COLUMN IF NOT EXISTS uploaded_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS approved_by TEXT REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE file_assets
  ADD COLUMN IF NOT EXISTS visibility TEXT NOT NULL DEFAULT 'client' CHECK (visibility IN ('client', 'studio')),
  ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'brief',
  ADD COLUMN IF NOT EXISTS uploaded_by TEXT REFERENCES users(id) ON DELETE SET NULL;

UPDATE file_assets SET visibility = 'studio' WHERE section IN ('commercial', 'wip');

DROP POLICY IF EXISTS file_assets_select_policy ON file_assets;
DROP POLICY IF EXISTS file_assets_insert_policy ON file_assets;

CREATE POLICY file_assets_select_policy ON file_assets
  FOR SELECT
  USING (
    studio_id = app_studio_id()
    AND EXISTS (
      SELECT 1 FROM projects p
      WHERE p.id = file_assets.project_id
        AND app_can_see_project(p.id, p.stage)
    )
    AND CASE
      WHEN app_side() = 'client' THEN
        file_assets.visibility = 'client'
        AND file_assets.section <> 'commercial'
      ELSE
        (file_assets.section <> 'commercial' OR (app_studio_user_active() AND (app_has_role('admin') OR app_has_role('sales'))))
    END
  );

CREATE POLICY file_assets_insert_policy ON file_assets
  FOR INSERT
  WITH CHECK (
    studio_id = app_studio_id()
    AND EXISTS (
      SELECT 1 FROM projects p
      WHERE p.id = file_assets.project_id
        AND app_can_see_project(p.id, p.stage)
    )
    AND CASE
      WHEN app_side() = 'client' THEN
        file_assets.visibility = 'client'
        AND file_assets.section = 'brief'
        AND app_is_active_member(file_assets.project_id)
      ELSE
        app_studio_user_active()
        AND (file_assets.section <> 'commercial' OR app_has_role('admin') OR app_has_role('sales'))
    END
  );

ALTER TABLE comments
  ADD COLUMN IF NOT EXISTS parent_comment_id TEXT REFERENCES comments(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS resolved_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ;
