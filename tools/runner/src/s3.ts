// Read-only object store access for the "object-store" evidence (a file really exists,
// its bytes hash to what the service claims, and it is not reachable anonymously).
// Buckets are logical names; the slot prefix is added here, like platform storage does.
import { createHash } from "node:crypto";
import type { S3Client } from "@aws-sdk/client-s3";
import type { RunnerConfig } from "./config.js";

export interface ReadOnlyS3 {
  exists(bucket: string, key: string): Promise<boolean>;
  size(bucket: string, key: string): Promise<number | null>;   // ContentLength of a HEAD, null when missing
  clearBucket(bucket: string): Promise<number>;                // the runner empties scenario buckets on reset (never the sheet images)
  sha256(bucket: string, key: string): Promise<string | null>;
  get(bucket: string, key: string): Promise<Buffer | null>;
  anonymousStatus(bucket: string, key: string): Promise<number>;
  close(): void;
}

export function createReadOnlyS3(cfg: RunnerConfig["s3"]): ReadOnlyS3 {
  let client: Promise<{ s3: S3Client; sdk: typeof import("@aws-sdk/client-s3") }> | null = null;
  const bucketName = (b: string) => `${cfg.bucketPrefix}${b}`;
  // The SDK is loaded on first use so commands that never touch storage stay fast.
  const get = () => {
    client ??= import("@aws-sdk/client-s3").then((sdk) => ({
      sdk,
      s3: new sdk.S3Client({
        endpoint: cfg.endpoint, region: cfg.region, forcePathStyle: true,
        credentials: { accessKeyId: cfg.accessKey, secretAccessKey: cfg.secretKey },
      }),
    }));
    return client;
  };
  const isMissing = (err: unknown) => {
    const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
    return e.name === "NotFound" || e.name === "NoSuchKey" || e.$metadata?.httpStatusCode === 404;
  };

  async function getBytes(bucket: string, key: string): Promise<Buffer | null> {
    const { s3, sdk } = await get();
    try {
      const res = await s3.send(new sdk.GetObjectCommand({ Bucket: bucketName(bucket), Key: key }));
      const bytes = await res.Body?.transformToByteArray();
      return bytes ? Buffer.from(bytes) : null;
    } catch (err) {
      if (isMissing(err)) return null;
      throw err;
    }
  }

  return {
    async exists(bucket, key) {
      const { s3, sdk } = await get();
      try {
        await s3.send(new sdk.HeadObjectCommand({ Bucket: bucketName(bucket), Key: key }));
        return true;
      } catch (err) {
        if (isMissing(err)) return false;
        throw err;
      }
    },
    async size(bucket, key) {
      const { s3, sdk } = await get();
      try {
        const head = await s3.send(new sdk.HeadObjectCommand({ Bucket: bucketName(bucket), Key: key }));
        return head.ContentLength ?? 0;
      } catch (err) {
        if (isMissing(err)) return null;
        throw err;
      }
    },
    async clearBucket(bucket) {
      const { s3, sdk } = await get();
      let removed = 0;
      let token: string | undefined;
      do {
        let page;
        try {
          page = await s3.send(new sdk.ListObjectsV2Command({ Bucket: bucketName(bucket), ContinuationToken: token }));
        } catch (err) {
          if ((err as { name?: string }).name === "NoSuchBucket" || isMissing(err)) return removed;
          throw err;
        }
        const keys = (page.Contents ?? []).flatMap((o) => (o.Key ? [{ Key: o.Key }] : []));
        if (keys.length > 0) {
          await s3.send(new sdk.DeleteObjectsCommand({ Bucket: bucketName(bucket), Delete: { Objects: keys, Quiet: true } }));
          removed += keys.length;
        }
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token);
      return removed;
    },
    async sha256(bucket, key) {
      const bytes = await getBytes(bucket, key);
      return bytes ? createHash("sha256").update(bytes).digest("hex") : null;
    },
    get: getBytes,
    // Path-style URL without credentials: must not return 200 (INV10, storage is never public).
    async anonymousStatus(bucket, key) {
      const res = await fetch(`${cfg.endpoint.replace(/\/$/, "")}/${bucketName(bucket)}/${key.split("/").map(encodeURIComponent).join("/")}`, {
        signal: AbortSignal.timeout(5000),
      });
      await res.arrayBuffer();
      return res.status;
    },
    close() {
      void client?.then(({ s3 }) => s3.destroy());
    },
  };
}
