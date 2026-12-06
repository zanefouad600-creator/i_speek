# LearnEN Backend API Contracts — Mobile Integration Reference

> Source-derived contract for the mobile frontend team. Every route, field,
> status code, and validation rule below was traced to the actual NestJS
> implementation (controllers → DTOs → services → guards → exception filter).
> Behaviour that was executed live against the running stack is marked
> **Verified**; behaviour read from code but not executed is **Inferred**;
> anything not present is marked **Not implemented**. Nothing in this
> document is a proposed design.

| Item                 | Value                                                                                     |
| -------------------- | ----------------------------------------------------------------------------------------- |
| Backend              | NestJS 12, TypeScript, Prisma 7, PostgreSQL                                               |
| Global prefix        | `/api/v1` (`API_PREFIX` env, `src/main.ts`)                                               |
| Port                 | `PORT` env, default `3000` — **not fixed**; configure the mobile base URL per environment |
| Docs (dev aid)       | Swagger UI at `{base}/api/v1/docs` (Bearer scheme), `src/main.ts`                         |
| Controllers audited  | **11**                                                                                    |
| Endpoints documented | **51** (incl. health)                                                                     |

---

## 1. Project and API overview

Modules (`backend/src/modules/`): `auth`, `users`, `authorization` (RBAC
guards/services), `plans`, `subscriptions`, `usage`, `features`,
`contents`, `audit`, `admin` (5 controllers). Cross-cutting code lives in
`backend/src/common/` (decorators, guards, errors, filters, interceptors).

Global request pipeline (`src/app.module.ts`, `src/main.ts`):

1. `ThrottlerGuard` — rate limiting (see §3.5).
2. `JwtAuthenticationGuard` — bearer-token verification, deny-by-default
   for unmarked routes.
3. `AccountStatusGuard` — suspended/deleted accounts rejected.
4. `PermissionsGuard` → `EntitlementsGuard` → `QuotaGuard`.
5. `QuotaConsumptionInterceptor` — reserves quota before quota-marked
   handlers, releases it if the handler throws.
6. `ValidationPipe` (`whitelist + forbidNonWhitelisted + transform`) — see §3.3.
7. `ApiExceptionFilter` — every error normalised to the shape in §4.

There is **no global success envelope**: successful responses are the raw
return values of controllers/services (objects, arrays, or empty bodies).
POST endpoints return **201** by NestJS default (no `@HttpCode` overrides
except content upload = 202). This is the single most surprising convention
for mobile clients — treat any 2xx as success, not just 200.

## 2. Base URL configuration

Backend:

- Listen port: `PORT` env var (default `3000`), bound on `0.0.0.0`
  (`src/main.ts`). In this development machine the backend has also run on
  `3001` via `PORT=3001` because another app occupied 3000 — **never hardcode
  a port in the mobile app**.
- Prefix: `API_PREFIX` env (default `api/v1`).

Mobile (`MobileFrontend/src/lib/env.ts`, `.env.example`):

- Base URL comes from `EXPO_PUBLIC_API_URL` and **already includes `/api/v1`**
  (default `http://localhost:3000/api/v1`). Endpoint paths in
  `src/api/endpoints.ts` are relative to it — do not repeat `/api/v1`.
- Physical device: `localhost` is the phone itself. Point
  `EXPO_PUBLIC_API_URL` at the PC's LAN address (same Wi-Fi), e.g.
  `http://192.168.x.x:3000/api/v1`. (For the Android emulator, `10.0.2.2`
  is the usual host-loopback alias — _inferred_, not verified in this repo.)
- `EXPO_PUBLIC_*` values are inlined at build time and must never contain secrets.

## 3. Global conventions

### 3.1 Authentication header

All non-public endpoints require:

```
Authorization: Bearer <accessToken>
```

Verified: `JwtAuthenticationGuard.extractBearerToken` accepts the
`Bearer` scheme case-insensitively with surrounding whitespace tolerated
(`src/modules/auth/jwt-authentication.guard.ts`). There are **no cookies**
anywhere in the auth flow (no cookie parsing/setting in auth module).

### 3.2 Content types

- JSON by default (`Content-Type: application/json`,
  `Accept: application/json` — also the mobile client's defaults in
  `MobileFrontend/src/api/client.ts`).
- `POST /contents` is the only multipart endpoint (see §7.5).

### 3.3 Validation

Global `ValidationPipe` with `whitelist: true`, `forbidNonWhitelisted: true`,
`transform: true`, implicit conversion enabled (`src/main.ts`):

- Unknown/extra fields in JSON bodies → **400** `VALIDATION_ERROR`.
- Query numbers are auto-converted (`?page=2` → `2`); DTO decorators still
  enforce ranges.
- Path params declared with `ParseUUIDPipe` return **400** for non-UUIDs
  (mapped to `VALIDATION_ERROR` by the filter; _inferred_ shape, same as §4).

### 3.4 Request/response identifiers

- Responses carry `x-request-id` (echoed/generated). Error bodies include
  `requestId` when present. Safe to log for support correlation.

### 3.5 Rate limiting

- Global: `THROTTLE_LIMIT` (default **100**) per `THROTTLE_TTL_MS`
  (default **60000**) — per IP, via `ThrottlerGuard`. Responses include
  `x-ratelimit-limit/-remaining/-reset` headers. **Verified live.**
- `POST /auth/login` additionally: **5/min** (`@Throttle` in
  `auth.controller.ts`). The same 5/min throttle applies to
  `POST /auth/forgot-password` and `POST /auth/reset-password`
  (added in the 2026-12-05 remediation). While throttled, login attempts
  return 429
  (`RATE_LIMITED` code; exact throttler message is framework-generated —
  _inferred_).

## 4. Error handling conventions

Source: `src/common/filters/api-exception.filter.ts`,
`src/common/errors/app.exception.ts`,
`src/common/errors/authorization-exceptions.ts`,
`src/common/errors/auth-exceptions.ts`.

Every error response is:

```json
{
  "statusCode": 401,
  "code": "UNAUTHORIZED",
  "message": "Authentication is required.",
  "timestamp": "2026-12-05T12:00:00.000Z",
  "path": "/api/v1/auth/me",
  "requestId": "…"
}
```

`details` is present only for validation and quota errors.

| `code`                  | HTTP | Meaning                                                                      | `details`                          |
| ----------------------- | ---- | ---------------------------------------------------------------------------- | ---------------------------------- |
| `UNAUTHORIZED`          | 401  | Missing/invalid/expired token, inactive account, invalid refresh/reset token | —                                  |
| `INVALID_CREDENTIALS`   | 401  | Unknown email **or** wrong password (deliberately indistinguishable)         | —                                  |
| `ACCOUNT_SUSPENDED`     | 403  | Account suspended (login and all authenticated routes)                       | —                                  |
| `FORBIDDEN`             | 403  | Missing required permission; also deny-by-default for unmarked routes        | —                                  |
| `PLAN_UPGRADE_REQUIRED` | 403  | Plan lacks the required entitlement                                          | —                                  |
| `QUOTA_EXCEEDED`        | 429  | Usage quota exhausted                                                        | `{limit, used, remaining, period}` |
| `RATE_LIMITED`          | 429  | Throttler limit (global or login)                                            | —                                  |
| `RESOURCE_NOT_FOUND`    | 404  | Missing resource; also used to _hide_ cross-user resources                   | —                                  |
| `VALIDATION_ERROR`      | 400  | DTO validation failed                                                        | `{errors: string[]}`               |
| `CONFLICT`              | 409  | e.g. duplicate email on register                                             | —                                  |
| `LAST_ADMIN_PROTECTED`  | 409  | Demoting/suspending the last active admin                                    | —                                  |
| `INTERNAL_ERROR`        | 500  | Unhandled errors (message never leaks internals)                             | —                                  |

