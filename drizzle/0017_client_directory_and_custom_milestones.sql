-- 0017_client_directory_and_custom_milestones.sql
-- Part A: Client directory (client_companies extensions + client_contacts with forced RLS)
-- Part B: Custom milestones per project (templates, deliverable_kind, parallel_with_prev, stills previews, brief_snapshots milestone plan)

-- =====================================================================
-- PART A: CLIENT DIRECTORY
-- =====================================================================

ALTER TABLE client_companies
  ADD COLUMN IF NOT EXISTS billing_name TEXT,
  ADD COLUMN IF NOT EXISTS gstin TEXT,
  ADD COLUMN IF NOT EXISTS billing_address TEXT,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'archived'));

ALTER TABLE client_companies
  ALTER COLUMN billing_contact_email DROP NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_client_companies_studio_lower_name
  ON client_companies (studio_id, lower(name));

CREATE TABLE IF NOT EXISTS client_contacts (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  client_company_id TEXT NOT NULL REFERENCES client_companies(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL CHECK (email = lower(email)),
  phone TEXT,
  designation TEXT,
  tags TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_client_contacts_studio_lower_email
  ON client_contacts (studio_id, lower(email));

CREATE INDEX IF NOT EXISTS idx_client_contacts_company
  ON client_contacts (studio_id, client_company_id, status);

CREATE INDEX IF NOT EXISTS idx_client_contacts_user
  ON client_contacts (user_id) WHERE user_id IS NOT NULL;

GRANT SELECT, INSERT, UPDATE, DELETE ON client_contacts TO pipeline_app;

-- Forced RLS on client_companies:
-- Admin/Sales/Design Head see all companies in their studio;
-- Artists/Clients can only resolve the company row joined to a project they can see (never other companies),
-- and all /clients pages & /api/clients* endpoints return 404 to Artists & Clients.
ALTER TABLE client_companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_companies FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS client_companies_select_policy ON client_companies;
CREATE POLICY client_companies_select_policy ON client_companies FOR SELECT
  USING (
    studio_id = app_studio_id() AND (
      (app_studio_user_active() AND (app_has_role('admin') OR app_has_role('sales') OR app_has_role('design_head'))) OR
      EXISTS (
        SELECT 1 FROM projects p
        WHERE p.client_company_id = client_companies.id
          AND app_can_see_project(p.id, p.stage)
      )
    )
  );

DROP POLICY IF EXISTS client_companies_insert_policy ON client_companies;
CREATE POLICY client_companies_insert_policy ON client_companies FOR INSERT
  WITH CHECK (
    studio_id = app_studio_id() AND app_studio_user_active()
    AND (app_has_role('admin') OR app_has_role('sales'))
  );

DROP POLICY IF EXISTS client_companies_update_policy ON client_companies;
CREATE POLICY client_companies_update_policy ON client_companies FOR UPDATE
  USING (
    studio_id = app_studio_id() AND app_studio_user_active()
    AND (app_has_role('admin') OR app_has_role('sales'))
  )
  WITH CHECK (
    studio_id = app_studio_id() AND app_studio_user_active()
    AND (app_has_role('admin') OR app_has_role('sales'))
  );

DROP POLICY IF EXISTS client_companies_delete_policy ON client_companies;
CREATE POLICY client_companies_delete_policy ON client_companies FOR DELETE
  USING (
    studio_id = app_studio_id() AND app_studio_user_active()
    AND (app_has_role('admin') OR app_has_role('sales'))
  );

-- Forced RLS on client_contacts:
-- Admin, Sales, Design Head can SELECT; Admin, Sales, Design Head can INSERT (DH adds kickoff contacts);
-- Only Admin & Sales can UPDATE / DELETE; Artists & ALL Clients see ZERO rows.
ALTER TABLE client_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_contacts FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS client_contacts_select_policy ON client_contacts;
CREATE POLICY client_contacts_select_policy ON client_contacts FOR SELECT
  USING (
    studio_id = app_studio_id() AND app_studio_user_active()
    AND (app_has_role('admin') OR app_has_role('sales') OR app_has_role('design_head'))
  );

DROP POLICY IF EXISTS client_contacts_insert_policy ON client_contacts;
CREATE POLICY client_contacts_insert_policy ON client_contacts FOR INSERT
  WITH CHECK (
    studio_id = app_studio_id() AND app_studio_user_active()
    AND (app_has_role('admin') OR app_has_role('sales') OR app_has_role('design_head'))
  );

DROP POLICY IF EXISTS client_contacts_update_policy ON client_contacts;
CREATE POLICY client_contacts_update_policy ON client_contacts FOR UPDATE
  USING (
    studio_id = app_studio_id() AND app_studio_user_active()
    AND (app_has_role('admin') OR app_has_role('sales'))
  )
  WITH CHECK (
    studio_id = app_studio_id() AND app_studio_user_active()
    AND (app_has_role('admin') OR app_has_role('sales'))
  );

DROP POLICY IF EXISTS client_contacts_delete_policy ON client_contacts;
CREATE POLICY client_contacts_delete_policy ON client_contacts FOR DELETE
  USING (
    studio_id = app_studio_id() AND app_studio_user_active()
    AND (app_has_role('admin') OR app_has_role('sales'))
  );

-- =====================================================================
-- PART B: CUSTOM MILESTONES PER PROJECT & NON-VIDEO REVIEW
-- =====================================================================

ALTER TABLE milestone_template_items
  ADD COLUMN IF NOT EXISTS deliverable_kind TEXT NOT NULL DEFAULT 'video'
    CHECK (deliverable_kind IN ('video', 'stills', '3d')),
  ADD COLUMN IF NOT EXISTS parallel_with_prev BOOLEAN NOT NULL DEFAULT false;

-- Allow Admin & Design Head to manage milestone templates
DROP POLICY IF EXISTS milestone_templates_write_policy ON milestone_templates;
CREATE POLICY milestone_templates_write_policy ON milestone_templates FOR ALL
  USING (
    studio_id = app_studio_id() AND app_studio_user_active()
    AND (app_has_role('admin') OR app_has_role('design_head'))
  )
  WITH CHECK (
    studio_id = app_studio_id() AND app_studio_user_active()
    AND (app_has_role('admin') OR app_has_role('design_head'))
  );

ALTER TABLE milestone_template_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE milestone_template_items FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS milestone_template_items_select_policy ON milestone_template_items;
CREATE POLICY milestone_template_items_select_policy ON milestone_template_items FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM milestone_templates mt
      WHERE mt.id = milestone_template_items.template_id
        AND mt.studio_id = app_studio_id()
    ) AND app_side() = 'studio' AND app_studio_user_active()
  );

DROP POLICY IF EXISTS milestone_template_items_write_policy ON milestone_template_items;
CREATE POLICY milestone_template_items_write_policy ON milestone_template_items FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM milestone_templates mt
      WHERE mt.id = milestone_template_items.template_id
        AND mt.studio_id = app_studio_id()
    ) AND app_studio_user_active()
    AND (app_has_role('admin') OR app_has_role('design_head'))
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM milestone_templates mt
      WHERE mt.id = milestone_template_items.template_id
        AND mt.studio_id = app_studio_id()
    ) AND app_studio_user_active()
    AND (app_has_role('admin') OR app_has_role('design_head'))
  );

ALTER TABLE milestones
  ADD COLUMN IF NOT EXISTS deliverable_kind TEXT NOT NULL DEFAULT 'video'
    CHECK (deliverable_kind IN ('video', 'stills', '3d'));

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS plan_exceeds_contract_days BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS milestone_template_id TEXT REFERENCES milestone_templates(id) ON DELETE SET NULL;

ALTER TABLE brief_snapshots
  ADD COLUMN IF NOT EXISTS milestone_plan JSONB;

ALTER TABLE version_assets
  ADD COLUMN IF NOT EXISTS preview_storage_key TEXT;
