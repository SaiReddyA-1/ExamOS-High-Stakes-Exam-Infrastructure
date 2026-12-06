import type { IconName } from "./icons";

export type Tone = "success" | "warning" | "danger" | "info" | "neutral";

export interface StatusLook {
  tone: Tone;
  icon: IconName;
  label: string;
}

/** Fixed vocabulary: every status is an icon, a word and a colour. */
export const STATUS: Record<string, StatusLook> = {
  queued: { tone: "neutral", icon: "clock", label: "Queued" },
  generating: { tone: "info", icon: "progress", label: "Generating" },
  ready: { tone: "success", icon: "check", label: "Ready" },
  done: { tone: "success", icon: "check", label: "Done" },
  current: { tone: "info", icon: "progress", label: "In progress" },
  waiting: { tone: "neutral", icon: "clock", label: "Not yet" },
  superseded: { tone: "warning", icon: "replace", label: "Replaced" },
  withdrawn: { tone: "danger", icon: "cross", label: "Withdrawn" },
  failed: { tone: "danger", icon: "cross", label: "Failed" },
  valid: { tone: "success", icon: "check", label: "Valid" },
  selected: { tone: "success", icon: "check", label: "Selected" },
  notSelected: { tone: "neutral", icon: "cross", label: "Not selected" },
};
