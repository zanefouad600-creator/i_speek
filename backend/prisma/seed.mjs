import 'dotenv/config';
import pg from 'pg';

/**
 * Idempotent configuration seed.
 *
 * Safe to run repeatedly. It upserts roles, permissions, plans, entitlements,
 * and plan-specific values. It never creates users and never rewrites
 * subscription history.
 *
 * Provisional commercial values are marked below. Product owners must approve
 * the real limits before launch.
 */

const ROLES = [
  { name: 'ADMIN', description: 'Platform administrator.' },
  { name: 'USER', description: 'Regular product user.' },
];

const PERMISSIONS = [
  ['users:read', 'Read user accounts and profiles.'],
  ['users:update', 'Update user account details.'],
  ['users:manage', 'Create users, change roles, suspend accounts.'],
  ['subscriptions:read', 'Read subscriptions and their history.'],
  ['subscriptions:manage', 'Grant, upgrade, renew, cancel subscriptions.'],
  ['plans:read', 'Read plans and entitlement configuration.'],
  ['plans:manage', 'Create and modify plans and entitlements.'],
  ['roles:read', 'Read roles and permission assignments.'],
  ['roles:manage', 'Create roles and change permission assignments.'],
  ['audit:read', 'Read the audit history.'],
  ['analytics:read', 'Read product analytics.'],
  ['contents:upload', 'Upload documents for content processing.'],
  ['contents:read', 'Read content processing status and pages.'],
  ['contents:manage', 'Retry, cancel, and manage content processing versions.'],
];

const ENTITLEMENTS = [
  ['feature:advanced_reports', 'FEATURE', 'NONE', 'Access advanced reports.'],
  ['feature:export', 'FEATURE', 'NONE', 'Export learning data.'],
  ['feature:priority_support', 'FEATURE', 'NONE', 'Priority support.'],
  [
    'quota:monthly_ai_requests',
    'QUOTA',
    'MONTHLY',
    'AI requests per calendar month.',
  ],
  [
    'quota:monthly_projects',
    'QUOTA',
    'MONTHLY',
    'Projects created per calendar month.',
  ],
  ['limit:max_file_size', 'LIMIT', 'NONE', 'Maximum upload size in MB.'],
  ['limit:max_projects', 'LIMIT', 'NONE', 'Maximum stored projects.'],
];

// PLACEHOLDER VALUES — require product-owner approval.
const PLANS = [
  {
    code: 'BASIC',
    name: 'Basic',
    isDefault: true,
    entitlements: {
      'feature:advanced_reports': { type: 'BOOLEAN', value: false },
      'feature:export': { type: 'BOOLEAN', value: false },
      'feature:priority_support': { type: 'BOOLEAN', value: false },
      'quota:monthly_ai_requests': { type: 'NUMBER', value: 100 },
      'quota:monthly_projects': { type: 'NUMBER', value: 3 },
      'limit:max_file_size': { type: 'NUMBER', value: 10 },
      'limit:max_projects': { type: 'NUMBER', value: 3 },
    },
  },
  {
    code: 'PRO',
    name: 'Pro',
    isDefault: false,
    entitlements: {
      'feature:advanced_reports': { type: 'BOOLEAN', value: true },
      'feature:export': { type: 'BOOLEAN', value: true },
      'feature:priority_support': { type: 'BOOLEAN', value: true },
      'quota:monthly_ai_requests': { type: 'UNLIMITED', value: null },
      'quota:monthly_projects': { type: 'UNLIMITED', value: null },
      'limit:max_file_size': { type: 'NUMBER', value: 100 },
      'limit:max_projects': { type: 'UNLIMITED', value: null },
    },
  },
];

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error('DATABASE_URL is required to run the seed.');
}

const client = new pg.Client({ connectionString: databaseUrl });

async function upsertRole(role) {
  const result = await client.query(
    `INSERT INTO "Role" ("id", "name", "description", "updatedAt")
     VALUES (gen_random_uuid(), $1, $2, now())
     ON CONFLICT ("name") DO UPDATE
       SET "description" = EXCLUDED."description", "updatedAt" = now()
     RETURNING "id"`,
    [role.name, role.description],
  );
  return result.rows[0].id;
}

