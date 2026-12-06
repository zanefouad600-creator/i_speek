import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, userEvent, waitFor } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ApiError } from '@/api/client';
import { UploadContentScreen } from '@/features/content/screens/UploadContentScreen';

const mockGetDocumentAsync = jest.fn();
const mockUploadContent = jest.fn();
const mockGetContentStatus = jest.fn();
const mockGetProfile = jest.fn();

jest.mock('expo-document-picker', () => ({
  getDocumentAsync: (...args: unknown[]) => mockGetDocumentAsync(...args),
}));

jest.mock('@/features/content/contents-api', () => ({
  uploadContent: (...args: unknown[]) => mockUploadContent(...args),
  getContentStatus: (...args: unknown[]) => mockGetContentStatus(...args),
}));

jest.mock('@/features/auth/auth-api', () => ({
  getProfile: (...args: unknown[]) => mockGetProfile(...args),
}));

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
}));

jest.setTimeout(30_000);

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

function profileWithRole(roleName: string) {
  return {
    id: 'admin-1',
    email: 'admin@example.com',
    displayName: 'Admin',
    status: 'ACTIVE',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    role: { id: 'r-admin', name: roleName },
  };
}

function pickedFile(name: string, size: number, mimeType: string) {
  return {
    canceled: false,
    assets: [
      {
        uri: `file:///cache/${name}`,
        name,
        size,
        mimeType,
        lastModified: 0,
      },
    ],
  };
}

function statusDetails(status: string) {
  return {
    id: 'content-123',
    title: 'Greeting Lesson',
    status: 'PROCESSING',
    createdById: 'admin-1',
    createdAt: '2026-12-05T12:00:00.000Z',
    updatedAt: '2026-12-05T12:00:00.000Z',
    publishedVersion: null,
    latestVersion: {
      id: 'v1',
      versionNumber: 1,
      status,
      pageCount: 12,
      completedPageCount: 5,
      failedPageCount: status === 'READY' ? 0 : 2,
      publishedAt: status === 'READY' ? '2026-12-05T12:01:00.000Z' : null,
      errorSummary: null,
      createdAt: '2026-12-05T12:00:00.000Z',
      updatedAt: '2026-12-05T12:00:00.000Z',
    },
  };
}

function isDisabledByTestId(element: { props: { accessibilityState?: { disabled?: boolean } } }) {
  return element.props.accessibilityState?.disabled === true;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGetDocumentAsync.mockReset();
  mockGetDocumentAsync.mockResolvedValue({ canceled: true, assets: null });
  mockUploadContent.mockReset();
  mockGetContentStatus.mockReset();
  mockGetProfile.mockReset();
  mockGetProfile.mockResolvedValue(profileWithRole('ADMIN'));
});

describe('<UploadContentScreen /> access gate', () => {
  it('shows a restricted notice instead of the form for non-admin roles', async () => {
    mockGetProfile.mockResolvedValue(profileWithRole('USER'));

    const { findByText, queryByTestId } = await renderWithProviders(<UploadContentScreen />);

    expect(await findByText(/does not have upload access/)).toBeTruthy();
    expect(queryByTestId('upload-submit')).toBeNull();
    expect(queryByTestId('upload-select-file')).toBeNull();
  });

  it('admins see the empty state with upload disabled until title + file are valid', async () => {
    const { findByText, getByTestId } = await renderWithProviders(<UploadContentScreen />);
    const user = userEvent.setup();

    expect(await findByText('No file selected')).toBeTruthy();
    expect(isDisabledByTestId(getByTestId('upload-submit'))).toBe(true);

    mockGetDocumentAsync.mockResolvedValue(pickedFile('lesson.pdf', 2048, 'application/pdf'));
    await user.press(getByTestId('upload-select-file'));

    expect(await findByText('lesson.pdf')).toBeTruthy();
    expect(await findByText(/2 KB/)).toBeTruthy();
    // Title still missing -> upload remains disabled.
    expect(isDisabledByTestId(getByTestId('upload-submit'))).toBe(true);

    await user.type(getByTestId('upload-title-input'), 'Greeting Lesson');
    await waitFor(() => expect(isDisabledByTestId(getByTestId('upload-submit'))).toBe(false));
  });
});

