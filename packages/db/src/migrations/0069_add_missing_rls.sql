-- Enable Row-Level Security across all remaining schema tables (completes 57/57 coverage).
-- Reuses app_is_admin(), app_is_client_mode(), and app_current_client_id() from 0056_add_row_level_security.sql.

-- ── Client-scoped tables ───────────────────────────────────────────────────────
ALTER TABLE "clients" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "clients" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS clients_tenant_isolation ON "clients";
CREATE POLICY clients_tenant_isolation ON "clients"
  FOR ALL
  USING (
    app_is_admin()
    OR (app_current_client_id() IS NOT NULL AND id = app_current_client_id())
    OR (app_current_client_id() IS NULL AND NOT app_is_client_mode())
  )
  WITH CHECK (
    app_is_admin()
    OR (app_current_client_id() IS NOT NULL AND id = app_current_client_id())
    OR (app_current_client_id() IS NULL AND NOT app_is_client_mode())
  );

ALTER TABLE "income" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "income" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS income_tenant_isolation ON "income";
CREATE POLICY income_tenant_isolation ON "income"
  FOR ALL
  USING (
    app_is_admin()
    OR (app_current_client_id() IS NOT NULL AND client_id = app_current_client_id())
    OR (app_current_client_id() IS NULL AND NOT app_is_client_mode())
  )
  WITH CHECK (
    app_is_admin()
    OR (app_current_client_id() IS NOT NULL AND client_id = app_current_client_id())
    OR (app_current_client_id() IS NULL AND NOT app_is_client_mode())
  );

ALTER TABLE "recurring_invoices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "recurring_invoices" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS recurring_invoices_tenant_isolation ON "recurring_invoices";
CREATE POLICY recurring_invoices_tenant_isolation ON "recurring_invoices"
  FOR ALL
  USING (
    app_is_admin()
    OR (app_current_client_id() IS NOT NULL AND client_id = app_current_client_id())
    OR (app_current_client_id() IS NULL AND NOT app_is_client_mode())
  )
  WITH CHECK (
    app_is_admin()
    OR (app_current_client_id() IS NOT NULL AND client_id = app_current_client_id())
    OR (app_current_client_id() IS NULL AND NOT app_is_client_mode())
  );

ALTER TABLE "recurring_line_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "recurring_line_items" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS recurring_line_items_tenant_isolation ON "recurring_line_items";
CREATE POLICY recurring_line_items_tenant_isolation ON "recurring_line_items"
  FOR ALL
  USING (
    app_is_admin()
    OR (
      app_current_client_id() IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM "recurring_invoices" ri
        WHERE ri.id = recurring_line_items.recurring_invoice_id
          AND ri.client_id = app_current_client_id()
      )
    )
    OR (app_current_client_id() IS NULL AND NOT app_is_client_mode())
  )
  WITH CHECK (
    app_is_admin()
    OR (
      app_current_client_id() IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM "recurring_invoices" ri
        WHERE ri.id = recurring_line_items.recurring_invoice_id
          AND ri.client_id = app_current_client_id()
      )
    )
    OR (app_current_client_id() IS NULL AND NOT app_is_client_mode())
  );

-- ── Shared read-only lookup / public catalog tables ───────────────────────────
ALTER TABLE "divisions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "divisions" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS divisions_public_read ON "divisions";
CREATE POLICY divisions_public_read ON "divisions" FOR SELECT USING (true);
DROP POLICY IF EXISTS divisions_admin_insert ON "divisions";
CREATE POLICY divisions_admin_insert ON "divisions" FOR INSERT WITH CHECK (app_is_admin() OR NOT app_is_client_mode());
DROP POLICY IF EXISTS divisions_admin_update ON "divisions";
CREATE POLICY divisions_admin_update ON "divisions" FOR UPDATE USING (app_is_admin() OR NOT app_is_client_mode()) WITH CHECK (app_is_admin() OR NOT app_is_client_mode());
DROP POLICY IF EXISTS divisions_admin_delete ON "divisions";
CREATE POLICY divisions_admin_delete ON "divisions" FOR DELETE USING (app_is_admin() OR NOT app_is_client_mode());

ALTER TABLE "division_billing_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "division_billing_settings" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS division_billing_settings_public_read ON "division_billing_settings";
CREATE POLICY division_billing_settings_public_read ON "division_billing_settings" FOR SELECT USING (true);
DROP POLICY IF EXISTS division_billing_settings_admin_insert ON "division_billing_settings";
CREATE POLICY division_billing_settings_admin_insert ON "division_billing_settings" FOR INSERT WITH CHECK (app_is_admin() OR NOT app_is_client_mode());
DROP POLICY IF EXISTS division_billing_settings_admin_update ON "division_billing_settings";
CREATE POLICY division_billing_settings_admin_update ON "division_billing_settings" FOR UPDATE USING (app_is_admin() OR NOT app_is_client_mode()) WITH CHECK (app_is_admin() OR NOT app_is_client_mode());
DROP POLICY IF EXISTS division_billing_settings_admin_delete ON "division_billing_settings";
CREATE POLICY division_billing_settings_admin_delete ON "division_billing_settings" FOR DELETE USING (app_is_admin() OR NOT app_is_client_mode());

