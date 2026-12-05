CREATE TABLE "callbacks" (
	"callback_id" text PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"attempt_id" uuid NOT NULL,
	"payload" jsonb NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "discrepancies" (
	"id" uuid PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"attempt_id" uuid,
	"seen" text NOT NULL,
	"claimed_status" text NOT NULL,
	"detail" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"resolved" boolean DEFAULT false NOT NULL,
	CONSTRAINT "ck_discrepancies_seen" CHECK ("discrepancies"."seen" in ('callback', 'status_query'))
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
CREATE TABLE "ledger" (
	"entry_id" bigserial PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"attempt_id" uuid,
	"refund_id" uuid,
	"kind" text NOT NULL,
	"amount_paise" integer NOT NULL,
	"source" text NOT NULL,
	"gateway_ref" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ck_ledger_kind" CHECK ("ledger"."kind" in ('charge', 'refund', 'waiver')),
	CONSTRAINT "ck_ledger_source" CHECK ("ledger"."source" in ('callback', 'status_query', 'sync_response', 'system'))
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"order_id" uuid PRIMARY KEY NOT NULL,
	"purpose" text NOT NULL,
	"ref" text NOT NULL,
	"candidate_id" text NOT NULL,
	"amount_paise" integer NOT NULL,
	"status" text NOT NULL,
	"paid_attempt_id" uuid,
	"paid_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ck_orders_purpose" CHECK ("orders"."purpose" in ('exam_fee', 'objection_fee')),
	CONSTRAINT "ck_orders_status" CHECK ("orders"."status" in ('created', 'pending', 'paid', 'waived')),
	CONSTRAINT "ck_orders_amount" CHECK ("orders"."amount_paise" >= 0)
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
CREATE TABLE "payment_attempts" (
	"attempt_id" uuid PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"attempt_no" integer NOT NULL,
	"status" text NOT NULL,
	"amount_paise" integer NOT NULL,
	"gateway_txn_id" text,
	"trace_id" text NOT NULL,
	"next_check_at" timestamp with time zone,
	"check_attempts" integer DEFAULT 0 NOT NULL,
	"not_found_checks" integer DEFAULT 0 NOT NULL,
	"created_real_ms" bigint NOT NULL,
	"settled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ck_attempts_status" CHECK ("payment_attempts"."status" in ('pending', 'succeeded', 'failed', 'surplus'))
);
--> statement-breakpoint
CREATE TABLE "refunds" (
	"refund_id" uuid PRIMARY KEY NOT NULL,
	"objection_id" text,
	"surplus_attempt_id" uuid,
	"order_id" uuid NOT NULL,
	"candidate_id" text NOT NULL,
	"amount_paise" integer NOT NULL,
	"status" text NOT NULL,
	"gateway_refund_id" text,
	"next_attempt_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"trace_id" text NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ck_refunds_one_target" CHECK (("refunds"."objection_id" is null) <> ("refunds"."surplus_attempt_id" is null)),
	CONSTRAINT "ck_refunds_status" CHECK ("refunds"."status" in ('requested', 'sent', 'completed'))
);
--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD CONSTRAINT "fk_attempts_order" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("order_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "fk_refunds_order" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("order_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_ledger_charge_attempt" ON "ledger" USING btree ("attempt_id") WHERE kind = 'charge';--> statement-breakpoint
CREATE UNIQUE INDEX "uq_ledger_refund" ON "ledger" USING btree ("refund_id") WHERE kind = 'refund';--> statement-breakpoint
CREATE UNIQUE INDEX "uq_ledger_waiver_order" ON "ledger" USING btree ("order_id") WHERE kind = 'waiver';--> statement-breakpoint
CREATE UNIQUE INDEX "uq_orders_purpose_ref" ON "orders" USING btree ("purpose","ref");--> statement-breakpoint
CREATE INDEX "ix_orders_candidate" ON "orders" USING btree ("candidate_id");--> statement-breakpoint
CREATE INDEX "ix_outbox_unpublished" ON "outbox" USING btree ("seq") WHERE published_at is null;--> statement-breakpoint
CREATE INDEX "ix_outbox_trace_id" ON "outbox" USING btree ("trace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_attempts_order_no" ON "payment_attempts" USING btree ("order_id","attempt_no");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_attempts_one_pending" ON "payment_attempts" USING btree ("order_id") WHERE status = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "uq_attempts_one_succeeded" ON "payment_attempts" USING btree ("order_id") WHERE status = 'succeeded';--> statement-breakpoint
CREATE UNIQUE INDEX "uq_attempts_gateway_txn" ON "payment_attempts" USING btree ("gateway_txn_id") WHERE gateway_txn_id is not null;--> statement-breakpoint
CREATE INDEX "ix_attempts_due" ON "payment_attempts" USING btree ("next_check_at") WHERE status = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "uq_refunds_objection" ON "refunds" USING btree ("objection_id") WHERE objection_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_refunds_surplus_attempt" ON "refunds" USING btree ("surplus_attempt_id") WHERE surplus_attempt_id is not null;