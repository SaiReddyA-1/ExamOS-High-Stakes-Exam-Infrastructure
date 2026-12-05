import { describe, expect, it } from "vitest";
import { approvalBlockers, type ApprovalFacts } from "../src/domain/approval.js";

const ok: ApprovalFacts = {
  revisionNo: 2, baseRevision: 1, keyVersions: { S1: 2, S2: 2, S3: 2 }, lastApproved: 1,
  latestKeys: { S1: 2, S2: 2, S3: 2 }, liveEarlier: [],
};

describe("approvalBlockers", () => {
  it("passes the next revision, diffed against the last approved one, on the latest keys", () => {
    expect(approvalBlockers(ok)).toEqual([]);
    expect(approvalBlockers({ ...ok, revisionNo: 1, baseRevision: null, lastApproved: null, keyVersions: { S1: 2, S2: 2, S3: 2 } })).toEqual([]);
  });

  it("refuses a draft whose base is not the last approved revision", () => {
    const b = approvalBlockers({ ...ok, revisionNo: 3, baseRevision: 1, lastApproved: 2 });
    expect(b.map((x) => x.gate)).toEqual(["base"]);
  });

  it("refuses a revision older than the approved one", () => {
    const b = approvalBlockers({ ...ok, revisionNo: 2, baseRevision: 1, lastApproved: 3 });
    expect(b.map((x) => x.gate)).toContain("order");
  });

  it("refuses to skip a live earlier draft", () => {
    const b = approvalBlockers({ ...ok, revisionNo: 3, liveEarlier: [2] });
    expect(b).toEqual([{ gate: "order", detail: "revision 2 comes first and is still waiting for a decision" }]);
  });

  it("refuses a revision built on an older key version, and names the shift", () => {
    const b = approvalBlockers({ ...ok, latestKeys: { S1: 3, S2: 2, S3: 2 } });
    expect(b).toEqual([{ gate: "key", detail: "S1: built on key v2, the latest is v3" }]);
  });
});
