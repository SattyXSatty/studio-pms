-- Round 10 #2: Tighten deal_notes SELECT RLS strictly to Admin and Sales (never Design Head, Artist, or Client)
DROP POLICY IF EXISTS deal_notes_select_policy ON deal_notes;
CREATE POLICY deal_notes_select_policy ON deal_notes FOR SELECT
  USING (
    studio_id = app_studio_id()
    AND app_studio_user_active()
    AND (app_has_role('admin') OR app_has_role('sales'))
  );