ALTER TABLE "organisation_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "organisation_settings" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS organisation_settings_public_read ON "organisation_settings";
CREATE POLICY organisation_settings_public_read ON "organisation_settings" FOR SELECT USING (true);
DROP POLICY IF EXISTS organisation_settings_admin_insert ON "organisation_settings";
CREATE POLICY organisation_settings_admin_insert ON "organisation_settings" FOR INSERT WITH CHECK (app_is_admin() OR NOT app_is_client_mode());
DROP POLICY IF EXISTS organisation_settings_admin_update ON "organisation_settings";
CREATE POLICY organisation_settings_admin_update ON "organisation_settings" FOR UPDATE USING (app_is_admin() OR NOT app_is_client_mode()) WITH CHECK (app_is_admin() OR NOT app_is_client_mode());
DROP POLICY IF EXISTS organisation_settings_admin_delete ON "organisation_settings";
CREATE POLICY organisation_settings_admin_delete ON "organisation_settings" FOR DELETE USING (app_is_admin() OR NOT app_is_client_mode());

ALTER TABLE "compliance_document_types" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "compliance_document_types" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS compliance_document_types_public_read ON "compliance_document_types";
CREATE POLICY compliance_document_types_public_read ON "compliance_document_types" FOR SELECT USING (true);
DROP POLICY IF EXISTS compliance_document_types_admin_insert ON "compliance_document_types";
CREATE POLICY compliance_document_types_admin_insert ON "compliance_document_types" FOR INSERT WITH CHECK (app_is_admin() OR NOT app_is_client_mode());
DROP POLICY IF EXISTS compliance_document_types_admin_update ON "compliance_document_types";
CREATE POLICY compliance_document_types_admin_update ON "compliance_document_types" FOR UPDATE USING (app_is_admin() OR NOT app_is_client_mode()) WITH CHECK (app_is_admin() OR NOT app_is_client_mode());
DROP POLICY IF EXISTS compliance_document_types_admin_delete ON "compliance_document_types";
CREATE POLICY compliance_document_types_admin_delete ON "compliance_document_types" FOR DELETE USING (app_is_admin() OR NOT app_is_client_mode());

ALTER TABLE "aws_pricing" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "aws_pricing" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS aws_pricing_public_read ON "aws_pricing";
CREATE POLICY aws_pricing_public_read ON "aws_pricing" FOR SELECT USING (true);
DROP POLICY IF EXISTS aws_pricing_admin_insert ON "aws_pricing";
CREATE POLICY aws_pricing_admin_insert ON "aws_pricing" FOR INSERT WITH CHECK (app_is_admin() OR NOT app_is_client_mode());
DROP POLICY IF EXISTS aws_pricing_admin_update ON "aws_pricing";
CREATE POLICY aws_pricing_admin_update ON "aws_pricing" FOR UPDATE USING (app_is_admin() OR NOT app_is_client_mode()) WITH CHECK (app_is_admin() OR NOT app_is_client_mode());
DROP POLICY IF EXISTS aws_pricing_admin_delete ON "aws_pricing";
CREATE POLICY aws_pricing_admin_delete ON "aws_pricing" FOR DELETE USING (app_is_admin() OR NOT app_is_client_mode());

ALTER TABLE "public_documents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public_documents" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS public_documents_public_read ON "public_documents";
CREATE POLICY public_documents_public_read ON "public_documents"
  FOR SELECT
  USING (is_published = true OR app_is_admin() OR NOT app_is_client_mode());
DROP POLICY IF EXISTS public_documents_admin_insert ON "public_documents";
CREATE POLICY public_documents_admin_insert ON "public_documents" FOR INSERT WITH CHECK (app_is_admin() OR NOT app_is_client_mode());
DROP POLICY IF EXISTS public_documents_admin_update ON "public_documents";
CREATE POLICY public_documents_admin_update ON "public_documents" FOR UPDATE USING (app_is_admin() OR NOT app_is_client_mode()) WITH CHECK (app_is_admin() OR NOT app_is_client_mode());
DROP POLICY IF EXISTS public_documents_admin_delete ON "public_documents";
CREATE POLICY public_documents_admin_delete ON "public_documents" FOR DELETE USING (app_is_admin() OR NOT app_is_client_mode());

-- ── Admin / Auth / Internal tables (blocked whenever client mode is active) ───
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'user',
    'session',
    'account',
    'verification',
    'invitations',
    'accounting_periods',
    'asset_transactions',
    'asset_valuations',
    'assets',
    'billing_items',
    'chart_accounts',
    'client_onboardings',
    'distribution_settings',
    'document_sequences',
    'email_audit_log',
    'expense_categories',
    'expense_drafts',
    'journal_entries',
    'journal_lines',
    'journal_sequences',
    'leads',
    'leave_entries',
    'leave_settings',
    'ledger',
    'luno_accounts',
    'recurring_expenses',
    'savings_contributions',
    'savings_goals',
    'snapshots'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', tbl || '_admin_only', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR ALL USING (app_is_admin() OR NOT app_is_client_mode()) WITH CHECK (app_is_admin() OR NOT app_is_client_mode())',
      tbl || '_admin_only',
      tbl
    );
  END LOOP;
END $$;