Validation example (**Verified** live):

```json
{
  "statusCode": 400,
  "code": "VALIDATION_ERROR",
  "message": "The request payload is invalid.",
  "details": { "errors": ["refreshToken should not be empty", "refreshToken must be a string"] },
  "timestamp": "…",
  "path": "/api/v1/auth/refresh",
  "requestId": "…"
}
```

Mobile note: the existing `ApiError` class in
`MobileFrontend/src/api/client.ts` sets `code` from the **axios transport
code** (e.g. `ERR_NETWORK`), _not_ the backend machine code. The backend
code is at `error.data.code` on the preserved response body
(`body.code`, typed loosely via the index signature in
`src/api/types.ts`). Feature code must branch on `data.code`, not
`ApiError.code`.

## 5. Authentication lifecycle (verified in code + live)

Sources: `src/modules/auth/auth.controller.ts`, `auth.service.ts`,
`services/token.service.ts`, `services/refresh-token.service.ts`,
`services/password.service.ts`, `services/redis.service.ts`,
`jwt-authentication.guard.ts`, `common/guards/account-status.guard.ts`.

### 5.1 Direct answers

| Question                               | Answer                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tokens in JSON, cookies, or both?      | **JSON only.** Register/login/refresh return `{user, tokens}` in the body. No cookies are set or read for auth.                                                                                                                                                                                                                                          |
| Exact Authorization header?            | `Authorization: Bearer <accessToken>`                                                                                                                                                                                                                                                                                                                    |
| Refresh needs body, cookie, or header? | **JSON body**: `POST /auth/refresh` with `{"refreshToken": "…"}`. No cookie/header alternative.                                                                                                                                                                                                                                                          |
| Exact refresh response?                | `201 {user:{id,email,displayName?}, tokens:{accessToken,refreshToken,tokenType:"Bearer",expiresIn}}` — **both tokens are new** (rotation).                                                                                                                                                                                                               |
| Concurrent refreshes safe?             | **No — unsafe by design.** Rotation is single-use; presenting an already-rotated token is treated as theft: **all** of the user's sessions are revoked and the call returns 401. The mobile client MUST single-flight refresh (one in-flight promise shared by all 401 handlers) and must persist the new refresh token before retrying queued requests. |
| After a failed refresh?                | The session is dead: clear stored tokens, route to login. There is no re-login recovery path besides credentials. (A reuse-detected refresh also kills every other device — see §5.3.)                                                                                                                                                                   |
| Is logout idempotent?                  | **Yes** (within refresh-token validity). Repeating logout with the same access + refresh tokens returns 201 again instead of 401. Expired/invalid refresh tokens still return 401. Always clear local tokens regardless.                                                                                                                                 |
| CSRF considerations?                   | **None for mobile.** Auth is bearer-header based, not cookie based; there is no cookie session to ride. (CORS `credentials: true` exists for browsers and is irrelevant natively.)                                                                                                                                                                       |

### 5.2 Token mechanics

- Access token: JWT `{sub, jti, iat, exp}`, signed with
  `JWT_ACCESS_SECRET`, TTL `JWT_ACCESS_EXPIRES_IN` (default **15m**).
  `expiresIn` in responses is this TTL in seconds (900 by default).
- Refresh token: JWT `{sub, jti, tokenUse:"refresh", iat, exp}`, signed
  with `JWT_REFRESH_SECRET`, TTL `JWT_REFRESH_EXPIRES_IN` (default **7d**).
  Access and refresh secrets are distinct; token-use is cross-checked
  (a refresh token used as a bearer token fails signature/scope checks).
- Passwords: Argon2id (`services/password.service.ts`); rehash-on-login
  when parameters age. Password rules in DTOs: **8–128 chars** (no
  complexity rules — _verified_ in DTO decorators).
- Access validation per request: signature + expiry, then the user row is
  loaded from PostgreSQL (status/role always fresh — suspension or role
  change applies immediately, even to unexpired tokens). **Verified in code.**

### 5.3 Refresh storage, rotation, reuse (Redis)

- Each login/register creates an independent session record
  `rt:<userId>:<jti>` in Redis holding a SHA-256 hash of the refresh token,
  TTL = refresh TTL. Multiple devices/sessions per user are supported.
- `POST /auth/refresh` **rotates atomically**: the presented record is
  marked used, then a new pair is issued.
- **Reuse detection:** unknown record, hash mismatch, or already-used
  record ⇒ revoke **all** sessions for that user, then
  `401 UNAUTHORIZED "Invalid refresh token."` (Verified live:
  reuse of an old token after rotation → 401, and the rotated successor
  was also revoked.)
- Expired/invalid-signature refresh tokens → same 401, no revocation.

### 5.4 Logout & session invalidation semantics

- `POST /auth/logout` (auth + body `{refreshToken}`): revokes **only that**
  session's refresh record. It is **idempotent**: repeating it with the same
  pair returns 201 (the desired end state already holds). An _expired_
  refresh token still returns 401. The access token remains technically
  valid until its ≤15 min expiry (stateless JWT) — the mobile app must
  discard it locally.
- `POST /auth/logout-all`: revokes every refresh session for the user.
- Change-password and password-reset also revoke **all** refresh sessions.
  Already-issued access tokens still work until expiry (≤15 min) —
  _inferred_ from stateless verification; plan UX accordingly
  (e.g. after password change, force re-login locally anyway).
- There is **no session-list / revoke-one-device endpoint** (§10).

### 5.5 What happens when a token expires mid-request

- Missing token → `401 UNAUTHORIZED "Authentication is required."`
- Expired/malformed/wrong-secret token →
  `401 UNAUTHORIZED "The access token is invalid."`
- Suspended account (any authenticated route) →
  `403 ACCOUNT_SUSPENDED "This account has been suspended."`
- Deleted account → `401 UNAUTHORIZED`.
- User not found (token for a removed user) → `401 UNAUTHORIZED`.

Recommended mobile flow (recommendation, not backend behaviour): on
`401 UNAUTHORIZED` from a non-auth endpoint, run **one** single-flight
refresh; on refresh success retry the original request once with the new
access token; on refresh failure clear tokens and go to login. Never
retry with the old tokens, and never refresh in parallel.

### 5.6 Forgot/reset password — OTP flow (implemented)

Password recovery is a 3-step email-OTP flow backed by the
`PasswordResetChallenge` table (only SHA-256 hashes stored):

1. `POST /auth/forgot-password` — always the same generic 201 message.
   For a known email it generates a 6-digit code (`crypto.randomInt`),
   stores only its hash (TTL `PASSWORD_RESET_OTP_TTL_SECONDS`, default
   600s), supersedes previous active challenges, and **sends the code by
   email** via the SMTP `EmailService` (Mailpit locally on :1025).
   Resends inside `PASSWORD_RESET_RESEND_COOLDOWN_SECONDS` (default 60s)
   are silently suppressed (existing code stays valid). Throttled 5/min.
