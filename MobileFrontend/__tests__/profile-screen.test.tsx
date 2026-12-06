import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, userEvent } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { Alert } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ProfileScreen } from '@/features/profile/ProfileScreen';

const mockGetProfile = jest.fn(async (..._args: unknown[]) => ({
  id: 'u1',
  email: 'learner@example.com',
  displayName: 'Zane F',
  status: 'ACTIVE',
  createdAt: '2026-12-05T12:00:00.000Z',
  updatedAt: '2026-12-05T12:00:00.000Z',
  role: { id: 'r1', name: 'USER' },
}));
const mockSignOut = jest.fn(async () => undefined);
const mockSignOutAll = jest.fn(async () => undefined);
const mockAuthState = {
  user: { id: 'u1', email: 'learner@example.com' },
  signOut: mockSignOut,
  signOutAll: mockSignOutAll,
};

jest.mock('@/features/auth/auth-api', () => ({
  getProfile: (...args: unknown[]) => mockGetProfile(...args),
}));

jest.mock('@/features/auth/auth-store', () => ({
  useAuthStore: (selector: (state: typeof mockAuthState) => unknown) => selector(mockAuthState),
}));

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
}));

const initialMetrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};

function renderWithProviders(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <SafeAreaProvider initialMetrics={initialMetrics}>
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>
    </SafeAreaProvider>,
  );
}

jest.setTimeout(30_000);

beforeEach(() => {
  jest.clearAllMocks();
});

describe('<ProfileScreen />', () => {
  it('renders only backend-provided profile fields', async () => {
    const { findAllByText, getAllByText, getByText, queryByTestId } = await renderWithProviders(
      <ProfileScreen />,
    );

    // Header and the Display name row both show the name (same for email).
    expect(await findAllByText('Zane F')).toHaveLength(2);
    expect(getAllByText('learner@example.com').length).toBeGreaterThan(0);
    expect(getByText('ACTIVE')).toBeTruthy();
    expect(getByText('USER')).toBeTruthy();
    expect(getByText(/2026/)).toBeTruthy();
    // Regular USER role has no upload access -> no admin entry point.
    expect(queryByTestId('profile-upload-content')).toBeNull();
  });

  it('shows the Upload New Content entry point for ADMIN role', async () => {
    mockGetProfile.mockResolvedValueOnce({
      id: 'admin-1',
      email: 'admin@example.com',
      displayName: 'Admin',
      status: 'ACTIVE',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      role: { id: 'r-admin', name: 'ADMIN' },
    });

    const { findByTestId } = await renderWithProviders(<ProfileScreen />);

    expect(await findByTestId('profile-upload-content')).toBeTruthy();
  });

  it('confirms then calls signOut from the logout action', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const { getByTestId } = await renderWithProviders(<ProfileScreen />);
    const user = userEvent.setup();

    await user.press(getByTestId('profile-logout'));
    expect(alertSpy).toHaveBeenCalledTimes(1);

    const buttons = alertSpy.mock.calls[0]?.[2] as
      { text: string; onPress?: () => void }[] | undefined;
    buttons?.find((button) => button.text === 'Log out')?.onPress?.();

    expect(mockSignOut).toHaveBeenCalledTimes(1);
    expect(mockSignOutAll).not.toHaveBeenCalled();
    alertSpy.mockRestore();
  });
});
