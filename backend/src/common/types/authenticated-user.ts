import type { AccountStatus } from '../../generated/prisma/enums.js';

/** Server-side identity attached to the request after token verification. */
export interface AuthenticatedUser {
  id: string;
  email: string;
  roleId: string;
  roleName: string;
  status: AccountStatus;
}
