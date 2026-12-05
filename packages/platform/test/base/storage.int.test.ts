import { Readable } from "node:stream";
import { HeadBucketCommand, S3Client } from "@aws-sdk/client-s3";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bucketName, storage } from "../../src/index.js";
import { startTestApp, type TestApp } from "./helpers.js";

let app: TestApp;
const LOGICAL = "b2test";

beforeAll(async () => {
  app = await startTestApp({});
  await storage.ensureBucket(LOGICAL);
});

afterAll(async () => {
  await storage.remove(LOGICAL, "dir/a.txt");
  await storage.remove(LOGICAL, "stream.bin");
  await storage.remove(LOGICAL, "copies/b.txt");
  await app.close();
});

describe("storage on SeaweedFS", () => {
  it("round-trips an object under a logical bucket name with the slot prefix and path style", async () => {
    await storage.put(LOGICAL, "dir/a.txt", Buffer.from("hello world"), "text/plain");
    expect(await storage.exists(LOGICAL, "dir/a.txt")).toBe(true);
    expect((await storage.getBuffer(LOGICAL, "dir/a.txt")).toString("utf8")).toBe("hello world");

    // the real bucket carries the prefix, so a client that uses the prefixed name directly finds it
    expect(bucketName(LOGICAL)).toBe(`${app.config.S3_BUCKET_PREFIX}${LOGICAL}`);
    expect(app.config.S3_BUCKET_PREFIX).toMatch(/^s\d+-$/);
    const raw = new S3Client({
      endpoint: app.config.S3_ENDPOINT, region: app.config.S3_REGION, forcePathStyle: true,
      credentials: { accessKeyId: app.config.S3_ACCESS_KEY, secretAccessKey: app.config.S3_SECRET_KEY },
    });
    await raw.send(new HeadBucketCommand({ Bucket: `${app.config.S3_BUCKET_PREFIX}${LOGICAL}` }));
    raw.destroy();
  });

  it("reports a missing object as absent and get throws", async () => {
    expect(await storage.exists(LOGICAL, "nope.txt")).toBe(false);
    await expect(storage.get(LOGICAL, "nope.txt")).rejects.toMatchObject({ name: "NoSuchKey" });
  });

  it("uploads a stream and streams it back byte for byte", async () => {
    const bytes = Buffer.alloc(300_000, 7);
    await storage.put(LOGICAL, "stream.bin", Readable.from([bytes.subarray(0, 100_000), bytes.subarray(100_000)]), "application/octet-stream");
    const back = await storage.getBuffer(LOGICAL, "stream.bin");
    expect(back.equals(bytes)).toBe(true);
  });

  it("copies an object inside the bucket on the server and refuses a missing source", async () => {
    await storage.put(LOGICAL, "dir/a.txt", Buffer.from("hello world"), "text/plain");
    await storage.copy(LOGICAL, "dir/a.txt", "copies/b.txt");
    expect((await storage.getBuffer(LOGICAL, "copies/b.txt")).toString("utf8")).toBe("hello world");
    expect(await storage.exists(LOGICAL, "dir/a.txt")).toBe(true);
    await expect(storage.copy(LOGICAL, "nope.txt", "copies/c.txt")).rejects.toBeDefined();
    expect(await storage.exists(LOGICAL, "copies/c.txt")).toBe(false);
  });

  it("ensureBucket is safe to call twice", async () => {
    await storage.ensureBucket(LOGICAL);
    await storage.ensureBucket(LOGICAL);
  });
});
