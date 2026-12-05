// Which handler failures are "a dependency is down" (put back without using an attempt) and which count.
import { describe, expect, it } from "vitest";
import { isInfrastructureError } from "../../src/bus/infra-errors.js";
import { reasonOf } from "../../src/consume.js";
import { PermanentError, RetryableError } from "../../src/errors.js";

const withCode = (code: string, message = "boom"): Error => Object.assign(new Error(message), { code });

describe("isInfrastructureError", () => {
  it.each([
    ["socket refused", withCode("ECONNREFUSED", "connect ECONNREFUSED 127.0.0.1:1")],
    ["socket reset", withCode("ECONNRESET")],
    ["socket timeout", withCode("ETIMEDOUT")],
    ["pg connection failure (class 08)", withCode("08006")],
    ["pg connection does not exist (class 08)", withCode("08003")],
    ["pg admin shutdown", withCode("57P01")],
    ["pg crash shutdown", withCode("57P02")],
    ["pg cannot connect now", withCode("57P03")],
    ["pg too many connections", withCode("53300")],
    ["pg pool wait limit", new Error("timeout exceeded when trying to connect")],
    ["pg connection dropped", new Error("Connection terminated unexpectedly")],
    ["S3 503", Object.assign(new Error("Service Unavailable"), { $metadata: { httpStatusCode: 503 } })],
    ["S3 socket idle limit", Object.assign(new Error("socket hang up"), { name: "TimeoutError" })],
    ["redis gave up", Object.assign(new Error("Reached the max retries per request limit"), { name: "MaxRetriesPerRequestError" })],
  ])("matches %s", (_name, err) => {
    expect(isInfrastructureError(err)).toBe(true);
  });

  it.each([
    ["a plain bug", new TypeError("cannot read properties of undefined")],
    ["a missing prerequisite", new RetryableError("prerequisite: seat for C0000001")],
    ["a unique violation", withCode("23505", "duplicate key value violates unique constraint")],
    ["a statement timeout", withCode("57014", "canceling statement due to statement timeout")],
    ["S3 404", Object.assign(new Error("NoSuchKey"), { $metadata: { httpStatusCode: 404 } })],
    ["a string", "ECONNREFUSED"],
    ["null", null],
  ])("does not match %s", (_name, err) => {
    expect(isInfrastructureError(err)).toBe(false);
  });

  it("follows the cause chain (Drizzle wraps the pg error) and AggregateError members", () => {
    const wrapped = new Error("Failed query: select 1", { cause: withCode("ECONNREFUSED") });
    expect(isInfrastructureError(wrapped)).toBe(true);
    expect(isInfrastructureError(new RetryableError("vendor call failed", { cause: wrapped }))).toBe(true);
    const aggregate = new AggregateError([withCode("ECONNREFUSED"), withCode("ECONNREFUSED")], "connect failed");
    expect(isInfrastructureError(aggregate)).toBe(true);
  });

  it("never treats a PermanentError as infrastructure, whatever its cause", () => {
    expect(isInfrastructureError(new PermanentError("bad seat", { cause: withCode("ECONNRESET") }))).toBe(false);
  });

  it("stops on a cause cycle", () => {
    const a = new Error("a") as Error & { cause?: unknown };
    const b = new Error("b", { cause: a });
    a.cause = b;
    expect(isInfrastructureError(a)).toBe(false);
  });
});

describe("reasonOf", () => {
  it("keeps the driver error of a Drizzle query error and never the query parameters", () => {
    const err = new Error("Failed query: insert into applicants values ($1, $2)\nparams: C0000001,2000-05-17", { cause: new Error("duplicate key value violates unique constraint") });
    expect(reasonOf(err)).toBe("database query failed: duplicate key value violates unique constraint");
    expect(reasonOf(new Error("something\nparams: 9000012345"))).toBe("something");
    expect(reasonOf(new Error("seat map is inconsistent"))).toBe("seat map is inconsistent");
    expect(reasonOf("x".repeat(2_000))).toHaveLength(1_000);
  });
});

describe("stackWithoutParams", () => {
  it("drops the params line of a failed query and keeps the frames", async () => {
    const { stackWithoutParams } = await import("../../src/http/errors.js");
    const err = new Error("Failed query: select * from applicants where dob = $1");
    err.stack = "Error: Failed query: select * from applicants where dob = $1\nparams: 2000-05-17\n    at handler (file.ts:1:1)";
    expect(stackWithoutParams(err)).toBe("Error: Failed query: select * from applicants where dob = $1\n    at handler (file.ts:1:1)");
    expect(stackWithoutParams("boom")).toBe("non-error thrown");
  });
});
