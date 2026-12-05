import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { registerReset } from "@ph/platform";
import type { StaffSeed } from "./config.js";
import { clearAllLimiterKeys } from "./auth/login-limiter.js";
import { seedStaff } from "./auth/staff.js";

// Registration has no invariant of its own in the list of ten (marks, seats and money live elsewhere), so there is no self-check here.
// What it registers is the reset: tables are truncated by the platform, then staff logins are seeded again and the limiter forgets old failures.
export function registerRegistrationReset(db: NodePgDatabase, staff: StaffSeed[]): void {
  registerReset(async () => {
    await clearAllLimiterKeys();
    await seedStaff(db, staff);
  });
}
