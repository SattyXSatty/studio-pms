-- 0004_rls_policies.sql
-- Tenant-aware Row-Level Security (RLS) keyed on transaction-local session context.

-- Helper functions reading transaction-local SET LOCAL settings
CREATE OR REPLACE FUNCTION app_studio_id() RETURNS TEXT AS $$
  SELECT NULLIF(current_setting('app.studio_id', true), '');
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION app_user_id() RETURNS TEXT AS $$
  SELECT NULLIF(current_setting('app.user_id', true), '');
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION app_side() RETURNS TEXT AS $$
  SELECT NULLIF(current_setting('app.side', true), '');
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION app_now_date() RETURNS DATE AS $$
  SELECT COALESCE(NULLIF(current_setting('app.now_date', true), '')::DATE, CURRENT_DATE);
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION app_has_role(target_role TEXT) RETURNS BOOLEAN AS $$
  SELECT app_side() = 'studio'
    AND target_role = ANY(string_to_array(COALESCE(current_setting('app.studio_roles', true), ''), ','));
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION app_studio_user_active() RETURNS BOOLEAN AS $$
  SELECT EXISTS (
    SELECT 1 FROM studio_memberships sm
    JOIN users u ON u.id = sm.user_id
    WHERE sm.user_id = app_user_id()
      AND sm.studio_id = app_studio_id()
      AND u.status = 'active'
      AND sm.status = 'active'
      AND (sm.access_ends_on IS NULL OR sm.access_ends_on >= app_now_date())
  );
$$ LANGUAGE sql STABLE SECURITY DEFINER;

CREATE OR REPLACE FUNCTION app_is_active_member(p_project_id TEXT) RETURNS BOOLEAN AS $$
  SELECT EXISTS (
    SELECT 1 FROM project_members pm
    JOIN users u ON u.id = pm.user_id
    WHERE pm.project_id = p_project_id
      AND pm.studio_id = app_studio_id()
      AND pm.user_id = app_user_id()
      AND pm.status = 'active'
      AND u.status = 'active'
  );
$$ LANGUAGE sql STABLE SECURITY DEFINER;

CREATE OR REPLACE FUNCTION app_is_active_client_owner(p_project_id TEXT) RETURNS BOOLEAN AS $$
  SELECT app_side() = 'client' AND EXISTS (
    SELECT 1 FROM project_members pm
    JOIN users u ON u.id = pm.user_id
    WHERE pm.project_id = p_project_id
      AND pm.studio_id = app_studio_id()
      AND pm.user_id = app_user_id()
      AND pm.role = 'client_owner'
      AND pm.status = 'active'
      AND u.status = 'active'
  );
$$ LANGUAGE sql STABLE SECURITY DEFINER;

CREATE OR REPLACE FUNCTION app_dh_prospects_enabled() RETURNS BOOLEAN AS $$
  SELECT COALESCE((
    SELECT enabled FROM capability_settings
    WHERE studio_id = app_studio_id()
      AND role = 'design_head'
      AND capability = 'prospects.view_without_amounts'
  ), true);
$$ LANGUAGE sql STABLE SECURITY DEFINER;

CREATE OR REPLACE FUNCTION app_can_see_project(p_project_id TEXT, p_stage TEXT) RETURNS BOOLEAN AS $$
  SELECT CASE
    WHEN app_side() = 'studio' AND NOT app_studio_user_active() THEN false
    WHEN app_has_role('admin') OR app_has_role('sales') THEN true
    WHEN app_has_role('design_head') THEN
      (p_stage NOT IN ('lead', 'quoted', 'lost')) OR app_dh_prospects_enabled()
    WHEN app_has_role('artist') THEN
      (p_stage NOT IN ('lead', 'quoted', 'lost', 'won')) AND app_is_active_member(p_project_id)
    WHEN app_side() = 'client' THEN
      (p_stage NOT IN ('lead', 'quoted', 'lost', 'won')) AND app_is_active_member(p_project_id)
    ELSE false
  END;
$$ LANGUAGE sql STABLE SECURITY DEFINER;

-- Grant pipeline_app access to all tables in public schema
GRANT USAGE ON SCHEMA public TO pipeline_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO pipeline_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO pipeline_app;

-- Enable & Force RLS on tenant- and project-scoped tables
ALTER TABLE projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE projects FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS projects_select_policy ON projects;
CREATE POLICY projects_select_policy ON projects FOR SELECT
  USING (studio_id = app_studio_id() AND app_can_see_project(id, stage));