2. `POST /auth/password-reset/verify-code` `{email, code}` — validates
   hash (constant-time), expiry, and attempts (max
   `PASSWORD_RESET_MAX_ATTEMPTS`, default 5, then locked). On success
   returns `{resetToken, expiresIn}` — a short-lived single-use UUID
   challenge (only its hash stored). Throttled 5/min.
3. `POST /auth/reset-password` `{token, newPassword}` — `token` is the
   step-2 reset token (not the OTP). Consumption is atomic
   (conditional `VERIFIED→CONSUMED` transition in the reset transaction);
   success revokes all refresh sessions and audits
   `user.password_changed`. Reuse → `401 UNAUTHORIZED`.

> **Breaking change vs. the previous contract:** the old Redis UUID reset
> token no longer exists; clients must use the OTP → resetToken flow.
> **Verified live** against Mailpit (register → forgot → code email →
> verify → reset → old/new password logins). OTP delivery failures are
> logged (without the code) and never change the generic API response.

### 5.7 Registration/login notes

- Register lowercases/trims email, creates role `USER`, an (empty)
  default-plan subscription, hashes the password with Argon2id, and
  immediately returns a session (no email verification anywhere — there is
  no `emailVerified` field or endpoint, §10).
- Duplicate email → `409 CONFLICT "A user with this email already exists."`
- Login: unknown email, missing password hash, and wrong password all
  return identical `401 INVALID_CREDENTIALS "Invalid email or password."`
  (anti-enumeration, verified live). Suspended → `403 ACCOUNT_SUSPENDED`;
  deleted-status accounts → `401 UNAUTHORIZED`.
- `displayName` is omitted from JSON when null (`undefined` fields are
  dropped) in auth responses.

## 6. Complete endpoint inventory

All routes are under `/api/v1`. “Auth” = required credential;
“Perms” = required permission keys (see permission registry in
`backend/src/common/authorization/permission-keys.ts`).

### 6.1 Health & auth (`AppController`, `AuthController`)

| #   | Method & route                          | Auth                 | Perms              | Success                      | Mobile-ready             |
| --- | --------------------------------------- | -------------------- | ------------------ | ---------------------------- | ------------------------ |
| 1   | `GET /health`                           | public               | —                  | 200                          | ✅                       |
| 2   | `POST /auth/register`                   | public               | —                  | 201                          | ✅                       |
| 3   | `POST /auth/login`                      | public               | — (5/min throttle) | 201                          | ✅                       |
| 4   | `POST /auth/refresh`                    | public + body token  | —                  | 201                          | ✅ (single-flight!)      |
| 5   | `POST /auth/logout`                     | bearer + body token  | —                  | 201 empty (idempotent)       | ✅                       |
| 6   | `GET /auth/me`                          | bearer               | —                  | 200                          | ✅                       |
| 7   | `POST /auth/logout-all`                 | bearer               | —                  | 201 empty                    | ✅                       |
| 8   | `POST /auth/forgot-password`            | public               | —                  | 201 `{message}` (OTP email)  | ✅                       |
| 9   | `POST /auth/password-reset/verify-code` | public               | — (5/min throttle) | 201 `{resetToken,expiresIn}` | ✅                       |
| 10  | `POST /auth/reset-password`             | public + reset token | — (5/min throttle) | 201 `{message}`              | ✅                       |
| 11  | `POST /auth/change-password`            | bearer               | —                  | 201 empty (+ email sent)     | ✅                       |
| 12  | `POST /auth/google`                     | public               | — (5/min throttle) | 201 shared auth body         | ✅ (needs Google config) |
| 13  | `POST /auth/google/link`                | bearer               | —                  | 201 `{linked,…}`             | ✅                       |

### 6.2 Users & subscriptions

| #   | Method & route                  | Auth   | Perms                 | Success                  |
| --- | ------------------------------- | ------ | --------------------- | ------------------------ |
| 14  | `GET /users/me`                 | bearer | —                     | 200 safe user DTO        |
| 15  | `PATCH /users/me`               | bearer | —                     | 200 safe user DTO        |
| 16  | `GET /users/:id`                | bearer | self, or `users:read` | 200 / 404-hidden         |
| 17  | `GET /subscriptions/me`         | bearer | —                     | 200 `{current, history}` |
| 18  | `POST /subscriptions/me/cancel` | bearer | —                     | 201 subscription         |

### 6.3 Features (entitlement/quota demo surface)

| #   | Method & route                    | Auth   | Gate                                         | Success          |
| --- | --------------------------------- | ------ | -------------------------------------------- | ---------------- |
| 19  | `GET /features/advanced-reports`  | bearer | entitlement `feature:advanced_reports`       | 200              |
| 20  | `GET /features/export`            | bearer | entitlement `feature:export`                 | 200              |
| 21  | `GET /features/ai-requests/usage` | bearer | quota entitlement must exist on plan         | 200 quota status |
| 22  | `POST /features/ai-requests`      | bearer | quota `quota:monthly_ai_requests` (consumed) | 201              |

These four are explicitly placeholder endpoints exercising
entitlement/quota enforcement (`features.controller.ts` comment) — contracts
are real, product semantics are demo-level.

### 6.4 Contents & reading

| #   | Method & route                        | Auth   | Perms                    | Success                       |
| --- | ------------------------------------- | ------ | ------------------------ | ----------------------------- |
| 23  | `GET /contents?page&size`             | bearer | owner/admin rules (§7.5) | 200 `{items,total,page,size}` |
| 24  | `POST /contents`                      | bearer | `contents:upload`        | 202 `{id,version,status}`     |
| 25  | `GET /contents/:id`                   | bearer | owner/admin or published | 200                           |
| 26  | `GET /contents/:id/pages?page&size`   | bearer | owner/admin or published | 200 `{items,total,page,size}` |
| 27  | `GET /contents/:id/pages/:pageNumber` | bearer | owner/admin or published | 200 page+audio+alignment      |
| 28  | `POST /contents/:id/retry`            | bearer | `contents:manage`        | 201 `{retriedStages}`         |
| 29  | `POST /contents/:id/cancel`           | bearer | `contents:manage`        | 201 `{cancelled}`             |

### 6.5 Admin (authenticated; permission-gated; low mobile relevance)

