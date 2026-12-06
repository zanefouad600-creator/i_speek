import { createServer, type Server } from 'node:http';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { ConfigService } from '@nestjs/config';
import { AiEngineAlignmentProvider } from '../../src/modules/contents/providers/ai-engine-alignment.provider.js';
import { ProviderError } from '../../src/modules/contents/providers/provider-errors.js';
import { classifyProcessingError } from '../../src/modules/contents/processing/retry-policy.js';

function buildWav(): Buffer {
  const sampleRate = 24000;
  const data = Buffer.alloc(sampleRate * 2);
  const buf = Buffer.alloc(44 + data.length);
  buf.write('RIFF', 0, 'latin1');
  buf.writeUInt32LE(36 + data.length, 4);
  buf.write('WAVE', 8, 'latin1');
  buf.write('fmt ', 12, 'latin1');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'latin1');
  buf.writeUInt32LE(data.length, 40);
  return buf;
}

function extractAudioPart(body: Buffer, contentType: string): Buffer {
  const boundary = contentType.split('boundary=')[1];
  const marker = Buffer.from(`--${boundary}`);
  const parts: Buffer[] = [];
  let start = 0;
  for (;;) {
    const idx = body.indexOf(marker, start);
    if (idx === -1) break;
    parts.push(body.subarray(start, idx));
    start = idx + marker.length;
  }
  for (const part of parts) {
    const headerEnd = part.indexOf(Buffer.from('\r\n\r\n'));
    if (headerEnd === -1) continue;
    const header = part.subarray(0, headerEnd).toString('latin1');
    if (!header.includes('filename=')) continue;
    let data = part.subarray(headerEnd + 4);
    if (data[data.length - 2] === 13 && data[data.length - 1] === 10) {
      data = data.subarray(0, data.length - 2);
    }
    return Buffer.from(data);
  }
  throw new Error('audio part not found');
}

describe('AiEngineAlignmentProvider hash fencing', () => {
  let server: Server;
  let provider: AiEngineAlignmentProvider;
  let receivedHash: string | null;
  let receivedText: string | null;
  let mode: 'match' | 'mismatch' | 'missing' = 'match';

  const audio = buildWav();
  const audioHash = createHash('sha256').update(audio).digest('hex');

  beforeAll(async () => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const body = Buffer.concat(chunks);
        const contentType = String(req.headers['content-type'] ?? '');
        try {
          const extracted = extractAudioPart(body, contentType);
          receivedHash = createHash('sha256').update(extracted).digest('hex');
          receivedText = body
            .toString('latin1')
            .includes('Hello brave new world')
            ? 'Hello brave new world'
            : null;
        } catch {
          receivedHash = null;
        }
        const payload: Record<string, unknown> = {
          duration: 1.0,
          sample_rate: 24000,
          words: [
            { word: 'Hello', start: 0, end: 0.3 },
            { word: 'brave', start: 0.35, end: 0.8 },
          ],
        };
        if (mode === 'match') payload.audio_sha256 = receivedHash;
        if (mode === 'mismatch') payload.audio_sha256 = '0'.repeat(64);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(payload));
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const port = (server.address() as AddressInfo).port;
    const config = {
      get: (key: string, fallback?: unknown) =>
        key === 'AI_ENGINE_BASE_URL'
          ? `http://127.0.0.1:${port}`
          : key === 'AI_ENGINE_TIMEOUT'
            ? 5000
            : fallback,
    } as unknown as ConfigService;
    provider = new AiEngineAlignmentProvider(config);
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    receivedHash = null;
    receivedText = null;
    mode = 'match';
  });

  const input = {
    text: 'Hello brave new world',
    audio,
    mimeType: 'audio/wav',
    voice: 'af_heart',
    speed: 1,
  };

  it('sends the exact stored bytes and accepts a matching source hash', async () => {
    const result = await provider.align(input);
    expect(receivedHash).toBe(audioHash);
    expect(receivedText).toBe('Hello brave new world');
    expect(result.words.map((w) => w.word)).toEqual(['Hello', 'brave']);
  });

  it('rejects a mismatched source hash as non-retryable INVALID_ALIGNMENT', async () => {
    mode = 'mismatch';
    const error = await provider.align(input).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).code).toBe('INVALID_ALIGNMENT');
    expect(classifyProcessingError(error).retryable).toBe(false);
  });

  it('rejects a response without audio_sha256', async () => {
    mode = 'missing';
    await expect(provider.align(input)).rejects.toMatchObject({
      code: 'INVALID_ALIGNMENT',
    });
  });
});
