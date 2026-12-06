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
  // Public endpoint used ONLY for generating signed URLs (clients such as
  // a physical phone must be able to reach it). Falls back to S3_ENDPOINT
  // when empty — appropriate when S3_ENDPOINT is already a public URL.
  S3_PUBLIC_ENDPOINT: Joi.string().uri().allow('').default(''),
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
  PASSWORD_RESET_TOKEN_EXPIRES_IN: Joi.string().default('15m'),

  // Subscription lifecycle
  SUBSCRIPTION_GRACE_PERIOD_DAYS: Joi.number()
    .integer()
    .min(0)
    .max(90)
    .default(3),
  SUBSCRIPTION_EXPIRATION_ENABLED: Joi.boolean().default(true),
  SUBSCRIPTION_EXPIRATION_INTERVAL_MS: positiveDurationMs.default(3600000),

  // External FastAPI AI Engine
  AI_ENGINE_BASE_URL: Joi.string().uri().default('http://localhost:8080'),
  AI_ENGINE_API_KEY: Joi.string().allow('').default(''),
  AI_ENGINE_TIMEOUT: positiveDurationMs.default(30000),

  // Content processing V2
  CONTENT_MAX_UPLOAD_BYTES: Joi.number()
    .integer()
    .positive()
    .default(50 * 1024 * 1024),
  CONTENT_PAGE_MAX_CHARS: Joi.number()
    .integer()
    .min(100)
    .max(1900)
    .default(1500),
  CONTENT_TTS_VOICE: Joi.string().default('af_heart'),
  CONTENT_TTS_SPEED: Joi.number().positive().max(2).default(1.0),
  CONTENT_SYNTHESIS_PROVIDER: Joi.string().default('ai-engine'),
  CONTENT_SYNTHESIS_MODEL: Joi.string().default('kokoro'),
  CONTENT_LEASE_MS: positiveDurationMs.default(120000),
  CONTENT_STAGE_MAX_ATTEMPTS: Joi.number().integer().min(1).max(20).default(3),
  CONTENT_RETRY_BASE_MS: positiveDurationMs.default(5000),
  CONTENT_OUTBOX_BATCH_SIZE: Joi.number().integer().min(1).max(200).default(20),
  CONTENT_OUTBOX_INTERVAL_MS: positiveDurationMs.default(1000),
  CONTENT_RECOVERY_INTERVAL_MS: positiveDurationMs.default(30000),
  CONTENT_WORKER_CONCURRENCY: Joi.number().integer().min(1).max(50).default(5),
  CONTENT_SIGNED_URL_TTL_SECONDS: Joi.number()
    .integer()
    .positive()
    .default(900),
  CONTENT_PROCESSING_ENABLED: Joi.boolean().default(true),

  // Email (Mailpit locally)
  EMAIL_ENABLED: Joi.boolean().default(true),
  SMTP_HOST: Joi.string().default('localhost'),
  SMTP_PORT: port.default(1025),
  SMTP_USER: Joi.string().allow('').default(''),
  SMTP_PASSWORD: Joi.string().allow('').default(''),
  SMTP_FROM: Joi.string().email().default('no-reply@learnen.dev'),
  SMTP_FROM_NAME: Joi.string().allow('').default('LearnEN'),
  MAILPIT_UI_PORT: port.default(8025),
  PASSWORD_RESET_OTP_TTL_SECONDS: Joi.number()
    .integer()
    .min(60)
    .max(3600)
    .default(600),
  PASSWORD_RESET_RESEND_COOLDOWN_SECONDS: Joi.number()
    .integer()
    .min(0)
    .max(3600)
    .default(60),
  PASSWORD_RESET_MAX_ATTEMPTS: Joi.number().integer().min(1).max(20).default(5),

  // Google sign-in (ID-token audiences; empty = feature unconfigured)
  GOOGLE_ANDROID_CLIENT_ID: Joi.string().allow('').default(''),
  GOOGLE_WEB_CLIENT_ID: Joi.string().allow('').default(''),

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
