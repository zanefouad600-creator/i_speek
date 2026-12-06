import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { PrismaService } from '../../prisma/prisma.service.js';
import { RouteSecurityService } from '../../common/authorization/route-security.service.js';
import {
  PermissionDeniedException,
  UnauthorizedAccessException,
} from '../../common/errors/authorization-exceptions.js';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.js';

interface JwtPayload {
  sub?: unknown;
  iat?: number;
  exp?: number;
}

@Injectable()
export class JwtAuthenticationGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    private readonly routeSecurity: RouteSecurityService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') {
      return true;
    }

    const metadata = this.routeSecurity.resolve(
      context.getHandler(),
      context.getClass(),
    );

    if (!metadata.isExplicitlyDeclared) {
      // Deny-by-default: an unmarked handler is a server configuration bug and
      // is never treated as public or authenticated.
      throw new PermissionDeniedException();
    }

    if (metadata.isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<Request>();
    const token = this.extractBearerToken(request.headers.authorization);
    if (!token) {
      throw new UnauthorizedAccessException();
    }

    let payload: JwtPayload;
    try {
      payload = await this.jwt.verifyAsync<JwtPayload>(token, {
        algorithms: ['HS256'],
      });
    } catch {
      throw new UnauthorizedAccessException('The access token is invalid.');
    }

    if (typeof payload.sub !== 'string' || payload.sub.length === 0) {
      throw new UnauthorizedAccessException('The access token is invalid.');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      include: { role: true },
    });

    if (!user) {
      throw new UnauthorizedAccessException();
    }

    const actor: AuthenticatedUser = {
      id: user.id,
      email: user.email,
      roleId: user.roleId,
      roleName: user.role.name,
      status: user.status,
    };

    (request as Request & { user?: AuthenticatedUser }).user = actor;
    return true;
  }

  private extractBearerToken(header: string | string[] | undefined) {
    const value = Array.isArray(header) ? header[0] : header;
    if (!value) {
      return null;
    }
    const match = /^Bearer\s+(.+)$/i.exec(value.trim());
    return match?.[1]?.trim() || null;
  }
}
