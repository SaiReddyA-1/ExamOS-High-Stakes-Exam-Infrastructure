import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { ScanningConfig } from "./config.js";

export interface ScanDeps {
  db: NodePgDatabase;
  cfg: ScanningConfig;
  /** crash hook for tests, same as the platform's crashPoint */
  crashPoint: (name: string) => Promise<void>;
}

export interface Rows<T> {
  rows: T[];
}
