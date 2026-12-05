interface PgLike {
  code?: string;
  constraint?: string;
  cause?: unknown;
}

/** The constraint name of a unique violation (PostgreSQL 23505), looking through Drizzle's wrapper error; undefined for anything else. */
export function uniqueViolationOf(err: unknown): string | undefined {
  let current: unknown = err;
  for (let depth = 0; depth < 4 && current !== undefined && current !== null; depth += 1) {
    const e = current as PgLike;
    if (e.code === "23505") return e.constraint ?? "unknown";
    current = e.cause;
  }
  return undefined;
}