async function upsertPermission([key, description]) {
  const result = await client.query(
    `INSERT INTO "Permission" ("id", "key", "description", "updatedAt")
     VALUES (gen_random_uuid(), $1, $2, now())
     ON CONFLICT ("key") DO UPDATE
       SET "description" = EXCLUDED."description", "updatedAt" = now()
     RETURNING "id"`,
    [key, description],
  );
  return result.rows[0].id;
}

async function upsertEntitlement([key, type, period, description]) {
  const result = await client.query(
    `INSERT INTO "Entitlement" ("id", "key", "type", "period", "description", "updatedAt")
     VALUES (gen_random_uuid(), $1, $2::"EntitlementType", $3::"QuotaPeriod", $4, now())
     ON CONFLICT ("key") DO UPDATE
       SET "type" = EXCLUDED."type",
           "period" = EXCLUDED."period",
           "description" = EXCLUDED."description",
           "updatedAt" = now()
     RETURNING "id"`,
    [key, type, period, description],
  );
  return result.rows[0].id;
}

async function upsertPlan(plan) {
  const result = await client.query(
    `INSERT INTO "Plan" ("id", "code", "name", "isDefault", "isActive", "updatedAt")
     VALUES (gen_random_uuid(), $1, $2, false, true, now())
     ON CONFLICT ("code") DO UPDATE
       SET "name" = EXCLUDED."name", "isActive" = true, "updatedAt" = now()
     RETURNING "id"`,
    [plan.code, plan.name],
  );
  return result.rows[0].id;
}

async function upsertPlanEntitlement(planId, entitlementId, value) {
  const valueType = value.type;
  const booleanValue = valueType === 'BOOLEAN' ? value.value : null;
  const numericValue = valueType === 'NUMBER' ? value.value : null;

  await client.query(
    `INSERT INTO "PlanEntitlement"
       ("id", "planId", "entitlementId", "valueType", "booleanValue", "numericValue", "updatedAt")
     VALUES (gen_random_uuid(), $1, $2, $3::"PlanEntitlementValueType", $4, $5, now())
     ON CONFLICT ("planId", "entitlementId") DO UPDATE
       SET "valueType" = EXCLUDED."valueType",
           "booleanValue" = EXCLUDED."booleanValue",
           "numericValue" = EXCLUDED."numericValue",
           "updatedAt" = now()`,
    [planId, entitlementId, valueType, booleanValue, numericValue],
  );
}

async function main() {
  await client.connect();
  try {
    await client.query('BEGIN');

    const roleIds = new Map();
    for (const role of ROLES) {
      roleIds.set(role.name, await upsertRole(role));
    }

    const permissionIds = new Map();
    for (const permission of PERMISSIONS) {
      permissionIds.set(permission[0], await upsertPermission(permission));
    }

    const adminRoleId = roleIds.get('ADMIN');
    for (const permissionId of permissionIds.values()) {
      await client.query(
        `INSERT INTO "RolePermission" ("roleId", "permissionId")
         VALUES ($1, $2)
         ON CONFLICT ("roleId", "permissionId") DO NOTHING`,
        [adminRoleId, permissionId],
      );
    }

    const entitlementIds = new Map();
    for (const entitlement of ENTITLEMENTS) {
      entitlementIds.set(entitlement[0], await upsertEntitlement(entitlement));
    }

    // Clear defaults first so the partial unique index never sees two.
    await client.query(
      `UPDATE "Plan" SET "isDefault" = false WHERE "isDefault" = true`,
    );

    for (const plan of PLANS) {
      const planId = await upsertPlan(plan);
      await client.query(
        `UPDATE "Plan" SET "isDefault" = $2, "updatedAt" = now() WHERE "id" = $1`,
        [planId, plan.isDefault],
      );

      for (const [key, value] of Object.entries(plan.entitlements)) {
        const entitlementId = entitlementIds.get(key);
        if (!entitlementId) {
          throw new Error(`Seed references unknown entitlement: ${key}`);
        }
        await upsertPlanEntitlement(planId, entitlementId, value);
      }
    }

    await client.query('COMMIT');
    console.log('Seed completed: roles, permissions, plans, entitlements.');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error('Seed failed', error);
  process.exitCode = 1;
});