| #   | Method & route                                                     | Perms                  | Success                         |
| --- | ------------------------------------------------------------------ | ---------------------- | ------------------------------- |
| 30  | `GET /admin/users?limit&offset&status&role&search`                 | `users:read`           | 200 `{items,total}`             |
| 31  | `POST /admin/users`                                                | `users:manage`         | 201 user                        |
| 32  | `GET /admin/users/:id`                                             | `users:read`           | 200 user                        |
| 33  | `PATCH /admin/users/:id/role`                                      | `users:manage`         | 200 user                        |
| 34  | `PATCH /admin/users/:id/status`                                    | `users:manage`         | 200 user                        |
| 35  | `GET /admin/roles`                                                 | `roles:read`           | 200 Role[]                      |
| 36  | `GET /admin/permissions`                                           | `roles:read`           | 200 Permission[]                |
| 37  | `POST /admin/roles`                                                | `roles:manage`         | 201 Role                        |
| 38  | `PUT /admin/roles/:id/permissions`                                 | `roles:manage`         | 200 Role                        |
| 39  | `GET /admin/plans`                                                 | `plans:read`           | 200 Plan[]                      |
| 40  | `GET /admin/plans/:id`                                             | `plans:read`           | 200 Plan                        |
| 41  | `POST /admin/plans`                                                | `plans:manage`         | 201 Plan                        |
| 42  | `PATCH /admin/plans/:id`                                           | `plans:manage`         | 200 Plan                        |
| 43  | `PUT /admin/plans/:id/entitlements`                                | `plans:manage`         | 200 Plan                        |
| 44  | `GET /admin/entitlements`                                          | `plans:read`           | 200 Entitlement[]               |
| 45  | `POST /admin/entitlements`                                         | `plans:manage`         | 201 Entitlement (upsert by key) |
| 46  | `GET /admin/users/:userId/subscriptions`                           | `subscriptions:read`   | 200 Subscription[]              |
| 47  | `POST /admin/users/:userId/subscriptions/grant`                    | `subscriptions:manage` | 201 Subscription                |
| 48  | `POST /admin/users/:userId/subscriptions/upgrade`                  | `subscriptions:manage` | 201 Subscription                |
| 49  | `POST /admin/subscriptions/:id/cancel`                             | `subscriptions:manage` | 201 Subscription                |
| 50  | `POST /admin/subscriptions/:id/renew`                              | `subscriptions:manage` | 201 Subscription                |
| 51  | `GET /admin/audit?action&targetType&targetId&actorId&limit&offset` | `audit:read`           | 200 `{items,total}`             |

**Count check:** 11 controllers, 47 endpoints, all documented in §7
(admin endpoints in §7.7 at field level).

## 7. Detailed endpoint contracts

Conventions for this section: examples use fake UUIDs/tokens. `201` on POST
is the NestJS default (verified live for register/login/refresh/logout).
Field optionality follows DTO decorators (`whitelist + forbidNonWhitelisted`
— extra fields are rejected, §3.3).

### 7.1 Authentication (`src/modules/auth/auth.controller.ts` → `auth.service.ts`)

Shared success body for register/login/refresh (**Verified**):

```json
{
  "user": {
    "id": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
    "email": "learner@example.com",
    "displayName": "Zane"
  },
  "tokens": {
    "accessToken": "eyJ…(JWT)…",
    "refreshToken": "eyJ…(JWT)…",
    "tokenType": "Bearer",
    "expiresIn": 900
  }
}
```

`displayName` is omitted when null. `expiresIn` = access-token TTL in seconds.

#### #2 `POST /auth/register` — public

Request (`auth-register.dto.ts`): `email` (valid email, ≤320, required),
`password` (string 8–128, required), `displayName` (optional, ≤120; trimmed,
empty→omitted).

```json
{ "email": "Learner@Example.com", "password": "correct-horse-9", "displayName": "Zane" }
```

- 201: shared body above. Creates `USER` role account + default-plan subscription.
- Errors: `400 VALIDATION_ERROR`, `409 CONFLICT` (duplicate email),
  `429 RATE_LIMITED` (global throttle).

#### #3 `POST /auth/login` — public, throttled 5/min

Request (`auth-login.dto.ts`): `email`, `password` (8–128 — note: a shorter
password fails _validation_ with 400 before credential checking).

```json
{ "email": "learner@example.com", "password": "correct-horse-9" }
```

- 201: shared body. Each login creates a **new** independent session.
- Errors: `401 INVALID_CREDENTIALS`, `403 ACCOUNT_SUSPENDED`,
  `401 UNAUTHORIZED` (deleted account), `429 RATE_LIMITED` (5/min, then global).

#### #4 `POST /auth/refresh` — public, token in body

Request (`auth-refresh.dto.ts`): `{"refreshToken": "…"}` (non-empty, ≤512).

- 201: shared body with **rotated** tokens (old refresh token is now burnt).
- Errors: `401 UNAUTHORIZED "Invalid refresh token."` for invalid/expired/
  unknown/used tokens. Reuse of a burnt token also **revokes all sessions**
  (§5.3). `400 VALIDATION_ERROR` for missing/oversized field.
- Mobile is **not** expected to send the access token here.

#### #5 `POST /auth/logout` — bearer + body token

Request: `{"refreshToken": "…"}` (same DTO). The token must belong to the
caller.

- 201: empty body. Only that session's refresh record is revoked.
  **Idempotent**: a repeat call with the same still-valid refresh token
  succeeds (201) even though the record is already gone.
- Errors: `401 UNAUTHORIZED` (missing/invalid access token; token of
  another user; expired/invalid refresh token).

#### #6 `GET /auth/me` — bearer

- 200: `{"id": "…", "email": "…", "displayName": "…"}` (safe subset —
  use this in mobile, not `/users/me`).

#### #7 `POST /auth/logout-all` — bearer

- 201: empty body. Revokes **all** refresh sessions for the user.

#### #8 `POST /auth/forgot-password` — public, throttled 5/min

Request (`auth-forgot-password.dto.ts`): `{"email": "…"}` (valid email ≤320).

- 201 always (for valid DTOs): `{"message": "If an account exists for this email, password reset instructions will be sent."}`
- For a known email, a **6-digit OTP is emailed** (SMTP/Mailpit) and only its
  SHA-256 hash is stored (`PasswordResetChallenge`, TTL
  `PASSWORD_RESET_OTP_TTL_SECONDS` default 600s). Resends within
  `PASSWORD_RESET_RESEND_COOLDOWN_SECONDS` (default 60s) are suppressed.
  Response never reveals account existence. **Verified live via Mailpit.**

#### #9 `POST /auth/password-reset/verify-code` — public, throttled 5/min

Request (`auth-verify-reset-code.dto.ts`): `email` (valid ≤320),
`code` (string, exactly 6 digits).

- 201: `{"resetToken": "…", "expiresIn": 600}` — short-lived, single-use
  reset authorization token (only its hash is stored).
- Errors: `401 UNAUTHORIZED "Invalid or expired verification code."` for
  unknown email, wrong code, expired code, already-consumed challenge, or
  locked challenge (after `PASSWORD_RESET_MAX_ATTEMPTS` wrong tries,
  default 5). `400 VALIDATION_ERROR` for malformed DTO.

#### #10 `POST /auth/reset-password` — public, throttled 5/min

Request (`auth-reset-password.dto.ts`): `token` (the step-2 reset token,
non-empty ≤512), `newPassword` (8–128).

- 201: `{"message": "Password has been reset successfully."}`
- Errors: `401 UNAUTHORIZED "Invalid or expired password reset token."`
  (unknown/expired/consumed). Consumption is atomic; success revokes all
  refresh sessions and audits `user.password_changed`.

#### #13 `POST /auth/change-password` — bearer

Request (`auth-change-password.dto.ts`): `newPassword` (required 8–128),
`currentPassword` (**required** 8–128 — mandatory since the 2026-12-05
security remediation; omitting it is a `400 VALIDATION_ERROR`).

- 201: empty body. Revokes all refresh sessions **and sends a
  password-changed security notification email** (best-effort: mail
  failure never fails or rolls back the change).
- Errors: `400 VALIDATION_ERROR` (missing/short fields),
  `401 UNAUTHORIZED "Current password is incorrect."` (wrong current
  password, or account has no password set).

#### #12 `POST /auth/google` — public, throttled 5/min