describe('<UploadContentScreen /> file selection', () => {
  it('rejects unsupported extensions before upload', async () => {
    const { findByText, getByTestId, queryByText } = await renderWithProviders(
      <UploadContentScreen />,
    );
    const user = userEvent.setup();

    await findByText('No file selected');
    mockGetDocumentAsync.mockResolvedValue(pickedFile('photo.png', 1024, 'image/png'));
    await user.press(getByTestId('upload-select-file'));

    expect(await findByText(/Unsupported file type/)).toBeTruthy();
    expect(queryByText('photo.png')).toBeNull();
    expect(isDisabledByTestId(getByTestId('upload-submit'))).toBe(true);
  });

  it('rejects files larger than 50 MB', async () => {
    const { findByText, getByTestId } = await renderWithProviders(<UploadContentScreen />);
    const user = userEvent.setup();

    await findByText('No file selected');
    mockGetDocumentAsync.mockResolvedValue(
      pickedFile('huge.pdf', 51 * 1024 * 1024, 'application/pdf'),
    );
    await user.press(getByTestId('upload-select-file'));

    expect(await findByText(/too large/)).toBeTruthy();
    expect(isDisabledByTestId(getByTestId('upload-submit'))).toBe(true);
  });

  it('allows removing the selected file back to the empty state', async () => {
    const { findByText, getByTestId } = await renderWithProviders(<UploadContentScreen />);
    const user = userEvent.setup();

    await findByText('No file selected');
    mockGetDocumentAsync.mockResolvedValue(pickedFile('notes.txt', 512, 'text/plain'));
    await user.press(getByTestId('upload-select-file'));
    expect(await findByText('notes.txt')).toBeTruthy();

    await user.press(getByTestId('upload-remove-file'));
    expect(await findByText('No file selected')).toBeTruthy();
  });
});

describe('<UploadContentScreen /> upload + status', () => {
  async function selectTxtAndSubmit(user = userEvent.setup()) {
    const utils = await renderWithProviders(<UploadContentScreen />);
    await utils.findByText('No file selected');
    mockGetDocumentAsync.mockResolvedValue(pickedFile('notes.txt', 512, 'text/plain'));
    await user.press(utils.getByTestId('upload-select-file'));
    await utils.findByText('notes.txt');
    await user.type(utils.getByTestId('upload-title-input'), 'Greeting Lesson');
    await waitFor(() => expect(isDisabledByTestId(utils.getByTestId('upload-submit'))).toBe(false));
    return { ...utils, user };
  }

  it('uploads a TXT and shows the id, initial status, and processing counts', async () => {
    mockUploadContent.mockResolvedValue({ id: 'content-123', version: 1, status: 'PENDING' });
    mockGetContentStatus.mockResolvedValue(statusDetails('PROCESSING'));
    const { findByText, getByTestId, user } = await selectTxtAndSubmit();

    await user.press(getByTestId('upload-submit'));

    expect(await findByText('content-123')).toBeTruthy();
    expect(await findByText(/Upload received/)).toBeTruthy();
    expect(await findByText('PROCESSING')).toBeTruthy();
    expect(await findByText('12')).toBeTruthy();
    expect(mockUploadContent).toHaveBeenCalledWith({
      title: 'Greeting Lesson',
      file: expect.objectContaining({ name: 'notes.txt', mimeType: 'text/plain' }),
    });
    expect(mockGetContentStatus).toHaveBeenCalledWith('content-123');
  });

  it('shows the completed state when status reaches READY', async () => {
    mockUploadContent.mockResolvedValue({ id: 'content-123', version: 1, status: 'PENDING' });
    mockGetContentStatus.mockResolvedValue(statusDetails('READY'));
    const { findByText, getByTestId, user } = await selectTxtAndSubmit();

    await user.press(getByTestId('upload-submit'));

    expect(await findByText(/Processing complete/)).toBeTruthy();
    expect(await findByText('READY')).toBeTruthy();
  });

  it('prevents duplicate submissions while an upload is in flight', async () => {
    mockUploadContent.mockImplementation(() => new Promise(() => undefined));
    const { getByTestId } = await selectTxtAndSubmit();

    const submit = getByTestId('upload-submit');
    // Sync fireEvent: the mock upload never resolves, so awaiting
    // userEvent.press (which awaits the handler) would deadlock the test.
    fireEvent.press(submit);
    await waitFor(() => expect(mockUploadContent).toHaveBeenCalledTimes(1));

    // Even if the press event fires again (bypassing RN disabled handling),
    // the handler guard must not start a second upload.
    fireEvent.press(submit);
    expect(mockUploadContent).toHaveBeenCalledTimes(1);
  });

  it('maps a backend 403 to a permission message and allows retry', async () => {
    mockUploadContent.mockRejectedValue(
      new ApiError({
        message: 'Forbidden resource',
        status: 403,
        data: { statusCode: 403, code: 'FORBIDDEN', message: 'Forbidden resource' },
      }),
    );
    const { findByText, getByTestId, user } = await selectTxtAndSubmit();

    await user.press(getByTestId('upload-submit'));

    expect(await findByText(/permission to upload/)).toBeTruthy();
    // Retry path: form is intact and the button is enabled again.
    expect(isDisabledByTestId(getByTestId('upload-submit'))).toBe(false);
  });

  it('maps a network failure to a connectivity message and allows retry', async () => {
    mockUploadContent.mockRejectedValue(
      new ApiError({
        message: 'Network request failed. Check that the backend is reachable from this device.',
        status: 0,
      }),
    );
    const { findByText, getByTestId, user } = await selectTxtAndSubmit();

    await user.press(getByTestId('upload-submit'));

    expect(await findByText(/backend is reachable/)).toBeTruthy();
    expect(isDisabledByTestId(getByTestId('upload-submit'))).toBe(false);
  });
});
