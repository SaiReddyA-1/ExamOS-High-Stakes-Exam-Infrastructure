import { z } from "zod";

/** Normalisation parameters (mean, sd) are stored with 6 decimal places. */
export const PARAM_SCALE = 6;
/** Marks have 2 decimal places; in TypeScript a raw mark is an integer number of hundredths. */
export const MARK_SCALE = 2;
/** The one rounding rule of the arithmetic contract. */
export const ROUNDING = "half-away-from-zero" as const;

/** A decimal string with exactly 2 places, for example "72.25" or "-0.25". */
export const Decimal2Schema = z.string().regex(/^-?\d+\.\d{2}$/);
/** A decimal string with exactly 6 places, for example "61.234500". */
export const Decimal6Schema = z.string().regex(/^-?\d+\.\d{6}$/);
/** A marking scheme value: at most 2 places, for example "1", "-0.25", "0". */
export const MarkingValueSchema = z.string().regex(/^-?\d+(\.\d{1,2})?$/);

export type Decimal2 = z.infer<typeof Decimal2Schema>;
export type Decimal6 = z.infer<typeof Decimal6Schema>;
export type MarkingValue = z.infer<typeof MarkingValueSchema>;

export const MarkingSchemeSchema = z.object({
  correct: MarkingValueSchema,
  wrong: MarkingValueSchema,
  blank: MarkingValueSchema,
});
export type MarkingScheme = z.infer<typeof MarkingSchemeSchema>;
export const DEFAULT_MARKING: MarkingScheme = { correct: "1", wrong: "-0.25", blank: "0" };

export const ParamsSchema = z.object({ mean: Decimal6Schema, sd: Decimal6Schema });
export type Params = z.infer<typeof ParamsSchema>;
