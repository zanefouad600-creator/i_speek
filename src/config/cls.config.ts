import type { IncomingMessage } from 'node:http';
import type { ConfigService } from '@nestjs/config';
import type { ClsModuleFactoryOptions } from 'nestjs-cls';
import {
  DEFAULT_REQUEST_ID_HEADER,
  REQUEST_ID_CLS_KEY,
  resolveRequestId,
} from './request-context.js';

/**
 * Builds the `nestjs-cls` configuration so every request gets a store that
 * carries the same correlation id used by the HTTP logger.
 */
export function buildClsOptions(
  config: ConfigService,
): ClsModuleFactoryOptions {
  const headerName =
    config.get<string>('REQUEST_ID_HEADER') ?? DEFAULT_REQUEST_ID_HEADER;

  return {
    middleware: {
      mount: true,
      generateId: true,
      idGenerator: (req: IncomingMessage) => resolveRequestId(req, headerName),
      setup: (cls) => {
        cls.set(REQUEST_ID_CLS_KEY, cls.getId());
      },
    },
  };
}
