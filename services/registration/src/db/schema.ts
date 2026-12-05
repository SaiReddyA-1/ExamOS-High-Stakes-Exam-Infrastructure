import { sql } from "drizzle-orm";
import { bigint, boolean, check, date, integer, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

export { inboxTable, outboxTable } from "@ph/platform";

const at = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export const applications = pgTable(
  "applications",
  {
    // The sequence behind the id: an identity column, so /control/reset restarts it with the table.
    candidateNo: bigint("candidate_no", { mode: "number" }).generatedAlwaysAsIdentity().notNull(),
    candidateId: text("candidate_id")
      .primaryKey()
      .generatedAlwaysAs(sql`'C' || lpad(candidate_no::text, 7, '0')`),
    idempotencyKey: text("idempotency_key").notNull().unique("uq_applications_idempotency_key"),
    // sha256 of the canonical request body, so the same key with a different body is refused.
    requestHash: text("request_hash").notNull(),
    name: text("name").notNull(),
    dob: date("dob", { mode: "string" }).notNull(),
    phone: text("phone").notNull(),
    whatsappOptIn: boolean("whatsapp_opt_in").notNull(),
    districtPrefs: text("district_prefs").array().notNull(),
    needGround: boolean("need_ground").notNull(),
    needScribe: boolean("need_scribe").notNull(),
    feeCategory: text("fee_category").notNull(),
    postPrefs: text("post_prefs").array().notNull(),
    status: text("status").notNull(),
    appliedAt: at("applied_at").notNull(),
    confirmedAt: at("confirmed_at"),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    check("ck_applications_status", sql`${t.status} in ('submitted', 'confirmed')`),
    check("ck_applications_fee_category", sql`${t.feeCategory} in ('general', 'waived')`),
    check("ck_applications_district_prefs", sql`cardinality(${t.districtPrefs}) = 3`),
  ],
);

export const photos = pgTable(
  "photos",
  {
    candidateId: text("candidate_id").notNull(),
    version: integer("version").notNull(),
    objectKey: text("object_key").notNull(),
    sha256: text("sha256").notNull(),
    // "default" is the generated placeholder stored at application time.
    source: text("source").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "pk_photos", columns: [t.candidateId, t.version] }),
    check("ck_photos_source", sql`${t.source} in ('default', 'upload')`),
  ],
);

export const staffUsers = pgTable(
  "staff_users",
  {
    username: text("username").primaryKey(),
    passwordHash: text("password_hash").notNull(),
    role: text("role").notNull(),
    departmentId: text("department_id"),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [check("ck_staff_users_role", sql`${t.role} in ('controller', 'reviewer', 'helpdesk', 'department')`)],
);
