/**
 * Parses the comma-separated CORS origin allow-list.
 *
 * Wildcards are rejected in production so a deployment cannot accidentally
 * expose the API to every origin.
 */
export function resolveCorsOrigins(
  rawOrigins: string | undefined,
  nodeEnv: string,
): string[] {
  const origins = (rawOrigins ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);

  if (nodeEnv === 'production' && origins.includes('*')) {
    throw new Error(
      'CORS_ORIGINS must list explicit origins; "*" is not allowed in production',
    );
  }

  return origins;
}
