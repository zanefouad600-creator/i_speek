import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, userEvent } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ApiError } from '@/api/client';
import { LoginScreen } from '@/features/auth/screens/LoginScreen';

const mockSignIn = jest.fn();
const mockAuthState = {
  signIn: mockSignIn,
  notice: 'Your session expired. Please log in again.',
};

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

describe('<LoginScreen />', () => {
  it('shows the session notice and field-level validation errors', async () => {
    const { getByTestId, getByText, findByText } = await renderWithProviders(<LoginScreen />);
    const user = userEvent.setup();

    expect(getByText('Your session expired. Please log in again.')).toBeTruthy();

    await user.press(getByTestId('login-submit'));

    expect(await findByText('Email is required.')).toBeTruthy();
    expect(await findByText('Password must be at least 8 characters long.')).toBeTruthy();
    expect(mockSignIn).not.toHaveBeenCalled();
  });

  it('shows the backend message on invalid credentials', async () => {
    mockSignIn.mockRejectedValue(
      new ApiError({
        message: 'Invalid email or password.',
        status: 401,
        data: {
          statusCode: 401,
          code: 'INVALID_CREDENTIALS',
          message: 'Invalid email or password.',
        },
      }),
    );

    const { getByLabelText, getByTestId, findByText } = await renderWithProviders(<LoginScreen />);
    const user = userEvent.setup();

    await user.type(getByLabelText('Email'), 'learner@example.com');
    await user.type(getByLabelText('Password'), 'wrong-password');
    await user.press(getByTestId('login-submit'));

    expect(await findByText('Invalid email or password.')).toBeTruthy();
    expect(mockSignIn).toHaveBeenCalledWith({
      email: 'learner@example.com',
      password: 'wrong-password',
    });
  });
});
