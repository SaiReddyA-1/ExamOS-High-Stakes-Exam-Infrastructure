CREATE TABLE "contacts" (
	"candidate_id" text PRIMARY KEY NOT NULL,
	"phone" text NOT NULL,
	"whatsapp_opt_in" boolean NOT NULL
);
--> statement-breakpoint
CREATE TABLE "deliveries" (
	"delivery_id" uuid PRIMARY KEY NOT NULL,
	"notification_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"client_ref" text NOT NULL,
	"priority" integer NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"sending_at" timestamp with time zone,
	"accepted_at" timestamp with time zone,
	"confirm_by" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"next_poll_at" timestamp with time zone,
	"enqueued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ck_deliveries_channel" CHECK ("deliveries"."channel" in ('sms', 'whatsapp')),
	CONSTRAINT "ck_deliveries_status" CHECK ("deliveries"."status" in ('queued', 'sending', 'accepted', 'delivered', 'unconfirmed', 'failed'))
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
CREATE TABLE "notifications" (
	"notification_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seq" bigserial NOT NULL,
	"candidate_id" text NOT NULL,
	"kind" text NOT NULL,
	"ref" text NOT NULL,
	"priority" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ck_notifications_kind" CHECK ("notifications"."kind" in ('result', 'result_corrected', 'admit_card_reissued'))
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
CREATE TABLE "revision_plans" (
	"revision_no" integer PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"publish_at" timestamp with time zone NOT NULL,
	"snapshot_key" text NOT NULL,
	"snapshot_sha256" text NOT NULL,
	"snapshot_count" integer NOT NULL,
	"status" text DEFAULT 'waiting' NOT NULL,
	"claimed_at" timestamp with time zone,
	"planned_at" timestamp with time zone,
	"error" text,
	CONSTRAINT "ck_revision_plans_kind" CHECK ("revision_plans"."kind" in ('provisional', 'final', 'correction')),
	CONSTRAINT "ck_revision_plans_status" CHECK ("revision_plans"."status" in ('waiting', 'planning', 'planned', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_notification_id_notifications_notification_id_fk" FOREIGN KEY ("notification_id") REFERENCES "public"."notifications"("notification_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_deliveries_channel" ON "deliveries" USING btree ("notification_id","channel");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_deliveries_client_ref" ON "deliveries" USING btree ("client_ref");--> statement-breakpoint
CREATE INDEX "ix_deliveries_due" ON "deliveries" USING btree ("confirm_by") WHERE "deliveries"."status" = 'accepted';--> statement-breakpoint
CREATE INDEX "ix_deliveries_open" ON "deliveries" USING btree ("status") WHERE "deliveries"."status" in ('queued', 'sending');--> statement-breakpoint
CREATE UNIQUE INDEX "uq_notifications_subject" ON "notifications" USING btree ("candidate_id","kind","ref");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_notifications_seq" ON "notifications" USING btree ("seq");--> statement-breakpoint
CREATE INDEX "ix_notifications_candidate" ON "notifications" USING btree ("candidate_id");--> statement-breakpoint
CREATE INDEX "ix_outbox_relay_order" ON "outbox" USING btree (coalesce(priority, 5) desc,"seq") WHERE published_at is null;--> statement-breakpoint
CREATE INDEX "ix_outbox_trace_id" ON "outbox" USING btree ("trace_id");