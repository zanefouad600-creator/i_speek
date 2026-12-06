import { secureTokenStorage } from '@/lib/token-storage';

// jest.mock calls are hoisted above imports by babel-jest, so this mock is
// registered before the module under test loads `expo-secure-store`.
jest.mock('expo-secure-store', () => {
  const store = new Map<string, string>();
  return {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 3,
    isAvailableAsync: jest.fn(async () => true),
    getItemAsync: jest.fn(async (key: string) => store.get(key) ?? null),
    setItemAsync: jest.fn(async (key: string, value: string) => {
      store.set(key, value);
    }),
    deleteItemAsync: jest.fn(async (key: string) => {
      store.delete(key);
    }),
    __store: store,
  };
});

describe('secureTokenStorage', () => {
  beforeEach(async () => {
    await secureTokenStorage.clearTokens();
    jest.clearAllMocks();
  });

  it('returns null for missing tokens instead of throwing', async () => {
    await expect(secureTokenStorage.getAccessToken()).resolves.toBeNull();
    await expect(secureTokenStorage.getRefreshToken()).resolves.toBeNull();
  });

  it('stores access and refresh tokens independently', async () => {
    await secureTokenStorage.setAccessToken('access-123');
    await secureTokenStorage.setRefreshToken('refresh-456');

    await expect(secureTokenStorage.getAccessToken()).resolves.toBe('access-123');
    await expect(secureTokenStorage.getRefreshToken()).resolves.toBe('refresh-456');
  });

  it('clears both tokens', async () => {
    await secureTokenStorage.setAccessToken('access-123');
    await secureTokenStorage.setRefreshToken('refresh-456');

    await secureTokenStorage.clearTokens();

    await expect(secureTokenStorage.getAccessToken()).resolves.toBeNull();
    await expect(secureTokenStorage.getRefreshToken()).resolves.toBeNull();
  });
});
