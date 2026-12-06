import type { AxiosAdapter, InternalAxiosRequestConfig } from 'axios';

import { createApiClient } from '@/api/client';
import { getReadingPage, listContentPages, listContents } from '@/features/reader/api/reader.api';
import type { TokenProvider } from '@/lib/token-storage';

const fakeTokenProvider: TokenProvider = {
  getAccessToken: async () => 'access-token-1',
  getRefreshToken: async () => 'refresh-token-1',
  setAccessToken: async () => undefined,
  setRefreshToken: async () => undefined,
  clearTokens: async () => undefined,
};

interface RecordedCall {
  url: string;
  method: string;
  params: unknown;
  authorization: string | undefined;
}

function recordingAdapter(calls: RecordedCall[], data: unknown): AxiosAdapter {
  return async (config: InternalAxiosRequestConfig) => {
    const headers = config.headers.toJSON();
    const authorization = headers.Authorization ?? headers.authorization;
    calls.push({
      url: config.url ?? '',
      method: (config.method ?? '').toUpperCase(),
      params: config.params,
      authorization: Array.isArray(authorization) ? authorization[0] : authorization,
    });
    return { data, status: 200, statusText: 'OK', headers: {}, config };
  };
}

function makeClient(calls: RecordedCall[], data: unknown) {
  return createApiClient({
    baseURL: 'http://example.test/api/v1',
    tokenProvider: fakeTokenProvider,
    adapter: recordingAdapter(calls, data),
  });
}

describe('reader API methods', () => {
  it('listContents passes page/size params to GET /contents', async () => {
    const calls: RecordedCall[] = [];
    const payload = { items: [], total: 0, page: 2, size: 20 };
    const client = makeClient(calls, payload);

    const result = await listContents(2, 20, client);

    expect(result).toEqual(payload);
    expect(calls[0]).toMatchObject({
      method: 'GET',
      url: '/contents',
      params: { page: 2, size: 20 },
    });
    expect(calls[0]?.authorization).toBe('Bearer access-token-1');
  });

  it('listContentPages hits /contents/:id/pages with params', async () => {
    const calls: RecordedCall[] = [];
    const client = makeClient(calls, { items: [], total: 0, page: 1, size: 20 });

    await listContentPages('content-1', 1, 20, client);

    expect(calls[0]).toMatchObject({
      method: 'GET',
      url: '/contents/content-1/pages',
      params: { page: 1, size: 20 },
    });
  });

  it('getReadingPage hits /contents/:id/pages/:pageNumber and returns audio+alignment', async () => {
    const calls: RecordedCall[] = [];
    const payload = {
      pageNumber: 3,
      text: 'Hello world.',
      status: 'COMPLETED',
      charCount: 12,
      wordCount: 2,
      audio: {
        url: 'http://storage.example.test/audio.wav?sig=abc',
        mimeType: 'audio/wav',
        format: 'wav',
        durationSeconds: 2,
        sizeBytes: 1234,
        sampleRate: 24000,
      },
      alignment: {
        formatVersion: 1,
        words: [
          { word: 'Hello', start: 0, end: 0.5 },
          { word: 'world', start: 0.5, end: 1 },
        ],
        wordCount: 2,
      },
    };
    const client = makeClient(calls, payload);

    const result = await getReadingPage('content-1', 3, client);

    expect(calls[0]).toMatchObject({ method: 'GET', url: '/contents/content-1/pages/3' });
    expect(result.audio?.url).toContain('storage.example.test');
    expect(result.alignment?.words[1]).toEqual({ word: 'world', start: 0.5, end: 1 });
  });

  it('getReadingPage passes through null audio/alignment', async () => {
    const calls: RecordedCall[] = [];
    const client = makeClient(calls, {
      pageNumber: 1,
      text: 'Still processing',
      status: 'PROCESSING',
      charCount: 16,
      wordCount: 2,
      audio: null,
      alignment: null,
    });

    const result = await getReadingPage('content-1', 1, client);

    expect(result.audio).toBeNull();
    expect(result.alignment).toBeNull();
  });
});
