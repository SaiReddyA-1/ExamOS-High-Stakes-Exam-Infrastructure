-- When the current worker claimed the run, so a run stuck in running can be told from a live one (audit C2).
ALTER TABLE "runs" ADD COLUMN "claimed_at" timestamp with time zone;
