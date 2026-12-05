/**
 * Environment defaults for Jest. Integration tests overwrite DATABASE_URL
 * with the Testcontainers connection string before the Nest module is loaded.
 */
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
process.env.CORS_ORIGINS ??= 'http://localhost:3000';
process.env.JWT_ACCESS_SECRET ??= 'test-access-secret-0123456789abcdef';
process.env.JWT_REFRESH_SECRET ??= 'test-refresh-secret-0123456789abcdef';
process.env.DATABASE_URL ??=
  'postgresql://learnen:learnen@localhost:5432/learnen_test?schema=public';
