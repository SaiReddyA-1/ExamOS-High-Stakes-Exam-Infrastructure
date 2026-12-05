import { Readable } from "node:stream";
import {
  CopyObjectCommand, CreateBucketCommand, DeleteObjectCommand, PutObjectCommand, GetObjectCommand, HeadBucketCommand, HeadObjectCommand, S3Client,
  type S3ServiceException,
} from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";

let client: S3Client | undefined;
let prefix = "";

export interface StorageOptions {
  endpoint: string; region: string; forcePathStyle: boolean; accessKey: string; secretKey: string; bucketPrefix: string;
  /** TCP connect limit and socket idle limit in ms (defaults 3 s and 30 s). */
  connectTimeoutMs?: number; requestTimeoutMs?: number;
}

export function initStorage(options: StorageOptions): void {
  prefix = options.bucketPrefix;
  client = new S3Client({
    endpoint: options.endpoint,
    region: options.region,
    forcePathStyle: options.forcePathStyle,
    credentials: { accessKeyId: options.accessKey, secretAccessKey: options.secretKey },
    // Without these a stalled object store holds a request (and the handler's prefetch slot) indefinitely.
    // requestTimeout is a socket idle limit, so a long streaming upload that keeps moving is not cut off.
    requestHandler: { connectionTimeout: options.connectTimeoutMs ?? 3_000, requestTimeout: options.requestTimeoutMs ?? 30_000 },
  });
}

function s3(): S3Client {
  if (!client) throw new Error("storage is not initialised");
  return client;
}

/** Callers use logical names like `photos`; the slot prefix is added here. */
export const bucketName = (logical: string): string => `${prefix}${logical}`;

function isMissing(err: unknown): boolean {
  const e = err as Partial<S3ServiceException> | undefined;
  return e?.name === "NotFound" || e?.name === "NoSuchKey" || e?.name === "NoSuchBucket" || e?.$metadata?.httpStatusCode === 404;
}

export const storage = {
  async ensureBucket(bucket: string): Promise<void> {
    try {
      await s3().send(new HeadBucketCommand({ Bucket: bucketName(bucket) }));
      return;
    } catch (err) {
      if (!isMissing(err)) throw err;
    }
    try {
      await s3().send(new CreateBucketCommand({ Bucket: bucketName(bucket) }));
    } catch (err) {
      const name = (err as { name?: string }).name;
      if (name !== "BucketAlreadyOwnedByYou" && name !== "BucketAlreadyExists") throw err;
    }
  },

  /** Streams and buffers are both accepted; streams use a multipart-capable upload. */
  async put(bucket: string, key: string, body: Buffer | Uint8Array | string | Readable, contentType: string): Promise<void> {
    const params = { Bucket: bucketName(bucket), Key: key, Body: body, ContentType: contentType };
    if (body instanceof Readable) {
      await new Upload({ client: s3(), params }).done();
      return;
    }
    await s3().send(new PutObjectCommand(params));
  },

  /** Returns the object as a stream. Throws an error with name NoSuchKey when it does not exist. */
  async get(bucket: string, key: string): Promise<Readable> {
    const out = await s3().send(new GetObjectCommand({ Bucket: bucketName(bucket), Key: key }));
    if (!(out.Body instanceof Readable)) throw new Error("object body is not a stream");
    return out.Body;
  },

  async getBuffer(bucket: string, key: string): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const chunk of await storage.get(bucket, key)) chunks.push(Buffer.from(chunk as Uint8Array));
    return Buffer.concat(chunks);
  },

  async exists(bucket: string, key: string): Promise<boolean> {
    try {
      await s3().send(new HeadObjectCommand({ Bucket: bucketName(bucket), Key: key }));
      return true;
    } catch (err) {
      if (isMissing(err)) return false;
      throw err;
    }
  },

  /** Server side copy inside one bucket; the bytes never pass through this process. Throws NoSuchKey when `from` is missing. */
  async copy(bucket: string, from: string, to: string): Promise<void> {
    const source = `${bucketName(bucket)}/${from.split("/").map(encodeURIComponent).join("/")}`;
    await s3().send(new CopyObjectCommand({ Bucket: bucketName(bucket), Key: to, CopySource: source }));
  },

  async remove(bucket: string, key: string): Promise<void> {
    await s3().send(new DeleteObjectCommand({ Bucket: bucketName(bucket), Key: key }));
  },
};
