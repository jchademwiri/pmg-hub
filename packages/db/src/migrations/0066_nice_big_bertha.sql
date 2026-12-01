ALTER TABLE "snapshots" ALTER COLUMN "pmg_share" SET DEFAULT '0.00';--> statement-breakpoint
ALTER TABLE "snapshots" ADD COLUMN "cash_collected" numeric(12, 2) DEFAULT '0.00' NOT NULL;