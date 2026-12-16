// One-time first-admin bootstrap. Runs INSIDE the backend container.
// - Generates a strong random password internally (never taken from argv/env,
//   so it never appears in shell history or process listings).
// - Fails closed: refuses if any ADMIN already exists, if the email is taken,
//   or if seed prerequisites (ADMIN role + contents:upload permission +
//   active default plan) are missing.
// - Creates User + default Subscription + audit rows in ONE transaction,
//   mirroring the normal registration flow (users.service createUser +
//   subscriptions.service createDefaultSubscription + AuditService.record).
// - Prints the generated password exactly once, only on successful creation.
//
// Column/enum audit against prisma/schema.prisma (no @@map anywhere, so
// table names equal model names):
//   "User"         id, email, passwordHash, displayName, roleId,
//                  status (AccountStatus: ACTIVE), createdAt, updatedAt
//   "Subscription" id, userId, planId, status (SubscriptionStatus: ACTIVE),
//                  startedAt, currentPeriodEnd, canceledAt,
//                  source (SubscriptionSource: PROMO), externalRef,
//                  createdAt, updatedAt
//   "AuditLog"     id, actorId (nullable), action, targetType, targetId,
//                  before, after, createdAt
//   "Role"/"Plan"/"Permission"/"RolePermission" are read-only lookups here.
//
// Usage: node bootstrap-admin.mjs <admin-email> [displayName]
import { randomBytes, randomUUID } from 'node:crypto';
import argon2 from 'argon2';
import pg from 'pg';

// Identical to PasswordService (src/modules/auth/services/password.service.ts).
const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 64 * 1024,
  timeCost: 3,
  parallelism: 4,
};

const email = (process.argv[2] ?? '').trim().toLowerCase();
const displayName = (process.argv[3] ?? 'Administrator').trim() || 'Administrator';
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 320) {
  console.error('Usage: node bootstrap-admin.mjs <admin-email> [displayName]');
  process.exit(1);
}
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('DATABASE_URL is not set in this environment; refusing to guess a database.');
  process.exit(1);
}

const password = randomBytes(24).toString('base64url');
const passwordHash = await argon2.hash(password, ARGON2_OPTIONS);

const client = new pg.Client({ connectionString: databaseUrl });
await client.connect();
try {
  await client.query('BEGIN');
  // Serialize concurrent bootstrap attempts so the first-admin check is atomic.
  await client.query(`SELECT pg_advisory_xact_lock(hashtext('learnen-bootstrap-admin'))`);

  const role = await client.query(`SELECT id FROM "Role" WHERE name = 'ADMIN'`);
  if (role.rowCount === 0) {
    throw new Error('ADMIN role not found — run the seed (prisma/seed.mjs) first.');
  }
  const adminRoleId = role.rows[0].id;

  const uploadPerm = await client.query(
    `SELECT count(*)::int AS c
     FROM "RolePermission" rp
     JOIN "Permission" p ON p.id = rp."permissionId"
     WHERE rp."roleId" = $1 AND p.key = 'contents:upload'`,
    [adminRoleId],
  );
  if (uploadPerm.rows[0].c === 0) {
    throw new Error(
      'ADMIN role lacks the contents:upload permission — seed is incomplete (prisma/seed.mjs).',
    );
  }

  const adminCount = await client.query(
    `SELECT count(*)::int AS c FROM "User" WHERE "roleId" = $1`,
    [adminRoleId],
  );
  if (adminCount.rows[0].c > 0) {
    await client.query('ROLLBACK');
    console.log('An ADMIN account already exists. Nothing changed (idempotent no-op).');
    process.exit(0);
  }

  const existing = await client.query(`SELECT id FROM "User" WHERE email = $1`, [email]);
  if (existing.rowCount > 0) {
    throw new Error('A user with this email already exists; refusing to modify it.');
  }

  const plan = await client.query(
    `SELECT id FROM "Plan" WHERE "isDefault" = true AND "isActive" = true LIMIT 1`,
  );
  if (plan.rowCount === 0) {
    throw new Error('No active default plan — run the seed first.');
  }
  const planId = plan.rows[0].id;

  const userId = randomUUID();
  const subscriptionId = randomUUID();

  await client.query(
    `INSERT INTO "User"
       (id, email, "passwordHash", "displayName", "roleId", status, "createdAt", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, 'ACTIVE', now(), now())`,
    [userId, email, passwordHash, displayName, adminRoleId],
  );
  await client.query(
    `INSERT INTO "Subscription"
       (id, "userId", "planId", status, source, "externalRef", "startedAt", "currentPeriodEnd", "canceledAt", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, 'ACTIVE', 'PROMO', 'default-plan', now(), NULL, NULL, now(), now())`,
    [subscriptionId, userId, planId],
  );
  await client.query(
    `INSERT INTO "AuditLog"
       (id, "actorId", action, "targetType", "targetId", before, after, "createdAt")
     VALUES ($1, NULL, 'user.created', 'user', $2, NULL, $3::jsonb, now())`,
    [
      randomUUID(),
      userId,
      JSON.stringify({ id: userId, email, roleId: adminRoleId, status: 'ACTIVE' }),
    ],
  );
  await client.query(
    `INSERT INTO "AuditLog"
       (id, "actorId", action, "targetType", "targetId", before, after, "createdAt")
     VALUES ($1, NULL, 'subscription.created', 'subscription', $2, NULL, $3::jsonb, now())`,
    [
      randomUUID(),
      subscriptionId,
      JSON.stringify({
        id: subscriptionId,
        userId,
        planId,
        status: 'ACTIVE',
        source: 'PROMO',
        externalRef: 'default-plan',
      }),
    ],
  );
  await client.query('COMMIT');

  const verify = await client.query(
    `SELECT u.email, u.status, r.name AS role
     FROM "User" u JOIN "Role" r ON r.id = u."roleId"
     WHERE u.id = $1`,
    [userId],
  );
  const selfCheckOk = await argon2.verify(passwordHash, password);
  console.log('ADMIN account created and verified:');
  console.log(`  email:  ${verify.rows[0].email}`);
  console.log(`  role:   ${verify.rows[0].role}`);
  console.log(`  status: ${verify.rows[0].status}`);
  console.log(`  argon2 self-check: ${selfCheckOk ? 'OK' : 'FAILED'}`);
  console.log(`  user id (for rollback reference): ${userId}`);
  console.log(
    `PASSWORD (save it now — shown once, never stored in plaintext anywhere): ${password}`,
  );
} catch (err) {
  await client.query('ROLLBACK').catch(() => undefined);
  console.error(`Bootstrap failed, nothing changed: ${err.message}`);
  process.exit(1);
} finally {
  await client.end();
}
