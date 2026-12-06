import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module.js';
import { resolveCorsOrigins } from './config/cors.js';
import { allowSwaggerUiAssets } from './config/swagger-csp.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  const config = app.get(ConfigService);
  const logger = app.get(Logger);

  app.useLogger(logger);

  const nodeEnv = config.get<string>('NODE_ENV', 'development');
  const apiPrefix = config.get<string>('API_PREFIX', 'api/v1');
  const port = config.get<number>('PORT', 3000);

  app.use(helmet());
  app.enableCors({
    origin: resolveCorsOrigins(config.get<string>('CORS_ORIGINS'), nodeEnv),
    credentials: true,
  });
  app.setGlobalPrefix(apiPrefix);
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );

  // Swagger is a developer aid. It is off by default in production and can be
  // opted back in explicitly with SWAGGER_ENABLED=true behind a trusted proxy.
  const swaggerEnabled =
    config.get<string>(
      'SWAGGER_ENABLED',
      nodeEnv === 'production' ? 'false' : 'true',
    ) === 'true';
  if (swaggerEnabled) {
    app.use(allowSwaggerUiAssets(apiPrefix));

    const swaggerConfig = new DocumentBuilder()
      .setTitle('Learning English API')
      .setDescription('Backend API for the Learning English application.')
      .setVersion('1.0')
      .addBearerAuth()
      .build();

    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup(`${apiPrefix}/docs`, app, document);
  }

  // Let Prisma close its pool and pino flush on SIGTERM/SIGINT.
  app.enableShutdownHooks();

  await app.listen(port, '0.0.0.0');
  logger.log(`HTTP server listening on port ${port}`, 'Bootstrap');
}

bootstrap().catch((error: unknown) => {
  // The Nest logger may not exist yet, so report bootstrap failures directly.
  console.error('Failed to start the application', error);
  process.exit(1);
});
