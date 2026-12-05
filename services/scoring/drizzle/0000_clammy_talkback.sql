CREATE TABLE "answer_key_items" (
	"shift_id" text NOT NULL,
	"version" integer NOT NULL,
	"question_no" smallint NOT NULL,
	"accepted" text[] NOT NULL,
	"dropped" boolean NOT NULL,
	CONSTRAINT "pk_answer_key_items" PRIMARY KEY("shift_id","version","question_no"),
	CONSTRAINT "ck_answer_key_items_question" CHECK ("answer_key_items"."question_no" between 1 and 150)
);
--> statement-breakpoint
CREATE TABLE "answer_keys" (
	"shift_id" text NOT NULL,
	"version" integer NOT NULL,
	"key_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"reason" text NOT NULL,
	"marking" jsonb NOT NULL,
	"changes" jsonb NOT NULL,
	"published_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pk_answer_keys" PRIMARY KEY("shift_id","version"),
	CONSTRAINT "ck_answer_keys_shift" CHECK ("answer_keys"."shift_id" in ('S1', 'S2', 'S3')),
	CONSTRAINT "ck_answer_keys_kind" CHECK ("answer_keys"."kind" in ('provisional', 'final')),
	CONSTRAINT "ck_answer_keys_version" CHECK ("answer_keys"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "candidates" (
	"candidate_id" text PRIMARY KEY NOT NULL,
	"dob" date NOT NULL,
	"post_prefs" text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inbox" (
	"consumer" text NOT NULL,
	"event_id" uuid NOT NULL,
	"type" text NOT NULL,
	"trace_id" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pk_inbox" PRIMARY KEY("consumer","event_id")
);
--> statement-breakpoint
CREATE TABLE "intake_closed" (
	"shift_id" text PRIMARY KEY NOT NULL,
	"scoreable" integer NOT NULL,
	"sheet_set_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ck_intake_closed_shift" CHECK ("intake_closed"."shift_id" in ('S1', 'S2', 'S3'))
);
--> statement-breakpoint
CREATE TABLE "normalisation_shift_params" (
	"version" integer NOT NULL,
	"shift_id" text NOT NULL,
	"mean" numeric(12, 6) NOT NULL,
	"sd" numeric(12, 6) NOT NULL,
	"n" integer NOT NULL,
	CONSTRAINT "pk_normalisation_shift_params" PRIMARY KEY("version","shift_id"),
	CONSTRAINT "ck_normalisation_shift_params_shift" CHECK ("normalisation_shift_params"."shift_id" in ('S1', 'S2', 'S3')),
	CONSTRAINT "ck_normalisation_shift_params_sd" CHECK ("normalisation_shift_params"."sd" >= 0)
);
--> statement-breakpoint
CREATE TABLE "normalisation_versions" (
	"version" integer PRIMARY KEY NOT NULL,
	"reason" text NOT NULL,
	"key_versions" jsonb NOT NULL,
	"overall_mean" numeric(12, 6) NOT NULL,
	"overall_sd" numeric(12, 6) NOT NULL,
	"overall_n" integer NOT NULL,
	"overrides" jsonb,
	"pipeline_run_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "normalised_marks" (
	"version" integer NOT NULL,
	"sheet_id" text NOT NULL,
	"candidate_id" text NOT NULL,
	"shift_id" text NOT NULL,
	"key_version" integer NOT NULL,
	"raw" numeric(7, 2) NOT NULL,
	"normalised" numeric(7, 2) NOT NULL,
	CONSTRAINT "pk_normalised_marks" PRIMARY KEY("version","sheet_id")
);
--> statement-breakpoint
CREATE TABLE "outbox" (
	"outbox_id" uuid PRIMARY KEY NOT NULL,
	"seq" bigserial NOT NULL,
	"event_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"exchange" text NOT NULL,
	"routing_key" text NOT NULL,
	"priority" integer,
	"envelope" jsonb NOT NULL,
	"trace_id" text NOT NULL,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ck_outbox_kind" CHECK ("outbox"."kind" in ('event', 'job'))
);
--> statement-breakpoint
CREATE TABLE "pipeline_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"trigger" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"kind_of_revision" text NOT NULL,
	"reason" text NOT NULL,
	"key_versions" jsonb NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ck_pipeline_runs_status" CHECK ("pipeline_runs"."status" in ('running', 'completed', 'failed')),
	CONSTRAINT "ck_pipeline_runs_kind" CHECK ("pipeline_runs"."kind_of_revision" in ('provisional', 'final', 'correction'))
);
--> statement-breakpoint
CREATE TABLE "pipeline_steps" (
	"run_id" uuid NOT NULL,
	"step" text NOT NULL,
	"seq" smallint NOT NULL,
	"status" text NOT NULL,
	"error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"enqueued_at" timestamp with time zone,
	"normalisation_version" integer,
	"revision_no" integer,
	CONSTRAINT "pk_pipeline_steps" PRIMARY KEY("run_id","step"),
	CONSTRAINT "ck_pipeline_steps_step" CHECK ("pipeline_steps"."step" in ('normalise', 'build_revision')),
	CONSTRAINT "ck_pipeline_steps_status" CHECK ("pipeline_steps"."status" in ('blocked', 'pending', 'waiting', 'done', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "rescore_chunks" (
	"run_id" uuid NOT NULL,
	"chunk_no" integer NOT NULL,
	"from_sheet" text NOT NULL,
	"to_sheet" text NOT NULL,
	"sheet_count" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"enqueued_at" timestamp with time zone NOT NULL,
	"started_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"done_at" timestamp with time zone,
	CONSTRAINT "pk_rescore_chunks" PRIMARY KEY("run_id","chunk_no"),
	CONSTRAINT "ck_rescore_chunks_status" CHECK ("rescore_chunks"."status" in ('pending', 'done'))
);
--> statement-breakpoint
CREATE TABLE "rescore_runs" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"shift_id" text NOT NULL,
	"key_version" integer NOT NULL,
	"total_chunks" integer NOT NULL,
	"done_chunks" integer DEFAULT 0 NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "ck_rescore_runs_status" CHECK ("rescore_runs"."status" in ('running', 'completed')),
	CONSTRAINT "ck_rescore_runs_progress" CHECK ("rescore_runs"."done_chunks" between 0 and "rescore_runs"."total_chunks")
);
--> statement-breakpoint
CREATE TABLE "responses" (
	"sheet_id" text PRIMARY KEY NOT NULL,
	"candidate_id" text NOT NULL,
	"shift_id" text NOT NULL,
	"answers" text NOT NULL,
	"image_key" text NOT NULL,
	"image_sha256" text NOT NULL,
	"read_version" integer NOT NULL,
	"source" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ck_responses_shift" CHECK ("responses"."shift_id" in ('S1', 'S2', 'S3')),
	CONSTRAINT "ck_responses_status" CHECK ("responses"."status" in ('active', 'void')),
	CONSTRAINT "ck_responses_answers" CHECK ("responses"."answers" ~ '^[A-D-]{150}$')
);
--> statement-breakpoint
CREATE TABLE "result_entries" (
	"revision_no" integer NOT NULL,
	"candidate_id" text NOT NULL,
	"shift_id" text NOT NULL,
	"sheet_id" text NOT NULL,
	"image_sha256" text NOT NULL,
	"key_version" integer NOT NULL,
	"normalisation_version" integer,
	"raw" numeric(7, 2) NOT NULL,
	"normalised" numeric(7, 2),
	"correct" smallint NOT NULL,
	"wrong" smallint NOT NULL,
	"blank" smallint NOT NULL,
	"dropped" smallint NOT NULL,
	"rank" integer,
	"selected_post" text,
	"department_id" text,
	"changed" boolean NOT NULL,
	"explanation" jsonb,
	CONSTRAINT "pk_result_entries" PRIMARY KEY("revision_no","candidate_id"),
	CONSTRAINT "ck_result_entries_normalised" CHECK (("result_entries"."normalised" is null) = ("result_entries"."normalisation_version" is null))
);
--> statement-breakpoint
CREATE TABLE "result_revisions" (
	"revision_no" integer PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"reason" text NOT NULL,
	"key_versions" jsonb NOT NULL,
	"normalisation_version" integer,
	"status" text NOT NULL,
	"publish_at" timestamp with time zone,
	"approved_at" timestamp with time zone,
	"snapshot_key" text NOT NULL,
	"snapshot_sha256" text,
	"entry_count" integer DEFAULT 0 NOT NULL,
	"changed_count" integer DEFAULT 0 NOT NULL,
	"merit_hash" text,
	"gate_evidence" jsonb,
	"supersedes" integer,
	"pipeline_run_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ck_result_revisions_kind" CHECK ("result_revisions"."kind" in ('provisional', 'final', 'correction')),
	CONSTRAINT "ck_result_revisions_status" CHECK ("result_revisions"."status" in ('building', 'draft', 'approved')),
	CONSTRAINT "ck_result_revisions_reason" CHECK (length(trim("result_revisions"."reason")) > 0),
	CONSTRAINT "ck_result_revisions_snapshot" CHECK ("result_revisions"."status" = 'building' or "result_revisions"."snapshot_sha256" is not null),
	CONSTRAINT "ck_result_revisions_publish_at" CHECK ("result_revisions"."status" <> 'approved' or "result_revisions"."publish_at" is not null),
	CONSTRAINT "ck_result_revisions_normalisation" CHECK ("result_revisions"."kind" = 'provisional' or "result_revisions"."normalisation_version" is not null)
);
--> statement-breakpoint
CREATE TABLE "scores" (
	"sheet_id" text NOT NULL,
	"shift_id" text NOT NULL,
	"key_version" integer NOT NULL,
	"read_version" integer NOT NULL,
	"raw" numeric(7, 2) NOT NULL,
	"correct" smallint NOT NULL,
	"wrong" smallint NOT NULL,
	"blank" smallint NOT NULL,
	"dropped" smallint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pk_scores" PRIMARY KEY("sheet_id","key_version"),
	CONSTRAINT "ck_scores_counts" CHECK ("scores"."correct" + "scores"."wrong" + "scores"."blank" + "scores"."dropped" = 150)
);
--> statement-breakpoint
ALTER TABLE "answer_key_items" ADD CONSTRAINT "fk_answer_key_items_key" FOREIGN KEY ("shift_id","version") REFERENCES "public"."answer_keys"("shift_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "normalisation_shift_params" ADD CONSTRAINT "normalisation_shift_params_version_normalisation_versions_version_fk" FOREIGN KEY ("version") REFERENCES "public"."normalisation_versions"("version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "normalised_marks" ADD CONSTRAINT "normalised_marks_version_normalisation_versions_version_fk" FOREIGN KEY ("version") REFERENCES "public"."normalisation_versions"("version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "normalised_marks" ADD CONSTRAINT "fk_normalised_marks_score" FOREIGN KEY ("sheet_id","key_version") REFERENCES "public"."scores"("sheet_id","key_version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pipeline_steps" ADD CONSTRAINT "pipeline_steps_run_id_pipeline_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."pipeline_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rescore_chunks" ADD CONSTRAINT "rescore_chunks_run_id_rescore_runs_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."rescore_runs"("run_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "result_entries" ADD CONSTRAINT "result_entries_revision_no_result_revisions_revision_no_fk" FOREIGN KEY ("revision_no") REFERENCES "public"."result_revisions"("revision_no") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "result_revisions" ADD CONSTRAINT "result_revisions_normalisation_version_normalisation_versions_version_fk" FOREIGN KEY ("normalisation_version") REFERENCES "public"."normalisation_versions"("version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scores" ADD CONSTRAINT "fk_scores_response" FOREIGN KEY ("sheet_id") REFERENCES "public"."responses"("sheet_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scores" ADD CONSTRAINT "fk_scores_key" FOREIGN KEY ("shift_id","key_version") REFERENCES "public"."answer_keys"("shift_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_answer_keys_key_id" ON "answer_keys" USING btree ("key_id");--> statement-breakpoint
CREATE INDEX "ix_outbox_unpublished" ON "outbox" USING btree ("seq") WHERE published_at is null;--> statement-breakpoint
CREATE INDEX "ix_outbox_trace_id" ON "outbox" USING btree ("trace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_pipeline_runs_dedupe" ON "pipeline_runs" USING btree ("dedupe_key");--> statement-breakpoint
CREATE INDEX "ix_rescore_chunks_pending" ON "rescore_chunks" USING btree ("enqueued_at") WHERE status = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "uq_rescore_runs_key" ON "rescore_runs" USING btree ("shift_id","key_version");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_responses_active_candidate" ON "responses" USING btree ("candidate_id") WHERE status = 'active';--> statement-breakpoint
CREATE INDEX "ix_responses_shift_sheet" ON "responses" USING btree ("shift_id","sheet_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_result_revisions_pipeline_run" ON "result_revisions" USING btree ("pipeline_run_id");--> statement-breakpoint
CREATE INDEX "ix_scores_shift_key" ON "scores" USING btree ("shift_id","key_version");