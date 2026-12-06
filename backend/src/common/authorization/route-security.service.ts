/* eslint-disable @typescript-eslint/no-unsafe-function-type */
import { Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  AUTHORIZATION_METADATA,
  type OwnershipRequirement,
  type QuotaRequirement,
  type ResolvedAuthorizationMetadata,
} from './metadata.js';
import type { PermissionKey } from './permission-keys.js';
import type { EntitlementKey } from './entitlement-keys.js';

/**
 * Reads and normalizes authorization metadata from a handler and its
 * controller.
 *
 * Precedence rules:
 * - Array requirements on the controller and handler are additive.
 * - Boolean flags prefer the handler over the controller.
 * - Public never overrides a requirement. A contradictory route is treated as
 *   protected at runtime and failed by the route-security audit.
 * - A route with no authorization metadata is not public; the authentication
 *   guard rejects it.
 */
@Injectable()
export class RouteSecurityService {
  constructor(private readonly reflector: Reflector) {}

  resolve(
    handler: Function,
    controller: Function,
  ): ResolvedAuthorizationMetadata {
    const targets = [handler, controller];

    const publicFlag =
      this.reflector.getAllAndOverride<boolean>(
        AUTHORIZATION_METADATA.PUBLIC,
        targets,
      ) === true;
    const authenticatedFlag =
      this.reflector.getAllAndOverride<boolean>(
        AUTHORIZATION_METADATA.AUTHENTICATED,
        targets,
      ) === true;

    const permissions = this.unique(
      this.reflector.getAllAndMerge<PermissionKey[]>(
        AUTHORIZATION_METADATA.PERMISSIONS,
        targets,
      ) ?? [],
    );
    const entitlements = this.unique(
      this.reflector.getAllAndMerge<EntitlementKey[]>(
        AUTHORIZATION_METADATA.ENTITLEMENTS,
        targets,
      ) ?? [],
    );
    const quota =
      this.reflector.getAllAndOverride<QuotaRequirement | undefined>(
        AUTHORIZATION_METADATA.QUOTA,
        targets,
      ) ?? null;
    const ownership =
      this.reflector.getAllAndOverride<OwnershipRequirement | undefined>(
        AUTHORIZATION_METADATA.OWNERSHIP,
        targets,
      ) ?? null;

    const hasRequirements =
      permissions.length > 0 ||
      entitlements.length > 0 ||
      quota !== null ||
      ownership !== null;

    const conflicts: string[] = [];
    if (publicFlag && hasRequirements) {
      conflicts.push('public-route-declares-security-requirements');
    }
    if (publicFlag && authenticatedFlag) {
      conflicts.push('public-route-also-requires-authentication');
    }
    if (
      quota !== null &&
      (!Number.isInteger(quota.amount) || quota.amount < 1)
    ) {
      conflicts.push('quota-amount-must-be-a-positive-integer');
    }

    return {
      isPublic: publicFlag && !hasRequirements && !authenticatedFlag,
      isExplicitlyDeclared: publicFlag || authenticatedFlag || hasRequirements,
      authenticated: authenticatedFlag || hasRequirements,
      permissions,
      entitlements,
      quota,
      ownership,
      conflicts,
    };
  }

  private unique<T>(values: readonly T[]): T[] {
    return [...new Set(values)];
  }
}
