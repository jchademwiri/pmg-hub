CREATE TYPE "public"."client_billing_mode" AS ENUM('per_job', 'monthly_consolidated');--> statement-breakpoint
CREATE TYPE "public"."project_billing_status" AS ENUM('unbilled', 'ready_to_bill', 'invoiced', 'non_billable');--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "billing_mode" "client_billing_mode" DEFAULT 'per_job' NOT NULL;--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "consolidated_billing_day" integer;--> statement-breakpoint
ALTER TABLE "billing_line_items" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "project_schedule_entries" ADD COLUMN "billing_item_id" uuid;--> statement-breakpoint
ALTER TABLE "project_schedule_entries" ADD COLUMN "billable_quantity" numeric(10, 2) DEFAULT '1' NOT NULL;--> statement-breakpoint
ALTER TABLE "project_schedule_entries" ADD COLUMN "billable_amount" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "project_schedule_entries" ADD COLUMN "billing_status" "project_billing_status" DEFAULT 'unbilled' NOT NULL;--> statement-breakpoint
ALTER TABLE "project_schedule_entries" ADD COLUMN "billing_period" varchar(7);--> statement-breakpoint
ALTER TABLE "project_schedule_entries" ADD COLUMN "invoice_id" uuid;--> statement-breakpoint
ALTER TABLE "project_schedule_entries" ADD COLUMN "invoiced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "recurring_expenses" ADD COLUMN "auto_post" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "billing_line_items" ADD CONSTRAINT "billing_line_items_project_id_project_schedule_entries_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project_schedule_entries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_schedule_entries" ADD CONSTRAINT "project_schedule_entries_billing_item_id_billing_items_id_fk" FOREIGN KEY ("billing_item_id") REFERENCES "public"."billing_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_schedule_entries" ADD CONSTRAINT "project_schedule_entries_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "billing_line_items_project_id_idx" ON "billing_line_items" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "project_schedule_billing_queue_idx" ON "project_schedule_entries" USING btree ("client_id","billing_status","billing_period");--> statement-breakpoint
CREATE INDEX "project_schedule_invoice_id_idx" ON "project_schedule_entries" USING btree ("invoice_id");