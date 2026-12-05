import type { IncomingMessage } from 'node:http';
import type { Request, Response } from 'express';
import { resolveCorsOrigins } from '../../src/config/cors.js';
import { validateEnv } from '../../src/config/env.validation.js';
import { resolveRequestId } from '../../src/config/request-context.js';
import { allowSwaggerUiAssets } from '../../src/config/swagger-csp.js';

const baseEnv = {
  DATABASE_URL: 'postgresql://user:password@localhost:5432/learnen',
  JWT_ACCESS_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'b'.repeat(32),
};

describe('resolveCorsOrigins', () => {
  it('trims and splits the configured origin list', () => {
    expect(
      resolveCorsOrigins(
        'http://localhost:3000, http://localhost:5173',
        'development',
      ),
    ).toEqual(['http://localhost:3000', 'http://localhost:5173']);
  });

  it('allows a wildcard outside production', () => {
    expect(resolveCorsOrigins('*', 'development')).toEqual(['*']);
  });

  it('rejects a wildcard in production', () => {
    expect(() => resolveCorsOrigins('*', 'production')).toThrow(
      /not allowed in production/,
    );
  });
});

describe('validateEnv', () => {
  it('applies defaults and coerces numeric values', () => {
    const env = validateEnv({ ...baseEnv, PORT: '4000', DB_POOL_MAX: '5' });

    expect(env.NODE_ENV).toBe('development');
    expect(env.PORT).toBe(4000);
    expect(env.DB_POOL_MAX).toBe(5);
    expect(env.API_PREFIX).toBe('api/v1');
  });

  it('rejects a missing DATABASE_URL', () => {
    const { DATABASE_URL: _unused, ...withoutDatabase } = baseEnv;

    expect(() => validateEnv(withoutDatabase)).toThrow(/DATABASE_URL/);
  });

  it('rejects short JWT secrets', () => {
    expect(() =>
      validateEnv({ ...baseEnv, JWT_ACCESS_SECRET: 'too-short' }),
    ).toThrow(/JWT_ACCESS_SECRET/);
  });
});

describe('allowSwaggerUiAssets', () => {
  const middleware = allowSwaggerUiAssets('api/v1');

  function run(path: string): {
    headers: Record<string, string>;
    nextCalled: boolean;
  } {
    const headers: Record<string, string> = {};
    let nextCalled = false;

    middleware(
      { path } as Request,
      {
        setHeader: (
          name: string,
          value: string | number | readonly string[],
        ) => {
          headers[name] = String(value);
        },
      } as unknown as Response,
      () => {
        nextCalled = true;
      },
    );

    return { headers, nextCalled };
  }

  it('relaxes CSP only for documentation routes', () => {
    const { headers, nextCalled } = run('/api/v1/docs');

    expect(headers['Content-Security-Policy']).toContain("'unsafe-inline'");
    expect(nextCalled).toBe(true);
  });

  it('leaves API routes on helmet defaults', () => {
    const { headers, nextCalled } = run('/api/v1/health');

    expect(headers['Content-Security-Policy']).toBeUndefined();
    expect(nextCalled).toBe(true);
  });
});

describe('resolveRequestId', () => {
  it('reuses an inbound correlation header', () => {
    const req = {
      headers: { 'x-request-id': 'inbound-id' },
    } as unknown as IncomingMessage;

    expect(resolveRequestId(req, 'x-request-id')).toBe('inbound-id');
  });

  it('generates once and reuses the value on later calls', () => {
    const req = { headers: {} } as unknown as IncomingMessage;

    const first = resolveRequestId(req, 'x-request-id');

    expect(first).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(resolveRequestId(req, 'x-request-id')).toBe(first);
  });
});
