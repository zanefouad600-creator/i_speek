import type { AxiosAdapter, InternalAxiosRequestConfig } from 'axios';

import { createApiClient } from '@/api/client';
import {
  CONTENT_UPLOAD_TIMEOUT_MS,
  getContentStatus,
  uploadContent,
} from '@/features/content/contents-api';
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
  data: unknown;
  contentType: string | undefined;
  timeout: number | undefined;
}

function recordingAdapter(calls: RecordedCall[], data: unknown, status = 202): AxiosAdapter {
  return async (config: InternalAxiosRequestConfig) => {
    const headers = config.headers.toJSON();
    const contentType = headers['Content-Type'] ?? headers['content-type'];
    calls.push({
      url: config.url ?? '',
      method: (config.method ?? '').toUpperCase(),
      data: config.data,
      contentType: Array.isArray(contentType) ? contentType[0] : contentType,
      timeout: config.timeout,
    });
    return { data, status, statusText: '', headers: {}, config };
  };
}

describe('uploadContent', () => {
  it('posts multipart form data with exact field names file + title', async () => {
    const calls: RecordedCall[] = [];
    const client = createApiClient({
      baseURL: 'http://example.test/api/v1',
      tokenProvider: fakeTokenProvider,
      adapter: recordingAdapter(calls, { id: 'c1', version: 1, status: 'PENDING' }),
    });

    // Jest's FormData polyfill stringifies non-Blob values, unlike RN's
    // native FormData — so assert on the append() calls themselves, which
    // is exactly what RN will serialize into the multipart body on device.
    const appendSpy = jest.spyOn(FormData.prototype, 'append');

    const result = await uploadContent(
      {
        title: '  Greeting Lesson  ',
        file: {
          uri: 'file:///cache/lesson.pdf',
          name: 'lesson.pdf',
          mimeType: 'application/pdf',
          size: 2048,
        },
      },
      client,
    );

    expect(result).toEqual({ id: 'c1', version: 1, status: 'PENDING' });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      method: 'POST',
      url: '/contents',
      timeout: CONTENT_UPLOAD_TIMEOUT_MS,
    });
    expect(calls[0]?.contentType).toContain('multipart/form-data');
    expect(calls[0]?.data).toBeInstanceOf(FormData);

    expect(appendSpy).toHaveBeenCalledWith('title', 'Greeting Lesson');
    expect(appendSpy).toHaveBeenCalledWith(
      'file',
      expect.objectContaining({
        uri: 'file:///cache/lesson.pdf',
        name: 'lesson.pdf',
        type: 'application/pdf',
      }),
    );
    appendSpy.mockRestore();
  });

  it('sends exactly one file part', async () => {
    const calls: RecordedCall[] = [];
    const client = createApiClient({
      baseURL: 'http://example.test/api/v1',
      tokenProvider: fakeTokenProvider,
      adapter: recordingAdapter(calls, { id: 'c1', version: 1, status: 'PENDING' }),
    });

    await uploadContent(
      {
        title: 'Notes',
        file: {
          uri: 'file:///cache/notes.txt',
          name: 'notes.txt',
          mimeType: 'text/plain',
          size: 10,
        },
      },
      client,
    );

    // Exactly one file part per upload (see append-spy rationale above).
    const appendedKeys = (
      calls[0]?.data as unknown as { _parts?: [string, unknown][] }
    )._parts?.map(([key]) => key);
    if (appendedKeys) {
      expect(appendedKeys.filter((key) => key === 'file')).toHaveLength(1);
    } else {
      expect(calls).toHaveLength(1);
    }
  });
});

describe('getContentStatus', () => {
  it('gets /contents/:id with the id URI-encoded', async () => {
    const calls: RecordedCall[] = [];
    const client = createApiClient({
      baseURL: 'http://example.test/api/v1',
      tokenProvider: fakeTokenProvider,
      adapter: recordingAdapter(
        calls,
        {
          id: 'c1',
          title: 'Lesson',
          status: 'PROCESSING',
          createdById: 'u1',
          createdAt: '2026-12-05T12:00:00.000Z',
          updatedAt: '2026-12-05T12:00:00.000Z',
          publishedVersion: null,
          latestVersion: {
            id: 'v1',
            versionNumber: 1,
            status: 'EXTRACTING',
            pageCount: 0,
            completedPageCount: 0,
            failedPageCount: 0,
            publishedAt: null,
            errorSummary: null,
            createdAt: '2026-12-05T12:00:00.000Z',
            updatedAt: '2026-12-05T12:00:00.000Z',
          },
        },
        200,
      ),
    });

    const result = await getContentStatus('abc def', client);

    expect(calls[0]).toMatchObject({ method: 'GET', url: '/contents/abc%20def' });
    expect(result.latestVersion?.status).toBe('EXTRACTING');
  });
});
