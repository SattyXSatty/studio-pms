-- Round 4 Blocker & Milestone Owner Migration:
-- 1. Add comments.audience ('client' | 'studio') and enforce client isolation in RLS
--    so clients can NEVER read studio notes or comments on non-shared (internal) versions.
-- 2. Add milestones.owner_id for primary milestone ownership and deactivation reassignment.

ALTER TABLE comments
  ADD COLUMN IF NOT EXISTS audience TEXT NOT NULL DEFAULT 'client'
  CHECK (audience IN ('client', 'studio'));

UPDATE comments c
SET audience = 'studio'
FROM users u
WHERE c.author_id = u.id
  AND u.side = 'studio'
  AND c.audience <> 'studio';

DROP POLICY IF EXISTS comments_select_policy ON comments;
DROP POLICY IF EXISTS comments_insert_policy ON comments;
DROP POLICY IF EXISTS comments_update_policy ON comments;

CREATE POLICY comments_select_policy ON comments
  FOR SELECT
  USING (
    studio_id = app_studio_id()
    AND EXISTS (
      SELECT 1 FROM projects p
      WHERE p.id = comments.project_id
        AND app_can_see_project(p.id, p.stage)
    )
    AND CASE
      WHEN app_side() = 'client' THEN
        comments.audience = 'client'
        AND EXISTS (
          SELECT 1 FROM versions v
          WHERE v.id = comments.version_id
            AND v.visibility = 'shared'
        )
        AND (comments.status <> 'draft' OR app_is_active_member(comments.project_id))
      ELSE
        comments.status <> 'draft'
    END
  );

CREATE POLICY comments_insert_policy ON comments
  FOR INSERT
  WITH CHECK (
    studio_id = app_studio_id()
    AND EXISTS (
      SELECT 1 FROM projects p
      WHERE p.id = comments.project_id
        AND app_can_see_project(p.id, p.stage)
    )
    AND CASE
      WHEN app_side() = 'client' THEN
        comments.audience = 'client'
        AND app_is_active_member(comments.project_id)
        AND EXISTS (
          SELECT 1 FROM versions v
          WHERE v.id = comments.version_id
            AND v.visibility = 'shared'
        )
      ELSE
        comments.status <> 'draft'
    END
  );

CREATE POLICY comments_update_policy ON comments
  FOR UPDATE
  USING (
    studio_id = app_studio_id()
    AND EXISTS (
      SELECT 1 FROM projects p
      WHERE p.id = comments.project_id
        AND app_can_see_project(p.id, p.stage)
    )
    AND CASE
      WHEN app_side() = 'client' THEN
        comments.audience = 'client'
        AND app_is_active_member(comments.project_id)
        AND EXISTS (
          SELECT 1 FROM versions v
          WHERE v.id = comments.version_id
            AND v.visibility = 'shared'
        )
      ELSE
        comments.status <> 'draft'
    END
  );

ALTER TABLE milestones
  ADD COLUMN IF NOT EXISTS owner_id TEXT REFERENCES users(id) ON DELETE SET NULL;

UPDATE milestones
SET owner_id = owner_ids[1]
WHERE owner_id IS NULL
  AND array_length(owner_ids, 1) > 0;
