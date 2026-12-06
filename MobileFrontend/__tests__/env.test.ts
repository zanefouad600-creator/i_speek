import { DEFAULT_API_BASE_URL, parseApiBaseUrl } from '@/lib/env';

describe('parseApiBaseUrl', () => {
  it('falls back to the local default when unset or blank', () => {
    expect(parseApiBaseUrl(undefined)).toBe(DEFAULT_API_BASE_URL);
    expect(parseApiBaseUrl('   ')).toBe(DEFAULT_API_BASE_URL);
  });

  it('strips trailing slashes so paths can be appended safely', () => {
    expect(parseApiBaseUrl('http://192.168.1.10:3000/api/v1/')).toBe(
      'http://192.168.1.10:3000/api/v1',
    );
    expect(parseApiBaseUrl('https://api.example.com/api/v1///')).toBe(
      'https://api.example.com/api/v1',
    );
  });

  it('rejects values without an http(s) scheme', () => {
    expect(() => parseApiBaseUrl('192.168.1.10:3000/api/v1')).toThrow();
    expect(() => parseApiBaseUrl('localhost:3000/api/v1')).toThrow();
  });
});
