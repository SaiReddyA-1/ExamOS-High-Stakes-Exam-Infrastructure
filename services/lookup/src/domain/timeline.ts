import type { Envelope } from "@ph/contracts";

export interface TimelineFact {
  candidateId: string;
  summary: Record<string, unknown>;
}

type Payload = Record<string, unknown>;

/**
 * What a candidate may see about one event. Small, explicit field lists: never the payload as it came
 * (no answers, phone, date of birth, or marks). Returns null for events that belong to no candidate timeline.
 * Sheet events that carry only a sheet id are resolved by the caller (see `ownerOf`).
 */
export function timelineFact(env: Envelope, ownerOf: (sheetId: string) => string | null): TimelineFact | null {
  const p = env.payload as Payload;
  const id = typeof p.candidateId === "string" ? p.candidateId : null;
  switch (env.type) {
    case "application.confirmed":
      return id ? { candidateId: id, summary: {} } : null;
    case "photo.updated": {
      const photo = p.photo as Payload | undefined;
      return id ? { candidateId: id, summary: { photoVersion: photo?.version ?? null } } : null;
    }
    case "fee.paid":
      return id ? { candidateId: id, summary: { orderId: p.orderId, method: p.method, amountPaise: p.amountPaise } } : null;
    case "refund.completed":
      return id ? { candidateId: id, summary: { refundId: p.refundId, objectionId: p.objectionId, amountPaise: p.amountPaise } } : null;
    case "seat.assigned": {
      const centre = p.centre as Payload;
      const shift = p.shift as Payload;
      return id
        ? {
            candidateId: id,
            summary: {
              assignmentVersion: p.assignmentVersion,
              centreId: centre.id,
              centreName: centre.name,
              address: centre.address,
              district: centre.district,
              shiftId: shift.id,
              date: shift.date,
              reportingTime: shift.reportingTime,
              seatNo: p.seatNo,
              seatType: p.seatType,
              reason: p.reason,
            },
          }
        : null;
    }
    case "sheet.received":
    case "sheet.read":
    case "sheet.review.required":
      return id ? { candidateId: id, summary: { sheetId: p.sheetId, shiftId: p.shiftId, source: p.source ?? null, reason: p.reason ?? null } } : null;
    case "sheet.review.resolved": {
      const owner = typeof p.sheetId === "string" ? ownerOf(p.sheetId) : null;
      return owner ? { candidateId: owner, summary: { sheetId: p.sheetId, outcome: p.outcome } } : null;
    }
    case "sheet.flagged":
      return id ? { candidateId: id, summary: { sheetId: p.sheetId, reason: p.reason } } : null;
    case "objection.resolved":
      return id ? { candidateId: id, summary: { objectionId: p.objectionId, outcome: p.outcome, keyVersion: p.keyVersion } } : null;
    case "notification.delivered":
      return id ? { candidateId: id, summary: { notificationId: p.notificationId, kind: p.kind, channel: p.channel } } : null;
    default:
      return null;
  }
}
