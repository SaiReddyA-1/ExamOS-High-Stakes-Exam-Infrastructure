import type { z } from "zod";
import { ApplicationConfirmedSchema, ApplicationSubmittedSchema, PhotoUpdatedSchema } from "./registration.js";
import { FeePaidSchema, ObjectionFeePaidSchema, RefundCompletedSchema } from "./payments.js";
import { AllocationCompletedSchema, CentreCancelledSchema, SeatAssignedSchema } from "./allocation.js";
import {
  AdmitcardInvalidatedSchema, AdmitcardIssuedV1Schema, AdmitcardIssuedV2Schema, AdmitcardRunStartedSchema,
} from "./admitcard.js";
import {
  IntakeClosedSchema, SheetFlaggedSchema, SheetQuarantinedSchema, SheetReadSchema, SheetReceivedSchema,
  SheetReviewRequiredSchema, SheetReviewResolvedSchema,
} from "./scanning.js";
import {
  KeyPublishedSchema, ObjectionCreatedSchema, ObjectionResolvedSchema, RescoreCompletedSchema,
  ResultRevisionApprovedSchema, SelectionChangedSchema,
} from "./scoring.js";
import { NotificationDeliveredSchema } from "./notifications.js";
import { OpsAlertSchema } from "./ops.js";

const sha = "a".repeat(64);
const photo = { version: 1, objectKey: "C0000123/v1.png", sha256: sha };
const at = "2026-12-20T10:00:00+05:30";
const answers = "ABCD".repeat(37) + "A-";

export interface CatalogueEntry {
  type: string; version: number; producer: string; schema: z.ZodType; example: unknown;
}