DROP POLICY IF EXISTS projects_write_policy ON projects;
DROP POLICY IF EXISTS projects_insert_policy ON projects;
DROP POLICY IF EXISTS projects_update_policy ON projects;
DROP POLICY IF EXISTS projects_delete_policy ON projects;
CREATE POLICY projects_insert_policy ON projects FOR INSERT
  WITH CHECK (studio_id = app_studio_id() AND app_studio_user_active() AND (app_has_role('admin') OR app_has_role('sales') OR app_has_role('design_head')));
CREATE POLICY projects_update_policy ON projects FOR UPDATE
  USING (studio_id = app_studio_id() AND app_can_see_project(id, stage) AND app_studio_user_active() AND (app_has_role('admin') OR app_has_role('sales') OR app_has_role('design_head')))
  WITH CHECK (studio_id = app_studio_id() AND app_studio_user_active() AND (app_has_role('admin') OR app_has_role('sales') OR app_has_role('design_head')));
CREATE POLICY projects_delete_policy ON projects FOR DELETE
  USING (studio_id = app_studio_id() AND app_studio_user_active() AND app_has_role('admin'));

-- project_members
ALTER TABLE project_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_members FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS project_members_select_policy ON project_members;
CREATE POLICY project_members_select_policy ON project_members FOR SELECT
  USING (
    studio_id = app_studio_id() AND (
      (app_studio_user_active() AND (app_has_role('admin') OR app_has_role('sales') OR app_has_role('design_head'))) OR
      app_is_active_member(project_id)
    )
  );

DROP POLICY IF EXISTS project_members_write_policy ON project_members;
CREATE POLICY project_members_write_policy ON project_members FOR ALL
  USING (
    studio_id = app_studio_id() AND (
      (app_studio_user_active() AND (app_has_role('admin') OR app_has_role('sales') OR app_has_role('design_head'))) OR
      app_is_active_client_owner(project_id)
    )
  )
  WITH CHECK (
    studio_id = app_studio_id() AND (
      (app_studio_user_active() AND (app_has_role('admin') OR app_has_role('sales') OR app_has_role('design_head'))) OR
      app_is_active_client_owner(project_id)
    )
  );

-- deal_notes (Admin, Sales, Design Head only — never Artist or Client)
ALTER TABLE deal_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE deal_notes FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS deal_notes_select_policy ON deal_notes;
CREATE POLICY deal_notes_select_policy ON deal_notes FOR SELECT
  USING (
    studio_id = app_studio_id() AND app_studio_user_active()
    AND (app_has_role('admin') OR app_has_role('sales') OR app_has_role('design_head'))
  );

DROP POLICY IF EXISTS deal_notes_write_policy ON deal_notes;
CREATE POLICY deal_notes_write_policy ON deal_notes FOR ALL
  USING (studio_id = app_studio_id() AND app_studio_user_active() AND (app_has_role('admin') OR app_has_role('sales')))
  WITH CHECK (studio_id = app_studio_id() AND app_studio_user_active() AND (app_has_role('admin') OR app_has_role('sales')));

-- milestones & deliverables
ALTER TABLE milestones ENABLE ROW LEVEL SECURITY;
ALTER TABLE milestones FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS milestones_select_policy ON milestones;
CREATE POLICY milestones_select_policy ON milestones FOR SELECT
  USING (
    studio_id = app_studio_id() AND EXISTS (
      SELECT 1 FROM projects p WHERE p.id = milestones.project_id AND app_can_see_project(p.id, p.stage)
    )
  );
DROP POLICY IF EXISTS milestones_write_policy ON milestones;
CREATE POLICY milestones_write_policy ON milestones FOR ALL
  USING (studio_id = app_studio_id() AND app_studio_user_active() AND (app_has_role('admin') OR app_has_role('design_head')))
  WITH CHECK (studio_id = app_studio_id() AND app_studio_user_active() AND (app_has_role('admin') OR app_has_role('design_head')));

ALTER TABLE deliverables ENABLE ROW LEVEL SECURITY;
ALTER TABLE deliverables FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS deliverables_select_policy ON deliverables;
CREATE POLICY deliverables_select_policy ON deliverables FOR SELECT
  USING (
    studio_id = app_studio_id() AND EXISTS (
      SELECT 1 FROM projects p WHERE p.id = deliverables.project_id AND app_can_see_project(p.id, p.stage)
    )
  );
DROP POLICY IF EXISTS deliverables_write_policy ON deliverables;
CREATE POLICY deliverables_write_policy ON deliverables FOR ALL
  USING (studio_id = app_studio_id() AND app_studio_user_active() AND (app_has_role('admin') OR app_has_role('sales') OR app_has_role('design_head')))
  WITH CHECK (studio_id = app_studio_id() AND app_studio_user_active() AND (app_has_role('admin') OR app_has_role('sales') OR app_has_role('design_head')));

