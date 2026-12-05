import { z } from "zod";
import { CandidateIdSchema } from "./events/common.js";

/** Jobs travel in the same envelope with type `job.<queue>`. */
export const jobType = (queue: string): string => `job.${queue}`;

export const AllocationJobSchema = z.object({ kind: z.enum(["full", "amendment"]), runId: z.string().min(1) });
export const AdmitcardGenerateJobSchema = z.object({ candidateId: CandidateIdSchema, cardVersion: z.number().int().positive() });
export const ScanningIngestJobSchema = z.object({ sheetId: z.string().min(1) });
export const ScoringJobSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("rescore_chunk"), runId: z.string().min(1), chunkNo: z.number().int().nonnegative() }),
  z.object({ kind: z.literal("normalise"), pipelineRunId: z.string().min(1) }),
  z.object({
    kind: z.literal("build_revision"),
    pipelineRunId: z.string().min(1),
    kindOfRevision: z.enum(["provisional", "final", "correction"]),
    reason: z.string().min(1),
  }),
]);
export const DeliveryJobSchema = z.object({ deliveryId: z.string().min(1) });

export type AllocationJob = z.infer<typeof AllocationJobSchema>;
export type AdmitcardGenerateJob = z.infer<typeof AdmitcardGenerateJobSchema>;
export type ScanningIngestJob = z.infer<typeof ScanningIngestJobSchema>;
export type ScoringJob = z.infer<typeof ScoringJobSchema>;
export type DeliveryJob = z.infer<typeof DeliveryJobSchema>;

/** Payload schema per queue name. */
export const JOB_SCHEMAS = {
  "allocation.jobs": AllocationJobSchema,
  "admitcard.generate": AdmitcardGenerateJobSchema,
  "scanning.ingest": ScanningIngestJobSchema,
  "scoring.jobs": ScoringJobSchema,
  "notify.sms": DeliveryJobSchema,
  "notify.whatsapp": DeliveryJobSchema,
  "notify.webhook": DeliveryJobSchema,
} as const;
export type JobQueue = keyof typeof JOB_SCHEMAS;
