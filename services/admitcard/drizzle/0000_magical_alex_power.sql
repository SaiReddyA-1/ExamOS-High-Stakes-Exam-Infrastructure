CREATE TABLE "admit_cards" (
	"card_id" uuid PRIMARY KEY NOT NULL,
	"candidate_id" text NOT NULL,
	"version" integer NOT NULL,
	"assignment_version" integer NOT NULL,
	"photo_version" integer NOT NULL,
	"object_key" text NOT NULL,
	"qr_token" text NOT NULL,
	"status" text NOT NULL,
	"issued_at" timestamp with time zone NOT NULL,
	"invalidated_at" timestamp with time zone,
	"invalid_reason" text,
	CONSTRAINT "ck_admit_cards_status" CHECK ("admit_cards"."status" in ('valid', 'superseded', 'withdrawn'))
);
--> statement-breakpoint
CREATE TABLE "candidates" (
	"candidate_id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"photo_version" integer NOT NULL,
	"photo_key" text NOT NULL,
	"photo_sha256" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "card_jobs" (
	"candidate_id" text NOT NULL,
	"card_version" integer NOT NULL,
	"reason" text NOT NULL,
	"priority" integer NOT NULL,
	"run_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"enqueued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"done_at" timestamp with time zone,
	"trace_id" text NOT NULL,
	"qr_token" text,
	CONSTRAINT "pk_card_jobs" PRIMARY KEY("candidate_id","card_version"),
	CONSTRAINT "ck_card_jobs_status" CHECK ("card_jobs"."status" in ('pending', 'done')),
	CONSTRAINT "ck_card_jobs_reason" CHECK ("card_jobs"."reason" in ('bulk', 'photo_updated', 'reallocated'))
);
--> statement-breakpoint
CREATE TABLE "card_runs" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"total" integer NOT NULL,
	"status" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "ck_card_runs_status" CHECK ("card_runs"."status" in ('running', 'completed'))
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
CREATE TABLE "seats" (
	"candidate_id" text PRIMARY KEY NOT NULL,
	"assignment_version" integer NOT NULL,
	"centre_id" text NOT NULL,
	"centre_name" text NOT NULL,
	"centre_address" text NOT NULL,
	"centre_district" text NOT NULL,
	"shift_id" text NOT NULL,
	"shift_date" text NOT NULL,
	"reporting_time" text NOT NULL,
	"seat_no" integer NOT NULL,
	"seat_type" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "uq_admit_cards_candidate_version" ON "admit_cards" USING btree ("candidate_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_admit_cards_qr_token" ON "admit_cards" USING btree ("qr_token");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_admit_cards_one_valid" ON "admit_cards" USING btree ("candidate_id") WHERE "admit_cards"."status" = 'valid';--> statement-breakpoint
CREATE INDEX "ix_card_jobs_pending" ON "card_jobs" USING btree ("enqueued_at") WHERE "card_jobs"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "ix_card_jobs_run" ON "card_jobs" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "ix_card_jobs_done_at" ON "card_jobs" USING btree ("done_at") WHERE "card_jobs"."done_at" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_card_runs_one_running" ON "card_runs" USING btree ("status") WHERE "card_runs"."status" = 'running';--> statement-breakpoint
CREATE INDEX "ix_outbox_unpublished" ON "outbox" USING btree ("seq") WHERE published_at is null;--> statement-breakpoint
CREATE INDEX "ix_outbox_trace_id" ON "outbox" USING btree ("trace_id");