/**
 * API endpoint paths, relative to the configured base URL.
 *
 * The base URL already includes the backend's `/api/v1` prefix
 * (see `EXPO_PUBLIC_API_URL`), so paths here must NOT repeat it.
 *
 * Every path below is verified against the backend contract
 * (`docs/BACKEND_API_CONTRACTS.md`, controllers + DTOs). Feature endpoints
 * beyond auth/profile are added in their feature phase, next to the feature
 * module that owns them — they are not pre-invented here.
 */
export const endpoints = {
  /** GET /health — verified in backend `src/app.controller.ts`. */
  health: '/health',

  // --- Authentication (backend `modules/auth/auth.controller.ts`) ---
  register: '/auth/register',
  login: '/auth/login',
  refresh: '/auth/refresh',
  logout: '/auth/logout',
  logoutAll: '/auth/logout-all',
  me: '/auth/me',
  forgotPassword: '/auth/forgot-password',
  resetPassword: '/auth/reset-password',
  changePassword: '/auth/change-password',

  // --- Current-user profile (backend `modules/users/users.controller.ts`) ---
  usersMe: '/users/me',

  // --- Contents (backend `modules/contents/contents.controller.ts`) ---
  // Admin upload (`POST /contents`), reader catalogue (`GET /contents`),
  // details and page reads (`GET /contents/:id[/pages[/:pageNumber]]`).
  contents: '/contents',
} as const;

export type EndpointPath = (typeof endpoints)[keyof typeof endpoints];
