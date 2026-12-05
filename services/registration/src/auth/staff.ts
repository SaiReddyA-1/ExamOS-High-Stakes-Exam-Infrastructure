import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { logger } from "@ph/platform";
import type { StaffSeed } from "../config.js";
import { hashPassword } from "../domain/password.js";
import { staffUsers } from "../db/schema.js";

/** Seeds staff logins from STAFF_USERS. Safe to run again: the password and role are updated in place. */
export async function seedStaff(db: NodePgDatabase, staff: StaffSeed[]): Promise<void> {
  for (const user of staff) {
    const passwordHash = await hashPassword(user.password);
    await db
      .insert(staffUsers)
      .values({ username: user.username, passwordHash, role: user.role, departmentId: user.departmentId ?? null })
      .onConflictDoUpdate({
        target: staffUsers.username,
        set: { passwordHash, role: user.role, departmentId: user.departmentId ?? null },
      });
  }
  logger.info({ count: staff.length }, "staff users seeded");
}