-- threads & messages (Internal thread is studio-only, and Artist must be assigned)
ALTER TABLE threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE threads FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS threads_select_policy ON threads;
CREATE POLICY threads_select_policy ON threads FOR SELECT
  USING (
    studio_id = app_studio_id() AND EXISTS (
      SELECT 1 FROM projects p WHERE p.id = threads.project_id AND app_can_see_project(p.id, p.stage)
    ) AND (
      kind = 'client' OR (app_side() = 'studio' AND app_studio_user_active())
    )
  );

ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE messages FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS messages_select_policy ON messages;
CREATE POLICY messages_select_policy ON messages FOR SELECT
  USING (
    studio_id = app_studio_id() AND EXISTS (
      SELECT 1 FROM threads t
      JOIN projects p ON p.id = t.project_id
      WHERE t.id = messages.thread_id
        AND app_can_see_project(p.id, p.stage)
        AND (t.kind = 'client' OR (app_side() = 'studio' AND app_studio_user_active()))
    )
  );

DROP POLICY IF EXISTS messages_insert_policy ON messages;
CREATE POLICY messages_insert_policy ON messages FOR INSERT
  WITH CHECK (
    studio_id = app_studio_id() AND EXISTS (
      SELECT 1 FROM threads t
      JOIN projects p ON p.id = t.project_id
      WHERE t.id = messages.thread_id
        AND app_can_see_project(p.id, p.stage)
        AND (t.kind = 'client' OR (app_side() = 'studio' AND app_studio_user_active()))
    )
  );

-- versions (Internal versions are studio-only; clients see shared versions on active member projects)
ALTER TABLE versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE versions FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS versions_select_policy ON versions;
CREATE POLICY versions_select_policy ON versions FOR SELECT
  USING (
    studio_id = app_studio_id() AND EXISTS (
      SELECT 1 FROM projects p WHERE p.id = versions.project_id AND app_can_see_project(p.id, p.stage)
    ) AND (
      visibility = 'shared' OR (app_side() = 'studio' AND app_studio_user_active())
    )
  );

-- file_assets (Commercial files are Admin/Sales only)
ALTER TABLE file_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE file_assets FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS file_assets_select_policy ON file_assets;
CREATE POLICY file_assets_select_policy ON file_assets FOR SELECT
  USING (
    studio_id = app_studio_id() AND EXISTS (
      SELECT 1 FROM projects p WHERE p.id = file_assets.project_id AND app_can_see_project(p.id, p.stage)
    ) AND (
      section <> 'commercial' OR (app_studio_user_active() AND (app_has_role('admin') OR app_has_role('sales')))
    )
  );

-- comments (CRITICAL: status='draft' is strictly client-only on active member projects — NEVER visible to studio)
ALTER TABLE comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE comments FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS comments_select_policy ON comments;
CREATE POLICY comments_select_policy ON comments FOR SELECT
  USING (
    studio_id = app_studio_id() AND EXISTS (
      SELECT 1 FROM projects p WHERE p.id = comments.project_id AND app_can_see_project(p.id, p.stage)
    ) AND (
      CASE
        WHEN status = 'draft' THEN (app_side() = 'client' AND app_is_active_member(comments.project_id))
        ELSE true
      END
    )
  );

DROP POLICY IF EXISTS comments_insert_policy ON comments;
CREATE POLICY comments_insert_policy ON comments FOR INSERT
  WITH CHECK (
    studio_id = app_studio_id() AND EXISTS (
      SELECT 1 FROM projects p WHERE p.id = comments.project_id AND app_can_see_project(p.id, p.stage)
    ) AND (
      status <> 'draft' OR (app_side() = 'client' AND app_is_active_member(comments.project_id))
    )
  );

DROP POLICY IF EXISTS comments_update_policy ON comments;
CREATE POLICY comments_update_policy ON comments FOR UPDATE
  USING (
    studio_id = app_studio_id() AND EXISTS (
      SELECT 1 FROM projects p WHERE p.id = comments.project_id AND app_can_see_project(p.id, p.stage)
    ) AND (
      status <> 'draft' OR (app_side() = 'client' AND app_is_active_member(comments.project_id))
    )
  );

-- rounds
ALTER TABLE rounds ENABLE ROW LEVEL SECURITY;
ALTER TABLE rounds FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS rounds_select_policy ON rounds;
CREATE POLICY rounds_select_policy ON rounds FOR SELECT
  USING (
    studio_id = app_studio_id() AND EXISTS (
      SELECT 1 FROM projects p WHERE p.id = rounds.project_id AND app_can_see_project(p.id, p.stage)
    )
  );

