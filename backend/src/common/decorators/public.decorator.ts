import { SetMetadata } from '@nestjs/common';
import { AUTHORIZATION_METADATA } from '../authorization/metadata.js';

/**
 * Explicitly marks a route (or controller) as public.
 *
 * Public does not override other requirements: if a route also declares
 * permissions, entitlements, quota, ownership, or authentication, those
 * requirements win and the route audit reports the conflict.
 */
export const Public = (): MethodDecorator & ClassDecorator =>
  SetMetadata(AUTHORIZATION_METADATA.PUBLIC, true);

/**
 * Marks a route as requiring an authenticated identity without requiring a
 * specific permission or plan entitlement.
 */
export const Authenticated = (): MethodDecorator & ClassDecorator =>
  SetMetadata(AUTHORIZATION_METADATA.AUTHENTICATED, true);
