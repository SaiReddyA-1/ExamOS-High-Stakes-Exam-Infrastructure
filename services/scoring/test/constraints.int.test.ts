import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPool, initTestPlatform, resetScoring } from "./helpers.js";

// Each constraint that protects an invariant, tried directly: the database must refuse.
initTestPlatform();
const pool = createPool();
const A = "A".repeat(150);

async function refused(sql: string, params: unknown[] = []): Promise<string> {
  try {
    await pool.query(sql, params);
  } catch (err) {
    return (err as { constraint?: string; code?: string }).constraint ?? (err as { code?: string }).code ?? "error";
  }
  throw new Error(`the database accepted: ${sql}`);
}

beforeAll(async () => {
  await resetScoring();
  await pool.query(`insert into answer_keys (shift_id, version, key_id, kind, reason, marking, changes, published_at)
    values ('S1', 1, gen_random_uuid(), 'provisional', 'k', '{"correct":"1","wrong":"-0.25","blank":"0"}', '[]', now())`);
  await pool.query(`insert into responses (sheet_id, candidate_id, shift_id, answers, image_key, image_sha256, read_version, source)
    values ('s-1', 'C0000001', 'S1', $1, 'k', 'h', 1, 'machine')`, [A]);
  await pool.query(`insert into scores (sheet_id, shift_id, key_version, read_version, raw, correct, wrong, blank, dropped)
    values ('s-1', 'S1', 1, 1, 150, 150, 0, 0, 0)`);
});

afterAll(async () => {
  await resetScoring();
  await pool.end();
});

describe("constraints", () => {
  it("INV4: a sheet is never scored twice against one key version", async () => {
    expect(await refused(`insert into scores (sheet_id, shift_id, key_version, read_version, raw, correct, wrong, blank, dropped)
      values ('s-1', 'S1', 1, 1, 10, 10, 0, 140, 0)`)).toBe("pk_scores");
  });

  it("INV4: one active sheet per candidate", async () => {
    expect(await refused(`insert into responses (sheet_id, candidate_id, shift_id, answers, image_key, image_sha256, read_version, source)
      values ('s-2', 'C0000001', 'S1', $1, 'k', 'h', 1, 'machine')`, [A])).toBe("uq_responses_active_candidate");
  });

  it("INV4: one rescore run per key version", async () => {
    await pool.query(`insert into rescore_runs (run_id, shift_id, key_version, total_chunks, status) values (gen_random_uuid(), 'S1', 1, 0, 'completed')`);
    expect(await refused(`insert into rescore_runs (run_id, shift_id, key_version, total_chunks, status) values (gen_random_uuid(), 'S1', 1, 0, 'running')`))
      .toBe("uq_rescore_runs_key");
  });

  it("INV7: a revision needs a reason; INV5: a final revision needs a normalisation version", async () => {
    expect(await refused(`insert into result_revisions (revision_no, kind, reason, key_versions, status, snapshot_key, pipeline_run_id)
      values (1, 'provisional', '  ', '{}', 'building', 'revisions/1.ndjson', gen_random_uuid())`)).toBe("ck_result_revisions_reason");
    expect(await refused(`insert into result_revisions (revision_no, kind, reason, key_versions, status, snapshot_key, pipeline_run_id)
      values (1, 'final', 'final', '{}', 'building', 'revisions/1.ndjson', gen_random_uuid())`)).toBe("ck_result_revisions_normalisation");
    expect(await refused(`insert into result_revisions (revision_no, kind, reason, key_versions, status, snapshot_key, pipeline_run_id)
      values (1, 'provisional', 'p', '{}', 'draft', 'revisions/1.ndjson', gen_random_uuid())`)).toBe("ck_result_revisions_snapshot");
  });

  it("INV5: an entry always names its sheet, image hash and key version", async () => {
    await pool.query(`insert into result_revisions (revision_no, kind, reason, key_versions, status, snapshot_key, pipeline_run_id)
      values (1, 'provisional', 'p', '{}', 'building', 'revisions/1.ndjson', gen_random_uuid())`);
    expect(await refused(`insert into result_entries (revision_no, candidate_id, shift_id, sheet_id, image_sha256, key_version, raw, correct, wrong, blank, dropped, changed)
      values (1, 'C0000001', 'S1', null, 'h', 1, 1, 1, 0, 149, 0, false)`)).toBe("23502");
    expect(await refused(`insert into result_entries (revision_no, candidate_id, shift_id, sheet_id, image_sha256, key_version, raw, correct, wrong, blank, dropped, changed)
      values (1, 'C0000001', 'S1', 's-1', null, 1, 1, 1, 0, 149, 0, false)`)).toBe("23502");
    expect(await refused(`insert into result_entries (revision_no, candidate_id, shift_id, sheet_id, image_sha256, key_version, raw, normalised, correct, wrong, blank, dropped, changed)
      values (1, 'C0000001', 'S1', 's-1', 'h', 1, 1, 5.00, 1, 0, 149, 0, false)`))
      .toBe("ck_result_entries_normalised");
  });

  it("a key item outside 1..150 and scores that do not add up to 150 questions are refused", async () => {
    expect(await refused(`insert into answer_key_items (shift_id, version, question_no, accepted, dropped) values ('S1', 1, 151, '{A}', false)`))
      .toBe("ck_answer_key_items_question");
    await pool.query(`insert into responses (sheet_id, candidate_id, shift_id, answers, image_key, image_sha256, read_version, source)
      values ('s-3', 'C0000003', 'S1', $1, 'k', 'h', 1, 'machine')`, [A]);
    expect(await refused(`insert into scores (sheet_id, shift_id, key_version, read_version, raw, correct, wrong, blank, dropped)
      values ('s-3', 'S1', 1, 1, 1, 1, 0, 0, 0)`)).toBe("ck_scores_counts");
  });
});
