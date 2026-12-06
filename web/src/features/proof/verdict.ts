import type { StatusLook } from "../../design";
import type { Verdict } from "./types";

/** Verdicts of the runner: always an icon, a word and a colour. */
export const VERDICT: Record<Verdict, StatusLook> = {
  PASS: { tone: "success", icon: "check", label: "PASS" },
  FAIL: { tone: "danger", icon: "cross", label: "FAIL" },
  BLOCKED: { tone: "warning", icon: "alert", label: "BLOCKED" },
  NA: { tone: "neutral", icon: "info", label: "NA" },
};

export type LiveState = "holds" | "violated" | "unchecked" | "unreachable";

/** Live invariant states. "Holds" needs rows actually checked; nothing else can produce a pass. */
export const LIVE: Record<LiveState, StatusLook> = {
  holds: { tone: "success", icon: "check", label: "Holds" },
  violated: { tone: "danger", icon: "cross", label: "Violated" },
  unchecked: { tone: "neutral", icon: "info", label: "Not checked" },
  unreachable: { tone: "warning", icon: "alert", label: "Unreachable" },
};

export const RUN_LOOK = {
  PASS: VERDICT.PASS,
  FAIL: VERDICT.FAIL,
  INFRA: { tone: "warning", icon: "alert", label: "INFRA" },
  UNKNOWN: VERDICT.NA,
} as const satisfies Record<string, StatusLook>;