/** Every event with a valid example. Used by the tests and by docs/events.md. */
export const EVENT_CATALOGUE: CatalogueEntry[] = [
  { type: "application.submitted", version: 1, producer: "registration", schema: ApplicationSubmittedSchema,
    example: { candidateId: "C0000123", feeCategory: "general", appliedAt: at } },
  { type: "application.confirmed", version: 1, producer: "registration", schema: ApplicationConfirmedSchema,
    example: {
      candidateId: "C0000123", name: "Asha Test", dob: "2000-05-17", phone: "9000012345", whatsappOptIn: true,
      districtPrefs: ["Pune", "Nashik", "Nagpur"], needs: { groundFloor: false, scribe: false }, appliedAt: at, photo,
      postPrefs: ["P01"],
    } },
  { type: "photo.updated", version: 1, producer: "registration", schema: PhotoUpdatedSchema,
    example: { candidateId: "C0000123", photo: { ...photo, version: 2 } } },
  { type: "fee.paid", version: 1, producer: "payments", schema: FeePaidSchema,
    example: { candidateId: "C0000123", orderId: "o-1", attemptId: "a-1", amountPaise: 50000, method: "gateway", gatewayTxnId: "g-1" } },
  { type: "objection.fee.paid", version: 1, producer: "payments", schema: ObjectionFeePaidSchema,
    example: { objectionId: "ob-1", candidateId: "C0000123", orderId: "o-2", amountPaise: 20000 } },
  { type: "refund.completed", version: 1, producer: "payments", schema: RefundCompletedSchema,
    example: { refundId: "r-1", objectionId: null, candidateId: "C0000123", amountPaise: 50000, gatewayRefundId: "gr-1" } },
  { type: "allocation.completed", version: 1, producer: "allocation", schema: AllocationCompletedSchema,
    example: { runId: "run-1", kind: "full", inputHash: sha, resultHash: sha, assigned: 10, unplaced: 1 } },
  { type: "seat.assigned", version: 1, producer: "allocation", schema: SeatAssignedSchema,
    example: {
      candidateId: "C0000123", assignmentVersion: 1,
      centre: { id: "CEN01", name: "Test Centre", address: "1 Test Road", district: "Pune" },
      shift: { id: "S1", date: "2026-12-20", reportingTime: "08:00" }, seatNo: 7, seatType: "general",
      reason: "initial", runId: "run-1", previous: null,
    } },
  { type: "centre.cancelled", version: 1, producer: "allocation", schema: CentreCancelledSchema,
    example: { centreId: "CEN01", reason: "flood", affected: 120 } },
  { type: "admitcard.run.started", version: 1, producer: "admitcard", schema: AdmitcardRunStartedSchema,
    example: { runId: "ar-1", total: 3000 } },
  { type: "admitcard.issued", version: 1, producer: "admitcard", schema: AdmitcardIssuedV1Schema,
    example: {
      cardId: "card-1", candidateId: "C0000123", cardVersion: 1, assignmentVersion: 1, photoVersion: 1,
      objectKey: "C0000123/v1.pdf", qrToken: "qr-token-1", reason: "bulk", centreId: "CEN01", centreName: "Test Centre",
      shiftId: "S1", seatNo: 7, maskedName: "A*** T***", issuedAt: at,
    } },
  { type: "admitcard.issued", version: 2, producer: "admitcard", schema: AdmitcardIssuedV2Schema,
    example: {
      card: { id: "card-1", version: 1, objectKey: "C0000123/v1.pdf", qrToken: "qr-token-1", issuedAt: at },
      candidate: { id: "C0000123", maskedName: "A*** T***" },
      seat: { centreId: "CEN01", centreName: "Test Centre", shiftId: "S1", seatNo: 7, assignmentVersion: 1 },
      photoVersion: 1, cause: "bulk",
    } },
  { type: "admitcard.invalidated", version: 1, producer: "admitcard", schema: AdmitcardInvalidatedSchema,
    example: { cardId: "card-1", candidateId: "C0000123", cardVersion: 1, status: "superseded", reason: "reallocated", at } },
  { type: "sheet.received", version: 1, producer: "scanning", schema: SheetReceivedSchema,
    example: { sheetId: "sh-1", candidateId: null, shiftId: "S1", batchId: "b-1", hubId: "hub-1", objectKey: "sh-1.bin", sha256: sha } },
  { type: "sheet.read", version: 1, producer: "scanning", schema: SheetReadSchema,
    example: { sheetId: "sh-1", candidateId: "C0000123", shiftId: "S1", answers, source: "machine", objectKey: "sh-1.bin", sha256: sha, readVersion: 1 } },
  { type: "sheet.review.required", version: 1, producer: "scanning", schema: SheetReviewRequiredSchema,
    example: { sheetId: "sh-1", candidateId: null, shiftId: "S1", reason: "unreadable" } },
  { type: "sheet.review.resolved", version: 1, producer: "scanning", schema: SheetReviewResolvedSchema,
    example: { sheetId: "sh-1", outcome: "void", reason: "blank sheet" } },
  { type: "sheet.quarantined", version: 1, producer: "scanning", schema: SheetQuarantinedSchema,
    example: { sheetRef: "ref-9", batchId: "b-1", hubId: "hub-1", reason: "corrupt" } },
  { type: "sheet.flagged", version: 1, producer: "scanning", schema: SheetFlaggedSchema,
    example: { sheetId: "sh-1", candidateId: "C0000123", reason: "marked_absent" } },
  { type: "intake.closed", version: 1, producer: "scanning", schema: IntakeClosedSchema,
    example: { shiftId: "S1", scoreableSheets: 990, sheetSetHash: sha } },
  { type: "key.published", version: 1, producer: "scoring", schema: KeyPublishedSchema,
    example: {
      shiftId: "S1", keyVersion: 2, kind: "final", reason: "challenge upheld",
      changes: [{ questionNo: 12, before: { accepted: ["B"], dropped: false }, after: { accepted: ["B", "C"], dropped: false } }],
    } },
  { type: "objection.created", version: 1, producer: "scoring", schema: ObjectionCreatedSchema,
    example: { objectionId: "ob-1", candidateId: "C0000123", amountPaise: 20000 } },
  { type: "objection.resolved", version: 1, producer: "scoring", schema: ObjectionResolvedSchema,
    example: { objectionId: "ob-1", candidateId: "C0000123", outcome: "upheld", keyVersion: 2 } },
  { type: "rescore.completed", version: 1, producer: "scoring", schema: RescoreCompletedSchema,
    example: { runId: "rs-1", shiftId: "S1", keyVersion: 2, sheets: 990 } },
  { type: "result.revision.approved", version: 1, producer: "scoring", schema: ResultRevisionApprovedSchema,
    example: {
      revisionNo: 2, kind: "final", reason: "final keys applied", publishAt: at,
      snapshot: { objectKey: "revisions/2.ndjson", sha256: sha, count: 2970 },
      keyVersions: { S1: 2, S2: 2, S3: 1 }, normalisationVersion: 1, supersedes: 1, changedCount: 40,
    } },
  { type: "selection.changed", version: 1, producer: "scoring", schema: SelectionChangedSchema,
    example: {
      departmentId: "DEPT1", seq: 1, revisionNo: 2, reason: "final keys applied", publishAt: at,
      added: [{ candidateId: "C0000123", postCode: "P01", rank: 5 }], removed: [{ candidateId: "C0000124", postCode: "P01" }],
    } },
  { type: "notification.delivered", version: 1, producer: "notifications", schema: NotificationDeliveredSchema,
    example: { notificationId: "n-1", candidateId: "C0000123", kind: "result", channel: "sms" } },
  { type: "ops.alert", version: 1, producer: "ops", schema: OpsAlertSchema,
    example: { code: "DEAD_LETTER", severity: "critical", message: "message dead-lettered", context: { queue: "scoring.jobs" } } },
];
