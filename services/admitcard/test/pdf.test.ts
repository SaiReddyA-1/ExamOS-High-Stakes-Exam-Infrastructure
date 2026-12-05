import { describe, expect, it } from "vitest";
import { buildCardPdf, type CardContent } from "../src/pdf.js";
import { TINY_PNG } from "./helpers.js";

const content: CardContent = {
  name: "Asha Rao",
  candidateId: "C0000123",
  centreName: "Centre One",
  centreAddress: "1 Main Road",
  shiftId: "S1",
  shiftDate: "2026-03-01",
  reportingTime: "08:00",
  seatNo: 17,
  seatType: "general",
  cardVersion: 1,
  verifyUrl: "http://localhost:8080/verify/abcdefghijklmnopqrstuv",
  photo: TINY_PNG,
};

describe("buildCardPdf", () => {
  it("returns a one page pdf", async () => {
    const pdf = await buildCardPdf(content);
    expect(pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(pdf.length).toBeGreaterThan(1000);
    expect((pdf.toString("latin1").match(/\/Type \/Page\b/g) ?? []).length).toBe(1);
  });

  it("rejects a photo that is not an image", async () => {
    await expect(buildCardPdf({ ...content, photo: Buffer.from("not an image") })).rejects.toThrow();
  });
});