DROP POLICY IF EXISTS rounds_insert_policy ON rounds;
CREATE POLICY rounds_insert_policy ON rounds FOR INSERT
  WITH CHECK (
    studio_id = app_studio_id() AND app_side() = 'client' AND EXISTS (
      SELECT 1 FROM project_members pm
      WHERE pm.project_id = rounds.project_id
        AND pm.user_id = app_user_id()
        AND pm.status = 'active'
        AND (pm.role = 'client_owner' OR pm.is_backup_approver = true)
    )
  );

-- invoices (Admin, Sales; Client Owner sees ISSUED invoices on member projects only; NEVER Design Head, Artist, Client Reviewer)
ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoices FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS invoices_select_policy ON invoices;
CREATE POLICY invoices_select_policy ON invoices FOR SELECT
  USING (
    studio_id = app_studio_id() AND (
      (app_studio_user_active() AND (app_has_role('admin') OR app_has_role('sales'))) OR
      (app_is_active_client_owner(project_id) AND status <> 'draft')
    )
  );

DROP POLICY IF EXISTS invoices_write_policy ON invoices;
CREATE POLICY invoices_write_policy ON invoices FOR ALL
  USING (studio_id = app_studio_id() AND app_studio_user_active() AND (app_has_role('admin') OR app_has_role('sales')))
  WITH CHECK (studio_id = app_studio_id() AND app_studio_user_active() AND (app_has_role('admin') OR app_has_role('sales')));

-- payments (Admin & Sales only; Client Owner sees invoice status via invoices, not internal payment ledger details; NEVER Artist, DH, Reviewer)
ALTER TABLE payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE payments FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS payments_select_policy ON payments;
CREATE POLICY payments_select_policy ON payments FOR SELECT
  USING (
    studio_id = app_studio_id() AND app_studio_user_active()
    AND (app_has_role('admin') OR app_has_role('sales'))
  );

DROP POLICY IF EXISTS payments_write_policy ON payments;
CREATE POLICY payments_write_policy ON payments FOR ALL
  USING (studio_id = app_studio_id() AND app_studio_user_active() AND (app_has_role('admin') OR app_has_role('sales')))
  WITH CHECK (studio_id = app_studio_id() AND app_studio_user_active() AND (app_has_role('admin') OR app_has_role('sales')));

-- change_requests (Admin, Sales, Design Head; Client Owner & Reviewers on active member projects — amounts stripped in projection for non-finance/non-owner)
ALTER TABLE change_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE change_requests FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS change_requests_select_policy ON change_requests;
CREATE POLICY change_requests_select_policy ON change_requests FOR SELECT
  USING (
    studio_id = app_studio_id() AND (
      (app_studio_user_active() AND (app_has_role('admin') OR app_has_role('sales') OR app_has_role('design_head'))) OR
      (app_side() = 'client' AND app_is_active_member(project_id))
    )
  );

DROP POLICY IF EXISTS change_requests_write_policy ON change_requests;
CREATE POLICY change_requests_write_policy ON change_requests FOR ALL
  USING (
    studio_id = app_studio_id() AND (
      (app_studio_user_active() AND (app_has_role('admin') OR app_has_role('sales') OR app_has_role('design_head'))) OR
      app_is_active_client_owner(project_id)
    )
  )
  WITH CHECK (
    studio_id = app_studio_id() AND (
      (app_studio_user_active() AND (app_has_role('admin') OR app_has_role('sales') OR app_has_role('design_head'))) OR
      app_is_active_client_owner(project_id)
    )
  );

-- activity_events (Private drafts never reach studio; admin/finance scopes restricted)
ALTER TABLE activity_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE activity_events FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS activity_events_select_policy ON activity_events;
CREATE POLICY activity_events_select_policy ON activity_events FOR SELECT
  USING (
    studio_id = app_studio_id() AND (
      CASE visibility_scope
        WHEN 'client_private_draft' THEN app_side() = 'client' AND project_id IS NOT NULL AND app_is_active_member(project_id)
        WHEN 'studio_admin' THEN app_studio_user_active() AND app_has_role('admin')
        WHEN 'studio_finance' THEN app_studio_user_active() AND (app_has_role('admin') OR app_has_role('sales'))
        WHEN 'studio_production' THEN app_studio_user_active() AND (
          app_has_role('admin') OR app_has_role('sales') OR app_has_role('design_head') OR
          (project_id IS NOT NULL AND app_is_active_member(project_id))
        )
        WHEN 'client_safe' THEN (
          (app_studio_user_active() AND (app_has_role('admin') OR app_has_role('sales') OR app_has_role('design_head'))) OR
          (project_id IS NOT NULL AND app_is_active_member(project_id))
        )
        ELSE false
      END
    )
  );

DROP POLICY IF EXISTS activity_events_insert_policy ON activity_events;
CREATE POLICY activity_events_insert_policy ON activity_events FOR INSERT
  WITH CHECK (studio_id = app_studio_id());
