CREATE TABLE "applications" (
	"candidate_no" bigint GENERATED ALWAYS AS IDENTITY (sequence name "applications_candidate_no_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"candidate_id" text PRIMARY KEY GENERATED ALWAYS AS ('C' || lpad(candidate_no::text, 7, '0')) STORED NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"name" text NOT NULL,
	"dob" date NOT NULL,
	"phone" text NOT NULL,
	"whatsapp_opt_in" boolean NOT NULL,
	"district_prefs" text[] NOT NULL,
	"need_ground" boolean NOT NULL,
	"need_scribe" boolean NOT NULL,
	"fee_category" text NOT NULL,
	"post_prefs" text[] NOT NULL,
	"status" text NOT NULL,
	"applied_at" timestamp with time zone NOT NULL,
	"confirmed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_applications_idempotency_key" UNIQUE("idempotency_key"),
	CONSTRAINT "ck_applications_status" CHECK ("applications"."status" in ('submitted', 'confirmed')),
	CONSTRAINT "ck_applications_fee_category" CHECK ("applications"."fee_category" in ('general', 'waived')),
	CONSTRAINT "ck_applications_district_prefs" CHECK (cardinality("applications"."district_prefs") = 3)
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
CREATE TABLE "photos" (
	"candidate_id" text NOT NULL,
	"version" integer NOT NULL,
	"object_key" text NOT NULL,
	"sha256" text NOT NULL,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pk_photos" PRIMARY KEY("candidate_id","version"),
	CONSTRAINT "ck_photos_source" CHECK ("photos"."source" in ('default', 'upload'))
);
--> statement-breakpoint
CREATE TABLE "staff_users" (
	"username" text PRIMARY KEY NOT NULL,
	"password_hash" text NOT NULL,
	"role" text NOT NULL,
	"department_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ck_staff_users_role" CHECK ("staff_users"."role" in ('controller', 'reviewer', 'helpdesk', 'department'))
);
--> statement-breakpoint
CREATE INDEX "ix_outbox_unpublished" ON "outbox" USING btree ("seq") WHERE published_at is null;--> statement-breakpoint
CREATE INDEX "ix_outbox_trace_id" ON "outbox" USING btree ("trace_id");