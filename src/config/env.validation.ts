import Joi from 'joi';

const port = Joi.number().integer().min(1).max(65535);
const positiveDurationMs = Joi.number().integer().positive();

/**
 * Environment contract for the backend.
 *
 * The schema intentionally validates infrastructure and integration settings
 * only. Feature-level configuration (for example AI prompt settings) belongs
 * to the modules that own those features.
 */
export const envSchema = Joi.object({
  // Application
  NODE_ENV: Joi.string()
    .valid('development', 'test', 'production')
    .default('development'),
  PORT: port.default(3000),
  API_PREFIX: Joi.string().trim().default('api/v1'),
  APP_URL: Joi.string().uri().default('http://localhost:3000'),
  CORS_ORIGINS: Joi.string().default('http://localhost:3000'),

  // PostgreSQL
  DB_HOST: Joi.string().default('localhost'),
  DB_PORT: port.default(5432),
  DB_NAME: Joi.string().default('learnen'),
  DB_USER: Joi.string().default('learnen'),
  DB_PASSWORD: Joi.string().allow('').default(''),
  DATABASE_URL: Joi.string()
    .uri({ scheme: ['postgresql', 'postgres'] })
    .required(),
  DB_POOL_MAX: Joi.number().integer().min(1).default(10),
  DB_CONNECTION_TIMEOUT_MS: positiveDurationMs.default(5000),
  DB_IDLE_TIMEOUT_MS: positiveDurationMs.default(30000),

  // Redis (reserved for caching and BullMQ)
  REDIS_HOST: Joi.string().default('localhost'),
  REDIS_PORT: port.default(6379),
  REDIS_PASSWORD: Joi.string().allow('').default(''),

  // MinIO / S3-compatible object storage
  S3_ENDPOINT: Joi.string().uri().default('http://localhost:9000'),
  S3_REGION: Joi.string().default('us-east-1'),
  S3_BUCKET: Joi.string().default('learnen'),
  S3_ACCESS_KEY: Joi.string().default('learnen'),
  S3_SECRET_KEY: Joi.string().min(8).default('change-me-minio-secret'),
  S3_FORCE_PATH_STYLE: Joi.boolean().default(true),
  MINIO_API_PORT: port.default(9000),
  MINIO_CONSOLE_PORT: port.default(9001),

  // Authentication preparation (no auth workflow is implemented yet)
  JWT_ACCESS_SECRET: Joi.string().min(16).required(),
  JWT_REFRESH_SECRET: Joi.string().min(16).required(),
  JWT_ACCESS_EXPIRES_IN: Joi.string().default('15m'),
  JWT_REFRESH_EXPIRES_IN: Joi.string().default('7d'),

  // External FastAPI AI Engine
  AI_ENGINE_BASE_URL: Joi.string().uri().default('http://localhost:8080'),
  AI_ENGINE_API_KEY: Joi.string().allow('').default(''),
  AI_ENGINE_TIMEOUT: positiveDurationMs.default(30000),

  // Email (Mailpit locally)
  SMTP_HOST: Joi.string().default('localhost'),
  SMTP_PORT: port.default(1025),
  SMTP_USER: Joi.string().allow('').default(''),
  SMTP_PASSWORD: Joi.string().allow('').default(''),
  SMTP_FROM: Joi.string().email().default('no-reply@learnen.dev'),
  MAILPIT_UI_PORT: port.default(8025),

  // Logging and HTTP security
  LOG_LEVEL: Joi.string()
    .valid('fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent')
    .default('info'),
  REQUEST_ID_HEADER: Joi.string().default('x-request-id'),
  THROTTLE_TTL_MS: positiveDurationMs.default(60000),
  THROTTLE_LIMIT: Joi.number().integer().min(1).default(100),
});

/**
 * Validates the merged environment (process env plus `.env`) and returns the
 * coerced values that `ConfigService` will serve.
 */
export function validateEnv(
  config: Record<string, unknown>,
): Record<string, unknown> {
  const result = envSchema.validate(config, {
    abortEarly: false,
    allowUnknown: true,
    convert: true,
  });

  if (result.error) {
    throw new Error(`Environment validation failed: ${result.error.message}`);
  }

  return result.value as Record<string, unknown>;
}
