import { Writable } from 'node:stream';

export const STORAGE_SERVICE = Symbol('STORAGE_SERVICE');

export interface StoredObject {
  key: string;
  sizeBytes: number;
  checksumSha256: string;
}

export interface ObjectInfo {
  sizeBytes: number;
  etag?: string;
}

/**
 * Application-level object storage abstraction. Business logic depends only
 * on this interface; the MinIO/S3 adapter is an implementation detail.
 * All objects are private; reads go through short-lived signed URLs.
 */
export interface StorageService {
  put(key: string, data: Buffer, contentType: string): Promise<StoredObject>;
  getBuffer(key: string): Promise<Buffer>;
  getStream(key: string): Promise<NodeJS.ReadableStream>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
  head(key: string): Promise<ObjectInfo | null>;
  signedUrl(key: string, ttlSeconds: number): Promise<string>;
  ensureBucket(): Promise<void>;
}

export async function streamToBuffer(
  stream: NodeJS.ReadableStream,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  const sink = new Writable({
    write(chunk: Buffer | string, _encoding, callback) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      callback();
    },
  });
  await new Promise<void>((resolve, reject) => {
    stream.on('error', reject);
    sink.on('error', reject);
    sink.on('finish', resolve);
    stream.pipe(sink);
  });
  return Buffer.concat(chunks);
}
