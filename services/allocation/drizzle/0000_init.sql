CREATE TABLE "applicants" (
	"candidate_id" text PRIMARY KEY NOT NULL,
	"district_prefs" text[] NOT NULL,
	"need_ground" boolean NOT NULL,
	"need_scribe" boolean NOT NULL,
	"applied_at" timestamp with time zone NOT NULL,
	"projected_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ck_applicants_three_prefs" CHECK (cardinality("applicants"."district_prefs") = 3)
);
--> statement-breakpoint
CREATE TABLE "assignments" (
	"assignment_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"candidate_id" text NOT NULL,
	"version" integer NOT NULL,
	"centre_id" text NOT NULL,
	"shift_id" text NOT NULL,
	"seat_no" integer NOT NULL,
	"seat_type" text NOT NULL,
	"pref_rank" smallint NOT NULL,
	"run_id" uuid NOT NULL,
	"status" text NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"superseded_at" timestamp with time zone,
	CONSTRAINT "uq_assignments_candidate_version" UNIQUE("candidate_id","version"),
	CONSTRAINT "ck_assignments_status" CHECK ("assignments"."status" in ('active', 'superseded')),
	CONSTRAINT "ck_assignments_reason" CHECK ("assignments"."reason" in ('initial', 'centre_cancelled')),
	CONSTRAINT "ck_assignments_pref_rank" CHECK ("assignments"."pref_rank" between 1 and 4),
	CONSTRAINT "ck_assignments_version" CHECK ("assignments"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "centres" (
	"centre_id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"address" text NOT NULL,
	"district" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	CONSTRAINT "ck_centres_status" CHECK ("centres"."status" in ('active', 'cancelled'))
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
CREATE TABLE "runs" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"seq" bigserial NOT NULL,
	"kind" text NOT NULL,
	"seed" integer NOT NULL,
	"dry_run" boolean DEFAULT false NOT NULL,
	"idempotency_key" text,
	"status" text NOT NULL,
	"input_hash" text,
	"result_hash" text,
	"assigned" integer DEFAULT 0 NOT NULL,
	"unplaced" integer DEFAULT 0 NOT NULL,
	"written" integer DEFAULT 0 NOT NULL,
	"superseded" integer DEFAULT 0 NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"duration_ms" integer,
	"cause" jsonb,
	"error" text,
	"trace_id" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone,
	"input_cutoff_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_runs_seq" UNIQUE("seq"),
	CONSTRAINT "uq_runs_idempotency_key" UNIQUE("idempotency_key"),
	CONSTRAINT "ck_runs_kind" CHECK ("runs"."kind" in ('full', 'amendment')),
	CONSTRAINT "ck_runs_status" CHECK ("runs"."status" in ('queued', 'running', 'completed', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "seats" (
	"centre_id" text NOT NULL,
	"shift_id" text NOT NULL,
	"seat_no" integer NOT NULL,
	"seat_type" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	CONSTRAINT "pk_seats" PRIMARY KEY("centre_id","shift_id","seat_no"),
	CONSTRAINT "uq_seats_seat_and_type" UNIQUE("centre_id","shift_id","seat_no","seat_type"),
	CONSTRAINT "ck_seats_shift" CHECK ("seats"."shift_id" in ('S1', 'S2', 'S3')),
	CONSTRAINT "ck_seats_type" CHECK ("seats"."seat_type" in ('general', 'ground', 'scribe')),
	CONSTRAINT "ck_seats_status" CHECK ("seats"."status" in ('open', 'withdrawn')),
	CONSTRAINT "ck_seats_seat_no" CHECK ("seats"."seat_no" > 0)
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"name" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "unplaced" (
	"candidate_id" text PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"reason" text NOT NULL,
	CONSTRAINT "ck_unplaced_reason" CHECK ("unplaced"."reason" in ('no_scribe_seat', 'no_ground_seat', 'no_general_seat'))
);
--> statement-breakpoint
ALTER TABLE "assignments" ADD CONSTRAINT "fk_assignments_seat" FOREIGN KEY ("centre_id","shift_id","seat_no","seat_type") REFERENCES "public"."seats"("centre_id","shift_id","seat_no","seat_type") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignments" ADD CONSTRAINT "fk_assignments_applicant" FOREIGN KEY ("candidate_id") REFERENCES "public"."applicants"("candidate_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignments" ADD CONSTRAINT "fk_assignments_run" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("run_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seats" ADD CONSTRAINT "fk_seats_centre" FOREIGN KEY ("centre_id") REFERENCES "public"."centres"("centre_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unplaced" ADD CONSTRAINT "fk_unplaced_applicant" FOREIGN KEY ("candidate_id") REFERENCES "public"."applicants"("candidate_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unplaced" ADD CONSTRAINT "fk_unplaced_run" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("run_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_assignments_active_seat" ON "assignments" USING btree ("centre_id","shift_id","seat_no") WHERE status = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "uq_assignments_active_candidate" ON "assignments" USING btree ("candidate_id") WHERE status = 'active';--> statement-breakpoint
CREATE INDEX "ix_assignments_run" ON "assignments" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "ix_centres_district" ON "centres" USING btree ("district");--> statement-breakpoint
CREATE INDEX "ix_outbox_unpublished" ON "outbox" USING btree ("seq") WHERE published_at is null;--> statement-breakpoint
CREATE INDEX "ix_outbox_trace_id" ON "outbox" USING btree ("trace_id");