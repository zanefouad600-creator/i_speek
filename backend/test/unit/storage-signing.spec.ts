import type { ConfigService } from '@nestjs/config';
import { MinioStorageService } from '../../src/modules/contents/storage/minio-storage.service.js';

function fakeConfig(values: Record<string, unknown>): ConfigService {
  return {
    get: (key: string, fallback?: unknown) =>
      key in values ? values[key] : fallback,
  } as unknown as ConfigService;
}

const base = {
  S3_BUCKET: 'learnen',
  S3_ENDPOINT: 'http://localhost:9000',
  S3_REGION: 'us-east-1',
  S3_FORCE_PATH_STYLE: true,
  S3_ACCESS_KEY: 'test-access-key',
  S3_SECRET_KEY: 'test-secret-key',
};

describe('MinioStorageService signed URLs', () => {
  it('signs with the public endpoint host when S3_PUBLIC_ENDPOINT is set', async () => {
    const service = new MinioStorageService(
      fakeConfig({ ...base, S3_PUBLIC_ENDPOINT: 'http://192.168.1.4:9000' }),
    );

    const url = await service.signedUrl('contents/x/audio.wav', 900);

    expect(
      url.startsWith('http://192.168.1.4:9000/learnen/contents/x/audio.wav?'),
    ).toBe(true);
    expect(url).toContain('X-Amz-Signature=');
    expect(url).not.toContain('localhost');
  });

  it('falls back to S3_ENDPOINT when no public endpoint is configured', async () => {
    const service = new MinioStorageService(
      fakeConfig({ ...base, S3_PUBLIC_ENDPOINT: '' }),
    );

    const url = await service.signedUrl('contents/x/audio.wav', 900);

    expect(
      url.startsWith('http://localhost:9000/learnen/contents/x/audio.wav?'),
    ).toBe(true);
    expect(url).toContain('X-Amz-Signature=');
  });
});
