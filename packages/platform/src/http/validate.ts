import type { z } from "zod";

/** Parses an external input with zod; a ZodError becomes 400 VALIDATION in the error handler. */
export function parse<S extends z.ZodType>(schema: S, input: unknown): z.infer<S> {
  return schema.parse(input);
}
