import type { NextFunction, Request, Response } from 'express';

/**
 * Swagger UI ships an inline bootstrap script, which the strict default
 * Content-Security-Policy blocks. This middleware relaxes script/style CSP for
 * the documentation routes only; every API route keeps helmet's defaults.
 */
export const SWAGGER_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "base-uri 'self'",
  "font-src 'self' https: data:",
  "form-action 'self'",
  "frame-ancestors 'self'",
  "img-src 'self' data:",
  "object-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
].join('; ');

export function allowSwaggerUiAssets(
  apiPrefix: string,
): (req: Request, res: Response, next: NextFunction) => void {
  const docsPath = `/${apiPrefix.replace(/^\/+|\/+$/g, '')}/docs`;

  return (req, res, next) => {
    if (req.path === docsPath || req.path.startsWith(`${docsPath}/`)) {
      res.setHeader('Content-Security-Policy', SWAGGER_CONTENT_SECURITY_POLICY);
    }

    next();
  };
}
