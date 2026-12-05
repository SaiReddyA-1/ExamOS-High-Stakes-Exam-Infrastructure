import { z } from "zod";

const StaffUserSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
  role: z.enum(["controller", "reviewer", "helpdesk", "department"]),
  departmentId: z.string().min(1).optional(),
});
export type StaffSeed = z.infer<typeof StaffUserSchema>;

// Demo logins. They are development values, listed in the README as demo credentials.
const DEFAULT_STAFF: StaffSeed[] = [
  { username: "controller", password: "dev-only-controller", role: "controller" },
  { username: "reviewer", password: "dev-only-reviewer", role: "reviewer" },
  { username: "helpdesk", password: "dev-only-helpdesk", role: "helpdesk" },
  { username: "dept1", password: "dev-only-dept1", role: "department", departmentId: "D1" },
  { username: "dept2", password: "dev-only-dept2", role: "department", departmentId: "D2" },
];

const EnvSchema = z.object({
  // JSON array of { username, password, role, departmentId? }.
  STAFF_USERS: z.string().optional(),
  LOGIN_FAIL_LIMIT: z.coerce.number().int().min(1).default(5),
  LOGIN_WINDOW_SECONDS: z.coerce.number().int().min(1).default(900),
  LOGIN_IP_FAIL_LIMIT: z.coerce.number().int().min(1).default(30),
  // Failures across this many different ids in one window raise an ops alert (date of birth spraying).
  LOGIN_SPRAY_ALERT_IDS: z.coerce.number().int().min(2).default(20),
});

export interface RegistrationConfig {
  staff: StaffSeed[];
  loginFailLimit: number;
  loginWindowSeconds: number;
  loginIpFailLimit: number;
  sprayAlertIds: number;
}

export function loadRegistrationConfig(env: NodeJS.ProcessEnv = process.env): RegistrationConfig {
  const parsed = EnvSchema.parse(env);
  const staff = parsed.STAFF_USERS === undefined ? DEFAULT_STAFF : z.array(StaffUserSchema).parse(JSON.parse(parsed.STAFF_USERS));
  return {
    staff,
    loginFailLimit: parsed.LOGIN_FAIL_LIMIT,
    loginWindowSeconds: parsed.LOGIN_WINDOW_SECONDS,
    loginIpFailLimit: parsed.LOGIN_IP_FAIL_LIMIT,
    sprayAlertIds: parsed.LOGIN_SPRAY_ALERT_IDS,
  };
}