Request (`auth-google.dto.ts`): `{"idToken": "…"}` (non-empty ≤4096) — a
**Google ID token** from the mobile Google SDK. The backend verifies it
independently with `google-auth-library` (signature, issuer, audience =
`GOOGLE_ANDROID_CLIENT_ID`/`GOOGLE_WEB_CLIENT_ID` env, expiry) and
requires `email_verified`. Never send a Google _access_ token.

- 201: the shared `{user, tokens}` auth body (same LearnEN JWT pair as
  password login; no separate Google session). New verified identities
  auto-register (role `USER`, default subscription, **no local password**);
  linked identities sign into their existing account.
- Errors: `401 UNAUTHORIZED` (invalid/expired/wrong-audience/unverified
  token), `403 ACCOUNT_SUSPENDED`, `409 CONFLICT` when the verified email
  belongs to an existing password account (**never auto-linked** — sign in
  with the password, then use #13), `503` when Google client IDs are not
  configured on the server (surfaced as `INTERNAL_ERROR` code with generic
  message by the 5xx filter masking).
- Google-only accounts cannot use password login (`401 INVALID_CREDENTIALS`)
  or change-password (no current password exists). Logout/logout-all work
  exactly as for password sessions (LearnEN-side invalidation only).

#### #13 `POST /auth/google/link` — bearer

Request: same `{"idToken": "…"}` body. Requires an authenticated LearnEN
session **and** a verified Google token whose email matches the account
email. Links the Google `sub` to the account (audited
`external_account.linked`).

- 201: `{"linked": true, "provider": "google", "email": "…"}`
- Errors: `403 FORBIDDEN` (email mismatch), `409 CONFLICT` (this Google
  account linked elsewhere, or account already has a Google link),
  `401 UNAUTHORIZED` (bad token / no session).

### 7.2 Users & profile (`users.controller.ts` → `users.service.ts`)

> ✅ **Fixed (2026-12-05 security remediation):** these endpoints previously
> returned the raw Prisma `User` record **including `passwordHash`**. They
> now return an explicit safe DTO (`UserResponse` in `users.service.ts`):
> `id, email, displayName, roleId, status, createdAt, updatedAt` plus the
> relations listed per-endpoint below (`role`, and for `/me` also latest
> `subscriptions`). `passwordHash` never appears in any response.

#### #14 `GET /users/me` — bearer

- 200: safe user DTO (see note above), e.g.:

```json
{
  "id": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
  "email": "learner@example.com",
  "displayName": "Zane",
  "roleId": "…",
  "status": "ACTIVE",
  "createdAt": "2026-12-05T12:00:00.000Z",
  "updatedAt": "2026-12-05T12:00:00.000Z",
  "role": { "id": "…", "name": "USER", "description": "…", "createdAt": "…", "updatedAt": "…" },
  "subscriptions": [{ "…": "latest subscription with nested plan" }]
}
```

#### #15 `PATCH /users/me` — bearer

Request (`user.dto.ts` → `UpdateProfileDto`): `displayName` optional ≤120 —
the **only** updatable profile field. No avatar, preferences, locale, etc.

- 200: safe updated user DTO (same shape as #11 without relations).
- Errors: `400 VALIDATION_ERROR` (extra fields rejected), `404` if user vanished.

#### #16 `GET /users/:id` — bearer, ownership policy

- `:id` must be a UUID (`400` otherwise).
- Self-access always allowed. Cross-user requires `users:read`;
  otherwise the resource is hidden as `404 RESOURCE_NOT_FOUND`
  (_verified in code_: `RequireOwnership` + `assertUserResourceAccess`).
- 200: safe user DTO with nested `role` (no subscriptions on this route).

### 7.3 Subscriptions (`subscriptions.controller.ts` → `subscriptions.service.ts`)

#### #17 `GET /subscriptions/me` — bearer

- 200:

```json
{
  "current": {
    "subscriptionId": null,
    "planId": "…",
    "planCode": "BASIC",
    "planName": "Basic",
    "status": "DEFAULT",
    "effectiveUntil": null,
    "entitlements": [
      {
        "entitlementId": "…",
        "key": "quota:monthly_ai_requests",
        "type": "QUOTA",
        "period": "MONTHLY",
        "valueType": "NUMBER",
        "booleanValue": null,
        "numericValue": 100,
        "unlimited": false
      }
    ]
  },
  "history": [{ "…": "raw Subscription with nested plan.entitlements[].entitlement" }]
}
```

- `current` is the _effective_ access: an access-granting subscription if
  one is still within its period(+grace), otherwise the active default plan
  with `status: "DEFAULT"` and `subscriptionId: null`. It is never null in
  normal operation (a missing default plan is a server misconfiguration → 500).
- `history`: all subscriptions, newest first, raw entities with nested plan.

#### #18 `POST /subscriptions/me/cancel` — bearer

- 201: updated raw Subscription. Cancellation preserves access until
  `currentPeriodEnd` (controller comment; grace logic in service).
- Errors: `404 RESOURCE_NOT_FOUND "No effective subscription found."` when
  only the default plan applies.

### 7.4 Features — entitlement/quota demo surface (`features.controller.ts`)

All require bearer. Missing-plan-feature → `403 PLAN_UPGRADE_REQUIRED`;
quota exhaustion → `429 QUOTA_EXCEEDED` with
`details:{limit,used,remaining,period}`.

#### #19 `GET /features/advanced-reports` — entitlement `feature:advanced_reports`

- 200: `{"feature": "feature:advanced_reports", "available": true}`

#### #20 `GET /features/export` — entitlement `feature:export`

- 200: `{"feature": "feature:export", "available": true}`

#### #21 `GET /features/ai-requests/usage` — bearer

- 200 (`UsageService.QuotaStatus`):

```json
{
  "entitlementId": "…",
  "key": "quota:monthly_ai_requests",
  "period": "MONTHLY",
  "periodStart": "2026-12-01",
  "used": 3,
  "limit": 100,
  "remaining": 97,
  "unlimited": false
}
```

- `limit`/`remaining` are `null` when unlimited. If the current plan has no
  such QUOTA entitlement → `403 PLAN_UPGRADE_REQUIRED`.

#### #22 `POST /features/ai-requests` — bearer, quota-consumed

- 201: `{"ok": true}`. One unit of `quota:monthly_ai_requests` is reserved
  before the handler and released if the handler throws (interceptor).
- Errors: `403 PLAN_UPGRADE_REQUIRED`, `429 QUOTA_EXCEEDED` (+details).

### 7.5 Contents & reading (`contents.controller.ts` → use-cases)

Access model (**Verified** in `read-content.use-case.ts`): the content
owner (`createdById`) and admins (`roleName === "ADMIN"`) see the **latest**
version incl. processing state; everyone else only sees the **published**
version, and unpublished content answers 404 (existence hidden). The
catalogue endpoint (#23) applies the same visibility rules in list form.

#### #23 `GET /contents?page&size` — bearer (reader catalogue)

Query (`ListContentsQueryDto`): `page` int ≥1 (default 1), `size` int
1–100 (default 20); invalid → `400 VALIDATION_ERROR`, no token → `401`,
suspended → `403 ACCOUNT_SUSPENDED`. Ordered newest first
(`createdAt desc`, `id desc` tie-break).

- **Regular readers** see only contents with a published version.
  **Owners** additionally see their own unpublished contents; **admins**
  see everything. Unpublished items never leak to regular readers.
- 200:

```json
{
  "items": [
    {
      "id": "…",
      "title": "English Grammar Lesson",
      "status": "READY",
      "createdAt": "2026-12-05T14:30:51.244Z",
      "publishedVersion": { "id": "…", "versionNumber": 1, "status": "READY", "pageCount": 12 }
    }
  ],
  "total": 45,
  "page": 1,
  "size": 20
}
```

- `publishedVersion` is `null` for unpublished items (owner/admin views);
  privileged viewers also receive `latestVersion` (same fields plus
  `completedPageCount`/`failedPageCount`). Page counts always come from
  the version being summarized — published items use the published
  version's count even if a newer draft exists.

#### #24 `POST /contents` — bearer + `contents:upload`

`multipart/form-data`: `file` (required), `title` (required ≤255, trimmed).

- File rules: PDF/DOCX/TXT by extension **and** MIME **and** magic bytes;
  max `CONTENT_MAX_UPLOAD_BYTES` (default 50 MB). Descriptions in
  `validation/file-validation.ts`.
- 202: `{"id": "…", "version": 1, "status": "PENDING"}`. Processing is fully
  async (extraction → per-page synthesis → alignment → publish); poll #21.
- Errors: `403 FORBIDDEN` (no `contents:upload`), `400 VALIDATION_ERROR`
  (missing/empty/oversize file, bad title), `415`-mapped
  `VALIDATION_ERROR`-family `UnsupportedMediaTypeException` → filter maps
  non-400 HttpExceptions by status (415 falls to default branch:
  `VALIDATION_ERROR` code with the exception message — _inferred_ from
  `mapStatus`), `401/403` auth codes as §4.
- Mobile upload note: React Native FormData files are
  `{uri, name, type}` objects; override the client's default JSON
  `Content-Type` for this request. **Verified backend accepts standard
  multipart** (live uploads of TXT/PDF/DOCX).

#### #25 `GET /contents/:id` — bearer

- `:id` UUID required.
- 200 (reader view):

```json
{
  "id": "…",
  "title": "Greeting Lesson",
  "status": "READY",
  "createdById": "…",
  "createdAt": "…",
  "updatedAt": "…",
  "publishedVersion": {
    "id": "…",
    "versionNumber": 1,
    "status": "READY",
    "pageCount": 2,
    "completedPageCount": 2,
    "failedPageCount": 0,
    "publishedAt": "…",
    "errorSummary": null,
    "createdAt": "…",
    "updatedAt": "…"
  }
}
```

- Owner/admin additionally receive `latestVersion` (same shape) — use it
  for processing progress (`PENDING→EXTRACTING→PROCESSING→READY`,
  `PARTIALLY_FAILED`/`FAILED` with `errorSummary`).
- Errors: `404 RESOURCE_NOT_FOUND` (missing, or unpublished + not privileged).

#### #26 `GET /contents/:id/pages?page&size` — bearer

Query (`ListPagesQueryDto`): `page` ≥1 (default 1), `size` 1–100 (default 20).

- 200: `{"items":[…], "total": 2, "page": 1, "size": 20}`. Items are
  lightweight — **no `text`, no alignment payload**:

```json
{
  "pageNumber": 1,
  "status": "COMPLETED",
  "charCount": 78,
  "wordCount": 13,
  "hasAudio": true,
  "hasAlignment": true
}
```

Owner/admin items additionally include `stages:[{type,status,attemptCount,lastErrorCode}]`.

#### #27 `GET /contents/:id/pages/:pageNumber` — bearer (the reading endpoint)

- 200:

```json
{
  "pageNumber": 1,
  "text": "Hello brave new world. …",
  "status": "COMPLETED",
  "charCount": 78,
  "wordCount": 13,
  "audio": {
    "url": "http://…:9000/learnen/contents/…/audio/….wav?X-Amz-…(signed)…",
    "mimeType": "audio/wav",
    "format": "wav",
    "durationSeconds": 5.7,
    "sizeBytes": 273644,
    "sampleRate": 24000
  },
  "alignment": {
    "formatVersion": 1,
    "words": [{ "word": "Hello", "start": 0.321, "end": 0.562 }],
    "wordCount": 13
  }
}
```

- `audio` is present only when synthesis completed; `alignment` only when
  alignment completed (both null-safe for in-progress privileged views).
  Owners/admins additionally get `stages`.
- Audio URL: short-lived **signed MinIO URL** (TTL
  `CONTENT_SIGNED_URL_TTL_SECONDS`, default 900s), signed for the
  configured public storage endpoint (`S3_PUBLIC_ENDPOINT`, falling back
  to `S3_ENDPOINT`) so physical devices can fetch it directly. The mobile
  player must
  fetch a fresh page detail before playback/download rather than persisting
  URLs. No streaming/range endpoint exists on the backend itself — playback
  is direct-from-object-storage via the signed URL (**Verified** live:
  downloaded bytes hash-match the stored asset).
- `words[]` are in reading order with absolute second timestamps for the
  page audio; map them to rendered words sequentially (tokenization may
  differ from display tokens — do not assume provider indexes).
- Errors: `404 RESOURCE_NOT_FOUND` (content/page not visible).

#### #28 `POST /contents/:id/retry` — bearer + `contents:manage`

- 201: `{"retriedStages": 2}`. Resets only FAILED stages (alignment-only
  failures do **not** re-synthesize). No-op `{retriedStages: 0}` when the
  latest version has no failed stages.
- Errors: `400 VALIDATION_ERROR` (unknown content id is reported as
  `400 "Content not found"` from the use-case — _verified in code_),
  `403 FORBIDDEN` without permission.

#### #29 `POST /contents/:id/cancel` — bearer + `contents:manage`

- 201: `{"cancelled": true}`. Cancels the latest unpublished version;
  a previously published version remains readable.

### 7.6 Health (`app.controller.ts`)

#### #1 `GET /health` — public

- 200 (**Verified** live):

```json
{
  "status": "ok",
  "info": { "database": { "status": "up" } },
  "error": {},
  "details": { "database": { "status": "up" } }
}
```

- DB down → 503 with `status:"error"` (Terminus standard — _inferred_).
  Mobile should treat any non-200 as “backend unreachable”, which the
  existing client already normalises to `status: 0` network errors.

### 7.7 Admin (`src/modules/admin/controllers/*`)

All require a bearer token **and** the listed permission; missing
permission → `403 FORBIDDEN`. Responses are raw Prisma entities with the
includes noted (field-level shapes follow the Prisma models in
`backend/prisma/schema.prisma` — _inferred_ beyond the listed includes,
verified via service `include:` clauses).

**Users** (`admin-users.controller.ts` → `UsersService`) — safe user DTOs
(`passwordHash` stripped everywhere, as in §7.2):

- #26 `GET /admin/users` — query (`ListUsersQueryDto`): `limit` 1–100
  (default 20), `offset` ≥0 (default 0), `status`
  (`ACTIVE|SUSPENDED|DELETED`), `role` (role name filter), `search`
  (≤40, case-insensitive substring on email/displayName).
  Order: `createdAt desc`. 200 `{items: User[], total}`.
- #27 `POST /admin/users` — body (`CreateUserDto`): `email` (required),
  `displayName?` ≤120, `roleName?` (`/^[A-Z][A-Z0-9_]*$/`, ≤40),
  `passwordHash?` ≤255 — note this is a **pre-hashed** Argon2 value, not a
  plain password (admin tooling surface, not a mobile flow). 201 user;
  `409 CONFLICT` on duplicate email.
- #28 `GET /admin/users/:id` — 200 user with `role` + all `subscriptions[]`
  (each with `plan`); `404 RESOURCE_NOT_FOUND` if missing.
- #29 `PATCH /admin/users/:id/role` — body `{roleName}` (same pattern).
  200 user. Last-active-admin protection → `409 LAST_ADMIN_PROTECTED`.
- #30 `PATCH /admin/users/:id/status` — body `{status}` enum.
  200 user; same last-admin protection.

**Roles** (`admin-roles.controller.ts` → `authorization/roles.service.ts`):

- #31 `GET /admin/roles` — 200 `Role[]` with `permissions[].permission`.
- #32 `GET /admin/permissions` — 200 `Permission[]` (registry keys in
  `permission-keys.ts`: `users:*`, `subscriptions:*`, `plans:*`, `roles:*`,
  `audit:read`, `analytics:read`, `contents:upload|read|manage`).
- #33 `POST /admin/roles` — `{name` (`/^[A-Z][A-Z0-9_]*$/` ≤40, required),
  `description?` ≤300`}` → 201 Role.
- #34 `PUT /admin/roles/:id/permissions` — `{permissionKeys: string[]}`
  (unique strings, required) → 200 Role.

**Plans** (`admin-plans.controller.ts` → `plans/plans.service.ts`):

- #35 `GET /admin/plans` — 200 `Plan[]` with `entitlements[].entitlement`.
- #36 `GET /admin/plans/:id` — 200 Plan (same include) / 404.
- #37 `POST /admin/plans` — `{code` (uppercase pattern ≤40, required),
  `name` (≤120, required), `isDefault?`, `isActive?`}` → 201 Plan.
- #38 `PATCH /admin/plans/:id` — `{name?, isDefault?, isActive?}` → 200 Plan.
- #39 `PUT /admin/plans/:id/entitlements` —
  `{entitlements: [{entitlementKey, valueType: BOOLEAN|NUMBER|UNLIMITED,
booleanValue?, numericValue? (≥0)}]}` → 200 Plan.
- #40 `GET /admin/entitlements` — 200 `Entitlement[]` with `plans[].plan`.
- #41 `POST /admin/entitlements` — upsert by key:
  `{key` (`^(feature|quota|limit):[a-z0-9_]+$` ≤120), `type`
  (`FEATURE|QUOTA|LIMIT`), `period` (`NONE|DAILY|MONTHLY`),
  `description?` ≤500`}` → 201 Entitlement.

**Subscriptions** (`admin-subscriptions.controller.ts` → `subscriptions.service.ts`):

- #42 `GET /admin/users/:userId/subscriptions` — 200 Subscription[] with
  `plan.entitlements[].entitlement`, newest first.
- #43 `POST …/subscriptions/grant` — `{planCode` (uppercase ≤40),
  `expiresAt?` (ISO date), `source?` (`PAYMENT|ADMIN_GRANT|PROMO`),
  `externalRef?` ≤200`}` → 201 Subscription.
- #44 `POST …/subscriptions/upgrade` — `{planCode, currentPeriodEnd?,
source?}` → 201 Subscription.
- #45 `POST /admin/subscriptions/:id/cancel` — no body → 201 Subscription.
- #46 `POST /admin/subscriptions/:id/renew` — `{days` int 1–3650`}` → 201.

**Audit** (`admin-audit.controller.ts`):

- #47 `GET /admin/audit` — query (`ListAuditQueryDto`): `action?` ≤120,
  `targetType?` ≤80, `targetId?` ≤120, `actorId?` ≤120, `limit` 1–100
  (default 50), `offset` ≥0 (default 0). 200 `{items: AuditLog[], total}`,
  newest first.

## 8. Missing or incomplete API capabilities

Explicitly **not implemented** (searched controllers, services, and Prisma
schema — no such routes/fields exist):

| Capability                                                   | Status                                                                |
| ------------------------------------------------------------ | --------------------------------------------------------------------- |
| Email verification / resend verification                     | ❌ No endpoints, no `emailVerified` field                             |
| Forgot-password email delivery                               | ✅ Implemented — SMTP `EmailService` (Mailpit locally); OTP flow §5.6 |
| Content catalogue browse (`GET /contents`)                   | ✅ Implemented — paginated, visibility-filtered (§7.5 #23)            |
| Vocabulary (save/remove/list words)                          | ❌ No module/endpoints                                                |
| Reading progress / history / completion tracking             | ❌ No endpoints; no progress model                                    |
| Statistics/dashboard for learners                            | ❌ None (`analytics:read` permission exists; no analytics endpoints)  |
| Pronunciation practice                                       | ❌ Engine endpoint exists internally; **not exposed** by the backend  |
| Session/device management (list sessions, revoke one device) | ❌ Only logout / logout-all                                           |
| User preferences / avatar / account deletion                 | ❌ Only `displayName` is updatable                                    |
| Push notifications                                           | ❌ None                                                               |
| Password strength beyond 8–128 chars                         | ❌ Length-only rules                                                  |
| Public (unauthenticated) reading                             | ❌ All content endpoints require bearer                               |

Internal-only surface (do **not** call from mobile): the Python AI engine
(`learnen-ai-engine`, `:8080` by default) — TTS/alignment/pronunciation/
image endpoints are backend-to-engine only. The backend exposes results
exclusively through §7.5.

## 9. Mobile integration assessment

Current client state (inspected: `src/api/client.ts`, `types.ts`,
`endpoints.ts`, `src/lib/token-storage.ts`, `src/lib/env.ts`,
`src/lib/query-client.ts`, `package.json`): Axios + TanStack Query +
SecureStore `TokenProvider` (separate access/refresh slots, no plaintext
fallback) + `expo-audio` are present. `endpoints.ts` registers only
`/health`; the refresh interceptor is intentionally unimplemented
(client comment). SDK: Expo ~58.

### 9.1 Ready to integrate now

- **Auth core**: register/login/refresh/logout/logout-all/me/change-password
  — token storage already matches (separate slots). `expiresIn` drives
  proactive refresh scheduling if desired.
- **Profile (safe subset)**: use `GET /auth/me`, then `PATCH /users/me`
  for `displayName` (ignore its raw response beyond `displayName`).
- **Subscription display**: `GET /subscriptions/me` (`current` +
  entitlements incl. quota numbers); cancel flow via `POST …/me/cancel`.
- **Reading**: page list + page detail (text, signed audio URL, word
  alignment) — play with `expo-audio` directly from the signed URL.
- **Quota status**: `GET /features/ai-requests/usage`.

### 9.2 Must-build on the mobile side (backend-ready)

1. **Single-flight refresh interceptor** — critical (§5.1/§5.3): parallel
   refreshes with the same token trigger reuse-detection and revoke _all_
   sessions. Queue requests behind one `POST /auth/refresh` with the stored
   refresh token (body, not header); persist the rotated pair before
   retrying; on refresh failure clear storage + route to login.
2. **Read backend error codes from the body** (`error.data.code`), not
   `ApiError.code` (transport code). Branch on `UNAUTHORIZED`,
   `INVALID_CREDENTIALS`, `ACCOUNT_SUSPENDED`, `FORBIDDEN`,
   `PLAN_UPGRADE_REQUIRED`, `QUOTA_EXCEEDED`, `VALIDATION_ERROR`,
   `RATE_LIMITED`. For `QUOTA_EXCEEDED`, `data.details` carries
   `{limit, used, remaining, period}`.
3. **Accept 201 as success** for login/refresh/register and other POSTs;
   treat empty 201 bodies (logout/change-password) as success.
4. **Multipart upload override** for `POST /contents` (RN `{uri,name,type}`
   file object; drop the default JSON `Content-Type` for that request).
   50 MB cap → prefer Wi-Fi/progress UX; the 15s client timeout is fine
   (processing is async; poll `GET /contents/:id`).
5. **Fresh audio URLs**: fetch page detail right before playback; signed
   URLs expire (default 900s). Do not cache signed URLs across sessions.
6. **Base URL per environment**: simulator/web =
   `http://localhost:<PORT>/api/v1`; physical device = LAN IP (see §2).
   The backend port is configuration, not a constant.

### 9.3 Inconsistencies & risks (backend behaviour mobile must absorb)

| Issue                                                                           | Impact                                                                                                                                                                       |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `passwordHash` in user responses                                                | ✅ **Fixed** (2026-12-05 remediation) — explicit safe DTOs on `/users/me`, `/users/:id`, and all admin user endpoints. Verified absent in unit, integration, and live tests. |
| Two profile shapes: safe DTO (`/auth/me`) vs raw entity (`/users/me`)           | Pick one type for the app model (`/auth/me` shape); map explicitly.                                                                                                          |
| `currentPassword` on change-password                                            | ✅ **Now mandatory** (breaking change, 2026-12-05): omitting it → `400 VALIDATION_ERROR`. Mobile must always send it.                                                        |
| Access tokens survive logout/password-change until expiry (≤15m)                | Always clear local tokens on logout/password change; don't rely on server-side instant invalidation.                                                                         |
| Logout idempotency                                                              | ✅ **Now idempotent** for still-valid refresh tokens (2026-12-05): repeat calls return 201. Always clear local tokens regardless of response.                                |
| Content catalogue endpoint                                                      | ✅ Implemented — `GET /contents` (#23) with visibility rules above.                                                                                                          |
| Forgot-password emails not sent                                                 | ✅ Fixed — OTP emails are sent via SMTP (Mailpit locally / real SMTP in prod).                                                                                               |
| No vocabulary/progress/history APIs                                             | Those screens have no backend to bind to yet.                                                                                                                                |
| POST=201 everywhere; pagination only on users/audit/contents-pages              | Centralise “2xx = success”; implement paging per-endpoint as documented.                                                                                                     |
| Dates serialise as ISO strings; `periodStart` in quota is a date (`YYYY-MM-DD`) | Parse defensively; don't assume `Date` objects.                                                                                                                              |

### 9.4 File upload/download requirements

- **Upload** (admin-like flows only, `contents:upload`): multipart, ≤50 MB
  default, PDF/DOCX/TXT. Regular mobile users cannot upload content.
- **Download/playback**: audio is a signed MinIO URL (private bucket);
  HTTPS in production will be required for `expo-audio` on devices
  (cleartext HTTP is typically blocked on release builds — set the API
  base URL accordingly; _platform guidance, inferred_).
- No offline-download endpoint; caching signed-URL audio locally is a
  mobile-side decision (URL expiry does not affect already-downloaded bytes).

## 10. Implementation-readiness assessment

| Area                                           | Readiness       | Notes                                                                                                |
| ---------------------------------------------- | --------------- | ---------------------------------------------------------------------------------------------------- |
| Session (register/login/refresh/logout/me)     | ✅ Ready        | Implement single-flight refresh (§9.2.1)                                                             |
| Profile read/update (`displayName`)            | ✅ Ready        | Use `/auth/me` (minimal) or `/users/me` (full safe DTO)                                              |
| Subscription view + cancel                     | ✅ Ready        | `DEFAULT` plan fallback semantics (§7.3)                                                             |
| Reading (pages, audio, alignment)              | ✅ Ready        | Published-only for readers; signed URLs                                                              |
| Content processing status (admin/owner)        | ✅ Ready        | Poll `GET /contents/:id`; upload needs `contents:upload`                                             |
| Features/quota demo endpoints                  | ✅ Ready (demo) | Real contracts, placeholder semantics                                                                |
| Admin endpoints (users/roles/plans/subs/audit) | ✅ Ready        | Permission-gated; safe DTOs (no `passwordHash`)                                                      |
| Forgot-password completion                     | ✅ Ready        | OTP email + verify-code + reset flow (§5.6); needs SMTP config                                       |
| Google sign-in / linking                       | ✅ Ready*       | *Needs `GOOGLE_ANDROID_CLIENT_ID` (+ optional web) configured server-side; otherwise 503 fail-closed |
| Email verification                             | ❌ Missing      | No endpoints/fields                                                                                  |
| Content catalogue/browse                       | ✅ Ready        | `GET /contents` paginated + visibility-filtered (§7.5 #23)                                           |
| Vocabulary, progress, history, stats           | ❌ Missing      | No backend surface                                                                                   |
| Pronunciation practice                         | ❌ Not exposed  | Engine-only today                                                                                    |

## 11. Verification notes & source map

- Controllers inspected (11): `src/app.controller.ts`,
  `modules/auth/auth.controller.ts`, `modules/users/users.controller.ts`,
  `modules/subscriptions/subscriptions.controller.ts`,
  `modules/features/features.controller.ts`,
  `modules/contents/contents.controller.ts`,
  `modules/admin/controllers/admin-{users,roles,plans,subscriptions,audit}.controller.ts`.
- DTOs inspected: all files under `modules/auth/dto/`, `modules/users/dto/`,
  `modules/subscriptions/dto/`, `modules/plans/dto/`,
  `modules/admin/dto/`, `modules/contents/dto/`.
- Behaviour sources: `auth.service.ts` (+ `token/refresh-token/password/
redis` services), `users.service.ts`, `subscriptions.service.ts`,
  `usage.service.ts`, `plans.service.ts`, `roles.service.ts`,
  `audit.service.ts`, `contents/use-cases/*`,
  guards/interceptor/filter in `src/common/` and `src/app.module.ts`,
  `src/main.ts` (prefix, validation pipe, throttler, CORS, Swagger).
- Live-verified during prior implementation sessions: auth happy path +
  invalid credentials + suspended handling, refresh rotation + reuse
  revocation, logout, contents upload→publish→reading with signed audio
  and word alignment (TXT/PDF/DOCX), quota/usage shapes from service code.
- Anything not executed live is labelled _Inferred_ at the claim site.
- No backend or AI-engine source files were modified to produce this
  document. The only file created is this one
  (`MobileFrontend/docs/BACKEND_API_CONTRACTS.md`).
- **Security remediation update (2026-12-05):** `passwordHash` exposure
  fixed via explicit `UserResponse` DTO in `UsersService` (all user/admin
  user endpoints); `currentPassword` is now mandatory on change-password
  (**breaking**); logout is now idempotent for still-valid refresh tokens;
  login performs dummy Argon2 verification for unknown emails (timing);
  JWT verification pins `HS256`; forgot/reset-password throttled 5/min.
  Verified by unit (44), integration (users-privacy + contents + health),
  and live checks. **Update:** password recovery is now a complete
  email-OTP flow with real SMTP delivery (Mailpit-verified live), plus
  Google ID-token auth with explicit-link policy — see §5.6, §7.1 (#9/#12/#13).
