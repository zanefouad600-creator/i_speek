import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, userEvent, waitFor } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ForgotPasswordScreen } from '@/features/auth/screens/ForgotPasswordScreen';
import { RegisterScreen } from '@/features/auth/screens/RegisterScreen';

import type { RegisterRequest } from '@/features/auth/types';

const mockRegister = jest.fn(async (_request: RegisterRequest) => undefined);
const mockForgotPassword = jest.fn(async (..._args: unknown[]) => ({
  message: 'If an account exists for this email, password reset instructions will be sent.',
}));
const mockAuthState = { register: mockRegister };

jest.mock('@/features/auth/auth-store', () => ({
  useAuthStore: (selector: (state: typeof mockAuthState) => unknown) => selector(mockAuthState),
}));

jest.mock('@/features/auth/auth-api', () => ({
  forgotPassword: (...args: unknown[]) => mockForgotPassword(...args),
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

afterEach(() => {
  cleanup();
});

describe('<RegisterScreen />', () => {
  it('rejects mismatched password confirmation at field level', async () => {
    const { getByLabelText, getByTestId, findByText } = await renderWithProviders(
      <RegisterScreen />,
    );
    const user = userEvent.setup();

    await user.type(getByLabelText('Email'), 'learner@example.com');
    await user.type(getByLabelText('Password'), 'password-1');
    await user.type(getByLabelText('Confirm password'), 'password-2');
    await user.press(getByTestId('register-submit'));

    expect(await findByText('Passwords do not match.')).toBeTruthy();
    expect(mockRegister).not.toHaveBeenCalled();
  });

  it('omits a blank display name when registering', async () => {
    const { getByLabelText, getByTestId } = await renderWithProviders(<RegisterScreen />);
    const user = userEvent.setup();

    await user.type(getByLabelText('Email'), 'learner@example.com');
    await user.type(getByLabelText('Password'), 'password-1');
    await user.type(getByLabelText('Confirm password'), 'password-1');
    await user.press(getByTestId('register-submit'));

    expect(await getByTestId('register-submit')).toBeTruthy();
    await waitFor(() => expect(mockRegister).toHaveBeenCalledTimes(1));
    const request = mockRegister.mock.calls[0]?.[0];
    expect(request.displayName).toBeUndefined();
    expect(request.email).toBe('learner@example.com');
  });
});

describe('<ForgotPasswordScreen />', () => {
  it('shows the backend message plus the honest no-email-delivery notice', async () => {
    const { getByLabelText, getByTestId, findByText } = await renderWithProviders(
      <ForgotPasswordScreen />,
    );
    const user = userEvent.setup();

    await user.type(getByLabelText('Email'), 'learner@example.com');
    await user.press(getByTestId('forgot-password-submit'));

    expect(await findByText(/If an account exists for this email/)).toBeTruthy();
    expect(await findByText(/no reset email will arrive/)).toBeTruthy();
    expect(mockForgotPassword).toHaveBeenCalledWith({ email: 'learner@example.com' });
  });
});
