// The exam timetable printed on admit cards. One exam per installation (PLAN A.3 Q16), so it is
// fixed data here rather than an endpoint; changing a date is a code change with a review.
import type { ShiftId } from "./types.js";

export interface ShiftSlot {
  date: string;
  reportingTime: string;
}

export const EXAM_SCHEDULE: Readonly<Record<ShiftId, ShiftSlot>> = {
  S1: { date: "2027-01-17", reportingTime: "08:00" },
  S2: { date: "2027-01-17", reportingTime: "13:00" },
  S3: { date: "2027-01-18", reportingTime: "08:00" },
};
