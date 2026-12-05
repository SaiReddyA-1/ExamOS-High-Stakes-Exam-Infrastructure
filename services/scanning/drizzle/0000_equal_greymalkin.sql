CREATE TABLE "attendance" (
	"candidate_id" text PRIMARY KEY NOT NULL,
	"shift_id" text NOT NULL,
	"centre_id" text NOT NULL,
	"status" text NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL,
	CONSTRAINT "ck_attendance_status" CHECK ("attendance"."status" in ('present', 'absent'))
);
--> statement-breakpoint
CREATE TABLE "batches" (
	"batch_id" uuid PRIMARY KEY NOT NULL,
	"hub_id" text NOT NULL,
	"batch_ref" text NOT NULL,
	"shift_id" text NOT NULL,
	"expected" integer NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"manifest_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ck_batches_status" CHECK ("batches"."status" in ('open', 'complete'))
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
CREATE TABLE "intake" (
	"shift_id" text PRIMARY KEY NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"scoreable" integer DEFAULT 0 NOT NULL,
	"sheet_set_hash" text,
	"closed_at" timestamp with time zone,
	CONSTRAINT "ck_intake_status" CHECK ("intake"."status" in ('open', 'closed'))
);
--> statement-breakpoint
CREATE TABLE "manifest_entries" (
	"batch_id" uuid NOT NULL,
	"sheet_ref" text NOT NULL,
	"sha256" char(64) NOT NULL,
	"size" integer NOT NULL,
	"status" text DEFAULT 'missing' NOT NULL,
	"sheet_id" uuid,
	"reject_reason" text,
	CONSTRAINT "pk_manifest_entries" PRIMARY KEY("batch_id","sheet_ref"),
	CONSTRAINT "ck_manifest_entries_status" CHECK ("manifest_entries"."status" in ('missing', 'stored', 'rejected'))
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
CREATE TABLE "readings" (
	"sheet_id" uuid NOT NULL,
	"read_version" integer NOT NULL,
	"source" text NOT NULL,
	"answers" char(150) NOT NULL,
	"reviewer" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pk_readings" PRIMARY KEY("sheet_id","read_version"),
	CONSTRAINT "ck_readings_source" CHECK ("readings"."source" in ('machine', 'manual'))
);
--> statement-breakpoint
CREATE TABLE "review_items" (
	"sheet_id" uuid PRIMARY KEY NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"partial" text,
	"low_confidence" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"resolved_by" text,
	"resolution" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ck_review_items_reason" CHECK ("review_items"."reason" in ('unreadable', 'conflict')),
	CONSTRAINT "ck_review_items_status" CHECK ("review_items"."status" in ('open', 'resolved'))
);
--> statement-breakpoint
CREATE TABLE "sheets" (
	"sheet_id" uuid PRIMARY KEY NOT NULL,
	"sha256" char(64) NOT NULL,
	"object_key" text NOT NULL,
	"size" integer NOT NULL,
	"candidate_id" text,
	"shift_id" text NOT NULL,
	"first_batch_id" uuid NOT NULL,
	"first_sheet_ref" text NOT NULL,
	"status" text DEFAULT 'stored' NOT NULL,
	"read_version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ck_sheets_status" CHECK ("sheets"."status" in ('stored', 'read', 'awaiting_attendance', 'released', 'in_review', 'quarantined', 'flagged_absent', 'conflict', 'void'))
);
--> statement-breakpoint
ALTER TABLE "manifest_entries" ADD CONSTRAINT "manifest_entries_batch_id_batches_batch_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."batches"("batch_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "readings" ADD CONSTRAINT "readings_sheet_id_sheets_sheet_id_fk" FOREIGN KEY ("sheet_id") REFERENCES "public"."sheets"("sheet_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_items" ADD CONSTRAINT "review_items_sheet_id_sheets_sheet_id_fk" FOREIGN KEY ("sheet_id") REFERENCES "public"."sheets"("sheet_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_batches_hub_ref" ON "batches" USING btree ("hub_id","batch_ref");--> statement-breakpoint
CREATE INDEX "ix_batches_shift_status" ON "batches" USING btree ("shift_id","status");--> statement-breakpoint
CREATE INDEX "ix_manifest_entries_sheet" ON "manifest_entries" USING btree ("sheet_id");--> statement-breakpoint
CREATE INDEX "ix_manifest_entries_missing" ON "manifest_entries" USING btree ("batch_id") WHERE status = 'missing';--> statement-breakpoint
CREATE INDEX "ix_outbox_unpublished" ON "outbox" USING btree ("seq") WHERE published_at is null;--> statement-breakpoint
CREATE INDEX "ix_outbox_trace_id" ON "outbox" USING btree ("trace_id");--> statement-breakpoint
CREATE INDEX "ix_review_items_open" ON "review_items" USING btree ("created_at") WHERE status = 'open';--> statement-breakpoint
CREATE UNIQUE INDEX "uq_sheets_sha256" ON "sheets" USING btree ("sha256");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_sheets_candidate_scoreable" ON "sheets" USING btree ("candidate_id") WHERE status in ('read', 'awaiting_attendance', 'released');--> statement-breakpoint
CREATE INDEX "ix_sheets_shift_status" ON "sheets" USING btree ("shift_id","status");--> statement-breakpoint
CREATE INDEX "ix_sheets_candidate" ON "sheets" USING btree ("candidate_id");--> statement-breakpoint
CREATE INDEX "ix_sheets_stored" ON "sheets" USING btree ("created_at") WHERE status = 'stored';