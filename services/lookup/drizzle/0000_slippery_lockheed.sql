CREATE TABLE "access_log" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "access_log_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"staff_user" text NOT NULL,
	"role" text NOT NULL,
	"candidate_id" text NOT NULL,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "alerts" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"severity" text NOT NULL,
	"message" text NOT NULL,
	"context" jsonb NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"acknowledged" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "candidates" (
	"candidate_id" text PRIMARY KEY NOT NULL,
	"dob_hash" text NOT NULL,
	"masked_name" text NOT NULL,
	"masked_phone" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "card_runs" (
	"run_id" text PRIMARY KEY NOT NULL,
	"total" integer NOT NULL,
	"started_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cards" (
	"card_id" text PRIMARY KEY NOT NULL,
	"candidate_id" text NOT NULL,
	"version" integer NOT NULL,
	"status" text NOT NULL,
	"qr_token" text,
	"object_key" text,
	"centre_id" text,
	"centre_name" text,
	"shift_id" text,
	"seat_no" integer,
	"masked_name" text,
	"issued_at" timestamp with time zone,
	"invalidated_at" timestamp with time zone,
	"reason" text,
	CONSTRAINT "ck_cards_status" CHECK ("cards"."status" in ('valid', 'superseded', 'withdrawn'))
);
--> statement-breakpoint
CREATE TABLE "dept_changes" (
	"department_id" text NOT NULL,
	"seq" integer NOT NULL,
	"revision_no" integer NOT NULL,
	"publish_at" timestamp with time zone NOT NULL,
	"body" jsonb NOT NULL,
	CONSTRAINT "pk_dept_changes" PRIMARY KEY("department_id","seq")
);
--> statement-breakpoint
CREATE TABLE "dept_selections" (
	"revision_no" integer NOT NULL,
	"department_id" text NOT NULL,
	"candidate_id" text NOT NULL,
	"post_code" text NOT NULL,
	"rank" integer NOT NULL,
	CONSTRAINT "pk_dept_selections" PRIMARY KEY("revision_no","department_id","candidate_id")
);
--> statement-breakpoint
CREATE TABLE "event_log" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"seq" bigserial NOT NULL,
	"version" integer NOT NULL,
	"type" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"envelope" jsonb NOT NULL,
	"applied" boolean DEFAULT false NOT NULL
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
CREATE TABLE "result_entries" (
	"revision_no" integer NOT NULL,
	"candidate_id" text NOT NULL,
	"body" jsonb NOT NULL,
	CONSTRAINT "pk_result_entries" PRIMARY KEY("revision_no","candidate_id")
);
--> statement-breakpoint
CREATE TABLE "revisions" (
	"revision_no" integer PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"reason" text NOT NULL,
	"publish_at" timestamp with time zone NOT NULL,
	"key_versions" jsonb NOT NULL,
	"normalisation_version" integer,
	"supersedes" integer,
	"snapshot_key" text NOT NULL,
	"snapshot_sha256" text NOT NULL,
	"entry_count" integer NOT NULL,
	"loaded" boolean DEFAULT false NOT NULL,
	CONSTRAINT "ck_revisions_kind" CHECK ("revisions"."kind" in ('provisional', 'final', 'correction'))
);
--> statement-breakpoint
CREATE TABLE "sheet_owners" (
	"sheet_id" text PRIMARY KEY NOT NULL,
	"candidate_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "timeline" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"candidate_id" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"type" text NOT NULL,
	"summary" jsonb NOT NULL,
	"trace_id" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX "ix_alerts_time" ON "alerts" USING btree ("occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_cards_qr_token" ON "cards" USING btree ("qr_token");--> statement-breakpoint
CREATE INDEX "ix_cards_candidate" ON "cards" USING btree ("candidate_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_event_log_seq" ON "event_log" USING btree ("seq");--> statement-breakpoint
CREATE INDEX "ix_event_log_type" ON "event_log" USING btree ("type");--> statement-breakpoint
CREATE INDEX "ix_outbox_relay_order" ON "outbox" USING btree (coalesce(priority, 5) desc,"seq") WHERE published_at is null;--> statement-breakpoint
CREATE INDEX "ix_outbox_trace_id" ON "outbox" USING btree ("trace_id");--> statement-breakpoint
CREATE INDEX "ix_timeline_candidate" ON "timeline" USING btree ("candidate_id","occurred_at");