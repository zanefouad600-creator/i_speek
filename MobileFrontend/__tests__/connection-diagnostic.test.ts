import { runConnectionDiagnostics } from '@/features/dev-diagnostics/connection-diagnostic';

const originalFetch = globalThis.fetch;

function mockResponse(status: number, body: string): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    text: async () => body,
  } as Response;
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  jest.restoreAllMocks();
});

describe('runConnectionDiagnostics', () => {
  it('reports ready health and expected-401 catalogue with latencies and bodies', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(mockResponse(200, '{"status":"ok"}'))
      .mockResolvedValueOnce(
        mockResponse(
          401,
          '{"statusCode":401,"code":"UNAUTHORIZED","message":"Authentication is required."}',
        ),
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const results = await runConnectionDiagnostics();

    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({
      status: 200,
      ok: true,
      body: '{"status":"ok"}',
    });
    expect(results[0]?.url).toContain('/api/v1/health/ready');
    expect(results[0]?.interpretation).toContain('ready');
    expect(results[0]?.latencyMs).toBeGreaterThanOrEqual(0);

    expect(results[1]).toMatchObject({ status: 401, ok: false });
    expect(results[1]?.url).toContain('/api/v1/contents?page=1&size=1');
    expect(results[1]?.interpretation).toContain('401');
    expect(results[1]?.interpretation).toContain('expected when not logged in');
  });

  it('never sends an Authorization header', async () => {
    const fetchMock = jest.fn().mockResolvedValue(mockResponse(503, '{"status":"error"}'));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const results = await runConnectionDiagnostics();

    expect(results[0]?.status).toBe(503);
    expect(results[0]?.interpretation).toContain('NOT ready');
    for (const call of fetchMock.mock.calls) {
      const init = call[1] as RequestInit | undefined;
      const headers = (init?.headers ?? {}) as Record<string, string>;
      expect(Object.keys(headers).some((key) => key.toLowerCase() === 'authorization')).toBe(false);
    }
  });

  it('distinguishes connection failures (no HTTP response) from HTTP errors', async () => {
    globalThis.fetch = jest.fn(async () => {
      throw new TypeError('Network request failed');
    }) as unknown as typeof fetch;

    const results = await runConnectionDiagnostics();

    for (const result of results) {
      expect(result.status).toBeNull();
      expect(result.ok).toBe(false);
      expect(result.interpretation).toContain('Connection failed');
      expect(result.body).toContain('Network request failed');
      expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    }
  });
});
