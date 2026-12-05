ALTER TABLE "result_revisions" DROP CONSTRAINT "ck_result_revisions_status";--> statement-breakpoint
ALTER TABLE "result_revisions" DROP CONSTRAINT "ck_result_revisions_snapshot";--> statement-breakpoint
DROP INDEX "ix_outbox_unpublished";--> statement-breakpoint
ALTER TABLE "result_revisions" ADD COLUMN "base_revision" integer;--> statement-breakpoint
CREATE INDEX "ix_outbox_relay_order" ON "outbox" USING btree (coalesce(priority, 5) desc,"seq") WHERE published_at is null;--> statement-breakpoint
ALTER TABLE "result_revisions" ADD CONSTRAINT "ck_result_revisions_status" CHECK ("result_revisions"."status" in ('building', 'draft', 'approved', 'failed'));--> statement-breakpoint
ALTER TABLE "result_revisions" ADD CONSTRAINT "ck_result_revisions_snapshot" CHECK ("result_revisions"."status" in ('building', 'failed') or "result_revisions"."snapshot_sha256" is not null);