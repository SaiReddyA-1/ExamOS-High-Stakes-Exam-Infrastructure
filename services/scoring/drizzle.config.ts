import { defineConfig } from "drizzle-kit";

// Only used by `npm run db:generate`; migrations run at process start through runMigrations.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
});
