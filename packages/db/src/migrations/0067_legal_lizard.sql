CREATE TABLE "expense_drafts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"date" date NOT NULL,
	"division_id" uuid,
	"category" text,
	"description" text,
	"amount" numeric(12, 2),
	"receipt_url" text,
	"receipt_file_name" text,
	"receipt_file_size" numeric,
	"submitted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reviewed_by" text,
	"reviewed_at" timestamp with time zone,
	"approved_expense_id" uuid,
	CONSTRAINT "expense_drafts_amount_positive" CHECK ("expense_drafts"."amount" IS NULL OR "expense_drafts"."amount" > 0),
	CONSTRAINT "expense_drafts_status_valid" CHECK ("expense_drafts"."status" IN ('pending', 'approved', 'rejected'))
);
--> statement-breakpoint
ALTER TABLE "expense_drafts" ADD CONSTRAINT "expense_drafts_division_id_divisions_id_fk" FOREIGN KEY ("division_id") REFERENCES "public"."divisions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_drafts" ADD CONSTRAINT "expense_drafts_approved_expense_id_expenses_id_fk" FOREIGN KEY ("approved_expense_id") REFERENCES "public"."expenses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "expense_drafts_status_submitted_idx" ON "expense_drafts" USING btree ("status","submitted_at");--> statement-breakpoint
CREATE INDEX "expense_drafts_division_id_idx" ON "expense_drafts" USING btree ("division_id");