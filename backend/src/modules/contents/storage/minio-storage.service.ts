import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createHash } from 'node:crypto';
import {
  streamToBuffer,
  type ObjectInfo,
  type StorageService,
  type StoredObject,
} from './storage.service.js';

/** MinIO (S3-compatible) implementation of {@link StorageService}. */
@Injectable()
export class MinioStorageService implements StorageService {
  private readonly logger = new Logger(MinioStorageService.name);
  private readonly client: S3Client;
  private readonly signingClient: S3Client;
  private readonly bucket: string;

  constructor(config: ConfigService) {
    this.bucket = config.get<string>('S3_BUCKET', 'learnen');
    const endpoint = config.get<string>('S3_ENDPOINT', 'http://localhost:9000');
    const credentials = {
      accessKeyId: config.get<string>('S3_ACCESS_KEY', 'learnen'),
      secretAccessKey: config.get<string>(
        'S3_SECRET_KEY',
        'change-me-minio-secret',
      ),
    };
    const shared = {
      region: config.get<string>('S3_REGION', 'us-east-1'),
      forcePathStyle: config.get<boolean>('S3_FORCE_PATH_STYLE', true),
      credentials,
    };
    this.client = new S3Client({ ...shared, endpoint });

    // Signed URLs are consumed by external clients (e.g. a phone on the
    // LAN), so they must be signed for the PUBLIC endpoint host. Signing
    // with the internal localhost endpoint would bake an unreachable Host
    // into the signature. A dedicated signing client pointed at the
    // public endpoint keeps signatures valid for that host — URLs are
    // never rewritten after generation.
    const publicEndpoint =
      config.get<string>('S3_PUBLIC_ENDPOINT', '') || endpoint;
    this.signingClient =
      publicEndpoint === endpoint
        ? this.client
        : new S3Client({ ...shared, endpoint: publicEndpoint });
    if (publicEndpoint !== endpoint) {
      this.logger.log(
        `Signed URLs will use public endpoint ${publicEndpoint} (operations use ${endpoint})`,
      );
    }
  }

  async ensureBucket(): Promise<void> {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
    } catch {
      await this.client.send(new CreateBucketCommand({ Bucket: this.bucket }));
      this.logger.log(`Created storage bucket ${this.bucket}`);
    }
  }

  async put(
    key: string,
    data: Buffer,
    contentType: string,
  ): Promise<StoredObject> {
    const hash = createHash('sha256');
    hash.update(data);
    const checksumSha256 = hash.digest('hex');
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: data,
        ContentType: contentType,
        ChecksumSHA256: createHash('sha256').update(data).digest('base64'),
      }),
    );
    return { key, sizeBytes: data.length, checksumSha256 };
  }

  async getBuffer(key: string): Promise<Buffer> {
    const response = await this.client.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
    );
    if (!response.Body) {
      throw new Error(`Object not found: ${key}`);
    }
    return streamToBuffer(response.Body as NodeJS.ReadableStream);
  }

  async getStream(key: string): Promise<NodeJS.ReadableStream> {
    const response = await this.client.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
    );
    if (!response.Body) {
      throw new Error(`Object not found: ${key}`);
    }
    return response.Body as NodeJS.ReadableStream;
  }

  async delete(key: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
    );
  }

  async exists(key: string): Promise<boolean> {
    return (await this.head(key)) !== null;
  }

  async head(key: string): Promise<ObjectInfo | null> {
    try {
      const response = await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return { sizeBytes: response.ContentLength ?? 0, etag: response.ETag };
    } catch {
      return null;
    }
  }

  async signedUrl(key: string, ttlSeconds: number): Promise<string> {
    return getSignedUrl(
      this.signingClient,
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
      { expiresIn: ttlSeconds },
    );
  }
}
