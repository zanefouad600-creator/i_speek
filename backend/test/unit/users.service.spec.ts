/* eslint-disable @typescript-eslint/require-await -- in-memory fakes resolve immediately by design */
import { UsersService } from '../../src/modules/users/users.service.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import type { AuditService } from '../../src/modules/audit/audit.service.js';
import type { OwnershipPolicyService } from '../../src/modules/authorization/ownership-policy.service.js';
import type { SubscriptionsService } from '../../src/modules/subscriptions/subscriptions.service.js';
import { AccountStatus } from '../../src/generated/prisma/enums.js';
import type { AuthenticatedUser } from '../../src/common/types/authenticated-user.js';

const userWithHash = {
  id: '11111111-1111-1111-1111-111111111111',
  email: 'user@example.com',
  passwordHash: '$argon2id$secret-hash-that-must-never-leak',
  displayName: 'Zane',
  roleId: '22222222-2222-2222-2222-222222222222',
  status: AccountStatus.ACTIVE,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-02T00:00:00Z'),
  role: { id: '22222222-2222-2222-2222-222222222222', name: 'USER' },
  subscriptions: [{ id: 'sub-1' }],
};

const actor = {
  id: userWithHash.id,
  email: userWithHash.email,
  roleId: userWithHash.roleId,
  roleName: 'USER',
  status: AccountStatus.ACTIVE,
} as AuthenticatedUser;

function makeService(prismaOverrides: Record<string, unknown>) {
  const audit = {
    record: async () => undefined,
  } as unknown as AuditService;
  const ownership = {
    assertUserResourceAccess: async () => undefined,
  } as unknown as OwnershipPolicyService;
  const subscriptions = {
    createDefaultSubscription: async () => undefined,
  } as unknown as SubscriptionsService;
  const prisma = {
    $transaction: async (input: unknown) => {
      if (Array.isArray(input)) {
        return Promise.all(input);
      }
      return (input as (tx: unknown) => Promise<unknown>)(prismaOverrides);
    },
    ...prismaOverrides,
  } as unknown as PrismaService;
  return new UsersService(prisma, audit, ownership, subscriptions);
}

function assertNoPasswordHash(value: unknown): void {
  expect(value).not.toHaveProperty('passwordHash');
  expect(JSON.stringify(value)).not.toContain('passwordHash');
  expect(JSON.stringify(value)).not.toContain(
    'secret-hash-that-must-never-leak',
  );
}

describe('UsersService response shaping', () => {
  it('getProfile strips passwordHash but keeps public fields and relations', async () => {
    const service = makeService({
      user: { findUnique: async () => ({ ...userWithHash }) },
    });

    const profile = await service.getProfile(userWithHash.id);

    assertNoPasswordHash(profile);
    expect(profile.email).toBe('user@example.com');
    expect(profile.displayName).toBe('Zane');
    expect(profile.role).toEqual(userWithHash.role);
    expect(profile.subscriptions).toEqual(userWithHash.subscriptions);
  });

  it('updateProfile returns the safe shape', async () => {
    const prismaOverrides = {
      user: {
        findUnique: async () => ({ ...userWithHash }),
        update: async () => ({ ...userWithHash, displayName: 'New Name' }),
      },
    };
    const service = makeService(prismaOverrides);

    const updated = await service.updateProfile(actor, {
      displayName: 'New Name',
    });

    assertNoPasswordHash(updated);
    expect(updated.displayName).toBe('New Name');
  });

  it('listUsers strips passwordHash from every item', async () => {
    const service = makeService({
      user: {
        findMany: async () => [{ ...userWithHash }],
        count: async () => 1,
      },
    });

    const result = await service.listUsers({});

    expect(result.total).toBe(1);
    assertNoPasswordHash(result.items[0]);
    expect(result.items[0]?.email).toBe('user@example.com');
  });

  it('createUser response contains no passwordHash', async () => {
    const service = makeService({
      role: {
        findUnique: async () => ({ id: userWithHash.roleId, name: 'USER' }),
      },
      user: { create: async () => ({ ...userWithHash }) },
    });

    const created = await service.createUser(
      {
        email: 'USER@example.com',
        passwordHash: '$argon2id$secret-hash-that-must-never-leak',
      },
      null,
    );

    assertNoPasswordHash(created);
    expect(created.email).toBe('user@example.com');
  });
});
