// G1, scenario 7 seed 1 r3: the hub sent only the files scanning reported missing, so hub B's batch "sent three
// times" reached scanning at most twice per sheet and the duplicate fault did not happen. resendAll sends all.
import { describe, expect, it } from "vitest";
import { filesToSend } from "../src/lib/hub-send.js";

const files = ["A-1", "A-2", "A-3"].map((sheetRef) => ({ sheetRef }));

describe("hub files to send", () => {
  it("sends only the missing files by default (per-file resume)", () => {
    expect(filesToSend(files, ["A-2"], false).map((f) => f.sheetRef)).toEqual(["A-2"]);
    expect(filesToSend(files, [], false)).toEqual([]);
  });
  it("sends every file when told to resend the whole batch, even when nothing is missing", () => {
    expect(filesToSend(files, [], true).map((f) => f.sheetRef)).toEqual(["A-1", "A-2", "A-3"]);
  });
});
