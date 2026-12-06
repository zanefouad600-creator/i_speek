import { ApiError } from '@/api/client';
import * as authApi from '@/features/auth/auth-api';
import { useAuthStore } from '@/features/auth/auth-store';

const mockTokens = {
  access: null as string | null,
  refresh: null as string | null,
  user: null as unknown,
};

jest.mock('@/lib/token-storage', () => ({
  secureTokenStorage: {
    getAccessToken: jest.fn(async () => mockTokens.access),
    getRefreshToken: jest.fn(async () => mockTokens.refresh),
    setAccessToken: jest.fn(async (token: string) => {
      mockTokens.access = token;
    }),
    setRefreshToken: jest.fn(async (token: string) => {
      mockTokens.refresh = token;
    }),
    clearTokens: jest.fn(async () => {
      mockTokens.access = null;
      mockTokens.refresh = null;
    }),
  },
  saveStoredUser: jest.fn(async (user: unknown) => {
    mockTokens.user = user;
  }),
  loadStoredUser: jest.fn(async () => mockTokens.user),
  clearStoredUser: jest.fn(async () => {
    mockTokens.user = null;
  }),
}));

jest.mock('@/features/auth/auth-api', () => ({
  login: jest.fn(),
  register: jest.fn(),
  logout: jest.fn(async () => undefined),
  logoutAll: jest.fn(async () => undefined),
  getMe: jest.fn(),
}));

const mockLogin = authApi.login as jest.Mock;
const mockRegister = authApi.register as jest.Mock;
const mockLogout = authApi.logout as jest.Mock;
const mockLogoutAll = authApi.logoutAll as jest.Mock;
const mockGetMe = authApi.getMe as jest.Mock;

const session = {
  user: { id: 'u1', email: 'learner@example.com', displayName: 'Zane' },
  tokens: {
    accessToken: 'access-1',
    refreshToken: 'refresh-1',
    tokenType: 'Bearer' as const,
    expiresIn: 900,
  },
};

function resetStore() {
  useAuthStore.setState({ status: 'initializing', user: null, notice: null });
  mockTokens.access = null;
  mockTokens.refresh = null;
  mockTokens.user = null;
}

beforeEach(() => {
  jest.clearAllMocks();
  resetStore();
  // Re-apply default implementations cleared by clearAllMocks' call reset.
  mockGetMe.mockReset();
  mockLogin.mockReset();
  mockRegister.mockReset();
  mockLogout.mockReset();
  mockLogout.mockResolvedValue(undefined);
  mockLogoutAll.mockReset();
  mockLogoutAll.mockResolvedValue(undefined);
});

describe('session restoration (initialize)', () => {
  it('lands on unauthenticated when no refresh token exists', async () => {
    await useAuthStore.getState().initialize();

    expect(useAuthStore.getState().status).toBe('unauthenticated');
    expect(mockGetMe).not.toHaveBeenCalled();
  });

  it('restores the session from a valid refresh token via /auth/me', async () => {
    mockTokens.refresh = 'refresh-1';
    mockGetMe.mockResolvedValue(session.user);

    await useAuthStore.getState().initialize();

    expect(useAuthStore.getState().status).toBe('authenticated');
    expect(useAuthStore.getState().user).toEqual(session.user);
    expect(mockTokens.user).toEqual(session.user);
  });

  it('clears credentials when revalidation fails with 401', async () => {
    mockTokens.refresh = 'refresh-1';
    mockTokens.access = 'access-1';
    mockGetMe.mockRejectedValue(
      new ApiError({ message: 'The access token is invalid.', status: 401 }),
    );

    await useAuthStore.getState().initialize();

    expect(useAuthStore.getState().status).toBe('unauthenticated');
    expect(mockTokens.refresh).toBeNull();
    expect(mockTokens.access).toBeNull();
  });

  it('keeps the stored snapshot and tokens on a transient network failure', async () => {
    mockTokens.refresh = 'refresh-1';
    mockTokens.user = session.user;
    mockGetMe.mockRejectedValue(new ApiError({ message: 'Network request failed.', status: 0 }));

    await useAuthStore.getState().initialize();

    expect(useAuthStore.getState().status).toBe('authenticated');
    expect(useAuthStore.getState().user).toEqual(session.user);
    expect(mockTokens.refresh).toBe('refresh-1');
  });
});

describe('sign-in and register', () => {
  it('persists both tokens and the user on login', async () => {
    mockLogin.mockResolvedValue(session);

    await useAuthStore.getState().signIn({ email: 'learner@example.com', password: 'password-1' });

    expect(useAuthStore.getState().status).toBe('authenticated');
    expect(mockTokens.access).toBe('access-1');
    expect(mockTokens.refresh).toBe('refresh-1');
    expect(mockTokens.user).toEqual(session.user);
  });

  it('treats register as an authenticated session (backend returns tokens)', async () => {
    mockRegister.mockResolvedValue(session);

    await useAuthStore.getState().register({
      email: 'learner@example.com',
      password: 'password-1',
    });

    expect(useAuthStore.getState().status).toBe('authenticated');
    expect(mockTokens.refresh).toBe('refresh-1');
  });

  it('propagates login failures without touching stored credentials', async () => {
    mockLogin.mockRejectedValue(
      new ApiError({
        message: 'Invalid email or password.',
        status: 401,
        data: { code: 'INVALID_CREDENTIALS' },
      }),
    );

    await expect(
      useAuthStore.getState().signIn({ email: 'a@example.com', password: 'password-1' }),
    ).rejects.toBeInstanceOf(ApiError);
    expect(useAuthStore.getState().status).toBe('initializing');
    expect(mockTokens.refresh).toBeNull();
  });
});

describe('sign-out paths', () => {
  it('revokes the snapped refresh token server-side and clears locally', async () => {
    mockTokens.refresh = 'refresh-1';
    mockTokens.access = 'access-1';
    mockTokens.user = session.user;
    useAuthStore.setState({ status: 'authenticated', user: session.user });

    await useAuthStore.getState().signOut();

    expect(mockLogout).toHaveBeenCalledWith('refresh-1');
    expect(useAuthStore.getState().status).toBe('unauthenticated');
    expect(mockTokens.refresh).toBeNull();
    expect(mockTokens.user).toBeNull();
  });

  it('still clears locally when the logout request fails', async () => {
    mockTokens.refresh = 'refresh-1';
    mockLogout.mockRejectedValue(new ApiError({ message: 'Network error', status: 0 }));
    useAuthStore.setState({ status: 'authenticated', user: session.user });

    await useAuthStore.getState().signOut();

    expect(useAuthStore.getState().status).toBe('unauthenticated');
    expect(mockTokens.refresh).toBeNull();
  });

  it('logout-all revokes server-side and clears locally even on failure', async () => {
    mockTokens.refresh = 'refresh-1';
    mockLogoutAll.mockRejectedValue(new ApiError({ message: 'boom', status: 500 }));
    useAuthStore.setState({ status: 'authenticated', user: session.user });

    await useAuthStore.getState().signOutAll();

    expect(mockLogoutAll).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState().status).toBe('unauthenticated');
    expect(mockTokens.refresh).toBeNull();
  });

  it('password change forces local sign-out with a login notice', async () => {
    mockTokens.refresh = 'refresh-1';
    useAuthStore.setState({ status: 'authenticated', user: session.user });

    await useAuthStore.getState().handlePasswordChanged();

    expect(useAuthStore.getState().status).toBe('unauthenticated');
    expect(useAuthStore.getState().notice).toContain('password was changed');
    expect(mockTokens.refresh).toBeNull();
  });
});
