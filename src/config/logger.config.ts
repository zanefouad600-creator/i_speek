import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ConfigService } from '@nestjs/config';
import type { Params } from 'nestjs-pino';
import {
  DEFAULT_REQUEST_ID_HEADER,
  resolveRequestId,
} from './request-context.js';

/**
 * Builds the `nestjs-pino` configuration from validated environment values.
 */
export function buildPinoParams(config: ConfigService): Params {
  const headerName =
    config.get<string>('REQUEST_ID_HEADER') ?? DEFAULT_REQUEST_ID_HEADER;

  return {
    pinoHttp: {
      level: config.get<string>('LOG_LEVEL') ?? 'info',
      genReqId: (req: IncomingMessage, res: ServerResponse) => {
        const requestId = resolveRequestId(req, headerName);
        res.setHeader(headerName, requestId);
        return requestId;
      },
      redact: {
        paths: [
          'req.headers.authorization',
          'req.headers.cookie',
          'req.headers["x-api-key"]',
        ],
        censor: '[redacted]',
      },
    },
  };
}
