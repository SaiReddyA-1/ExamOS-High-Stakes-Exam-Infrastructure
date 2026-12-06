ALTER TABLE "rescore_chunks" DROP CONSTRAINT "ck_rescore_chunks_status";--> statement-breakpoint
ALTER TABLE "rescore_runs" DROP CONSTRAINT "ck_rescore_runs_status";--> statement-breakpoint
ALTER TABLE "pipeline_steps" ADD COLUMN "waiting_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "rescore_chunks" ADD COLUMN "sweeps" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "rescore_chunks" ADD CONSTRAINT "ck_rescore_chunks_status" CHECK ("rescore_chunks"."status" in ('pending', 'done', 'failed'));--> statement-breakpoint
ALTER TABLE "rescore_runs" ADD CONSTRAINT "ck_rescore_runs_status" CHECK ("rescore_runs"."status" in ('running', 'completed', 'failed'));