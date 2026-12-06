import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, userEvent } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ApiError } from '@/api/client';
import { ChangePasswordScreen } from '@/features/auth/screens/ChangePasswordScreen';

const mockChangePassword = jest.fn();
const mockHandlePasswordChanged = jest.fn(async () => undefined);
const mockAuthState = { handlePasswordChanged: mockHandlePasswordChanged };

jest.mock('@/features/auth/auth-api', () => ({
  changePassword: (...args: unknown[]) => mockChangePassword(...args),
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

describe('<ChangePasswordScreen />', () => {
  it('surfaces an incorrect current password as a field error', async () => {
    mockChangePassword.mockRejectedValue(
      new ApiError({
        message: 'Current password is incorrect.',
        status: 401,
        data: { statusCode: 401, code: 'UNAUTHORIZED', message: 'Current password is incorrect.' },
      }),
    );

    const { getByLabelText, getByTestId, findByText } = await renderWithProviders(
      <ChangePasswordScreen />,
    );
    const user = userEvent.setup();

    await user.type(getByLabelText('Current password'), 'wrong-current');
    await user.type(getByLabelText('New password'), 'new-password-1');
    await user.type(getByLabelText('Confirm new password'), 'new-password-1');
    await user.press(getByTestId('change-password-submit'));

    expect(await findByText('Current password is incorrect.')).toBeTruthy();
    expect(mockChangePassword).toHaveBeenCalledWith({
      currentPassword: 'wrong-current',
      newPassword: 'new-password-1',
    });
    expect(mockHandlePasswordChanged).not.toHaveBeenCalled();
  });
});
