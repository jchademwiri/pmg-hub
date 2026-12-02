ALTER TABLE "snapshots" ALTER COLUMN "created_by" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "invitations" ALTER COLUMN "invited_by" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "compliance_documents" ALTER COLUMN "uploaded_by_id" SET DATA TYPE text;--> statement-breakpoint
CREATE INDEX "client_change_requests_client_id_idx" ON "client_change_requests" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "client_change_requests_reviewed_by_idx" ON "client_change_requests" USING btree ("reviewed_by");--> statement-breakpoint
CREATE INDEX "clients_division_id_idx" ON "clients" USING btree ("division_id");--> statement-breakpoint
CREATE INDEX "invoices_income_id_idx" ON "invoices" USING btree ("income_id");--> statement-breakpoint
CREATE INDEX "credit_notes_division_id_idx" ON "credit_notes" USING btree ("division_id");--> statement-breakpoint
CREATE INDEX "credit_notes_original_invoice_id_idx" ON "credit_notes" USING btree ("original_invoice_id");--> statement-breakpoint
CREATE INDEX "credit_notes_original_payment_id_idx" ON "credit_notes" USING btree ("original_payment_id");--> statement-breakpoint
CREATE INDEX "email_audit_log_sent_by_idx" ON "email_audit_log" USING btree ("sent_by");--> statement-breakpoint
CREATE INDEX "journal_entries_division_id_idx" ON "journal_entries" USING btree ("division_id");--> statement-breakpoint
CREATE INDEX "recurring_expenses_client_id_idx" ON "recurring_expenses" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "recurring_line_items_item_id_idx" ON "recurring_line_items" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "onboarding_division_id_idx" ON "client_onboardings" USING btree ("division_id");--> statement-breakpoint
CREATE INDEX "onboarding_converted_client_id_idx" ON "client_onboardings" USING btree ("converted_client_id");--> statement-breakpoint
CREATE INDEX "onboarding_reviewed_by_idx" ON "client_onboardings" USING btree ("reviewed_by");