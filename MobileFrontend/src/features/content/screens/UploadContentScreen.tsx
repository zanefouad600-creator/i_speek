import { zodResolver } from '@hookform/resolvers/zod';
import * as DocumentPicker from 'expo-document-picker';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { useForm, Controller } from 'react-hook-form';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import { Screen } from '@/components/common/Screen';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { TextField } from '@/components/ui/TextField';
import { getProfile } from '@/features/auth/auth-api';
import { getAuthErrorMessage } from '@/features/auth/errors';
import { AuthScreenLayout } from '@/features/auth/components/AuthScreenLayout';
import { uploadContent, getContentStatus, type UploadContentInput } from '../contents-api';
import { getUploadErrorMessage } from '../errors';
import {
  ALLOWED_MIME_TYPES,
  formatFileSize,
  getFileExtension,
  resolveMimeType,
  validateSelectedFile,
} from '../file-validation';
import {
  getStatusPollInterval,
  isTerminalStatus,
  resolveDisplayStatus,
  resolveDisplayVersion,
} from '../processing-status';
import { uploadContentSchema, type UploadContentFormValues } from '../schemas';
import type { SelectedDocument, UploadContentResponse } from '../types';
import { colors, fontSizes, radii, spacing } from '@/theme';

/**
 * Admin document upload (permission `contents:upload`).
 *
 * Access model: there is no client-facing permissions endpoint, so the
 * entry point is gated on the already-available profile role (`ADMIN` —
 * the seeded role that holds `contents:upload`; `USER` holds none). The
 * screen re-checks the same profile query (shared cache with the profile
 * screen) and the backend remains the final authority — a `403` is handled
 * as a first-class upload error.
 *
 * Scope is upload + initial processing status only: no catalogue, retry,
 * cancel, delete, or reading UI (the backend exposes none of those here).
 */
export function UploadContentScreen() {
  const router = useRouter();

  const profileQuery = useQuery({
    queryKey: ['profile'],
    queryFn: () => getProfile(),
  });
  const isAdmin = profileQuery.data?.role?.name === 'ADMIN';

  const {
    control,
    handleSubmit,
    reset,
    formState: { errors, isValid },
  } = useForm<UploadContentFormValues>({
    resolver: zodResolver(uploadContentSchema),
    mode: 'onChange',
    defaultValues: { title: '' },
  });

  const [selectedFile, setSelectedFile] = useState<SelectedDocument | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [pickerBusy, setPickerBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [uploaded, setUploaded] = useState<UploadContentResponse | null>(null);

  const uploadMutation = useMutation<UploadContentResponse, unknown, UploadContentInput>({
    // Explicit wrapper: TanStack passes (variables, context) to mutationFn,
    // and uploadContent's second parameter is an ApiClient — never forward it.
    mutationFn: (input: UploadContentInput) => uploadContent(input),
    onMutate: () => setServerError(null),
    onSuccess: (data) => setUploaded(data),
    onError: (error) => setServerError(getUploadErrorMessage(error)),
  });

  const statusQuery = useQuery({
    queryKey: ['content-status', uploaded?.id ?? ''],
    queryFn: () => getContentStatus(uploaded?.id ?? ''),
    enabled: uploaded !== null,
    // Conservative polling: 5s while processing, stopped at terminal
    // states; TanStack clears the timer when this screen unmounts.
    refetchInterval: (query) => getStatusPollInterval(query.state.data),
  });

  const pickFile = async () => {
    setPickerBusy(true);
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ALLOWED_MIME_TYPES,
        multiple: false,
        copyToCacheDirectory: true,
      });
      if (result.canceled) {
        return;
      }
      const asset = result.assets[0];
      if (!asset) {
        return;
      }
      const candidate: SelectedDocument = {
        uri: asset.uri,
        name: asset.name,
        mimeType: resolveMimeType(asset.name, asset.mimeType),
        size: asset.size ?? null,
      };
      const validation = validateSelectedFile(candidate);
      if (!validation.ok) {
        setFileError(validation.message);
        return;
      }
      setSelectedFile(candidate);
      setFileError(null);
    } catch {
      setFileError('Could not open the file picker. Please try again.');
    } finally {
      setPickerBusy(false);
    }
  };

  const canUpload =
    isValid &&
    selectedFile !== null &&
    !fileError &&
    !uploadMutation.isPending &&
    uploaded === null;

  const onSubmit = (values: UploadContentFormValues) => {
    if (!selectedFile || uploadMutation.isPending) {
      return;
    }
    uploadMutation.mutate({ title: values.title, file: selectedFile });
  };

  const resetForAnotherUpload = () => {
    setUploaded(null);
    setSelectedFile(null);
    setFileError(null);
    setServerError(null);
    reset({ title: '' });
  };

  if (profileQuery.isPending) {
    return (
      <Screen>
        <View style={styles.centered}>
          <ActivityIndicator
            accessibilityLabel="Checking permissions"
            color={colors.light.primary}
          />
          <Text style={styles.muted}>Checking your permissions…</Text>
        </View>
      </Screen>
    );
  }

  if (profileQuery.isError) {
    return (
      <AuthScreenLayout title="Upload New Content" subtitle="Restricted to administrators.">
        <Banner message={getAuthErrorMessage(profileQuery.error)} kind="error" />
        <Button
          title="Retry"
          variant="outline"
          loading={profileQuery.isFetching}
          onPress={() => {
            void profileQuery.refetch();
          }}
        />
        <BackLink testID="upload-back" onPress={() => router.back()} />
      </AuthScreenLayout>
    );
  }

  if (!isAdmin) {
    return (
      <AuthScreenLayout title="Upload New Content" subtitle="Restricted to administrators.">
        <Banner
          kind="info"
          message="Document uploads require administrator access (permission: contents:upload). Your account does not have upload access."
        />
        <BackLink testID="upload-back" onPress={() => router.back()} />
      </AuthScreenLayout>
    );
  }

  const displayVersion = resolveDisplayVersion(statusQuery.data);
  const displayStatus = resolveDisplayStatus(statusQuery.data, uploaded?.status);
  const isTerminal = isTerminalStatus(displayStatus);

  return (
    <AuthScreenLayout
      title="Upload New Content"
      subtitle="Upload a PDF, DOCX or TXT document for processing."
    >
      <Banner message={fileError} kind="error" />
      <Banner message={serverError} kind="error" />

      {uploaded ? (
        <View style={styles.section}>
          <Banner message="Upload received. The document is being processed." kind="success" />
          <View style={styles.card}>
            <StatusRow label="Content ID" value={uploaded.id} selectable />
            <StatusRow label="Version" value={String(uploaded.version)} />
            <StatusRow label="Initial status" value={uploaded.status} />
          </View>

          <Text style={styles.sectionTitle}>Processing status</Text>
          {statusQuery.isPending ? (
            <View style={styles.centeredRow}>
              <ActivityIndicator accessibilityLabel="Loading processing status" />
              <Text style={styles.muted}>Checking processing status…</Text>
            </View>
          ) : statusQuery.isError ? (
            <Banner
              message="Could not load the processing status right now. Polling continues automatically while processing is active."
              kind="error"
            />
          ) : (
            <View style={styles.card}>
              <StatusRow label="Status" value={displayStatus ?? '—'} />
              <StatusRow
                label="Total pages"
                value={displayVersion ? String(displayVersion.pageCount) : '—'}
              />
              <StatusRow
                label="Completed pages"
                value={displayVersion ? String(displayVersion.completedPageCount) : '—'}
              />
              <StatusRow
                label="Failed pages"
                value={displayVersion ? String(displayVersion.failedPageCount) : '—'}
              />
              {displayVersion?.errorSummary ? (
                <StatusRow label="Error summary" value={displayVersion.errorSummary} />
              ) : null}
            </View>
          )}

          {isTerminal && displayStatus === 'READY' ? (
            <Banner message="Processing complete. This content is ready." kind="success" />
          ) : isTerminal && displayStatus === 'PARTIALLY_FAILED' ? (
            <Banner message="Processing finished, but some pages failed." kind="info" />
          ) : isTerminal && displayStatus === 'FAILED' ? (
            <Banner message="Processing failed for this document." kind="error" />
          ) : isTerminal && displayStatus === 'CANCELLED' ? (
            <Banner message="Processing was cancelled." kind="error" />
          ) : null}

          <Button
            title="Upload another document"
            variant="outline"
            testID="upload-another"
            onPress={resetForAnotherUpload}
          />
        </View>
      ) : (
        <View style={styles.section}>
          <Controller
            control={control}
            name="title"
            render={({ field: { onChange, onBlur, value } }) => (
              <TextField
                label="Document title"
                testID="upload-title-input"
                value={value}
                onChangeText={onChange}
                onBlur={onBlur}
                error={errors.title?.message}
                autoCapitalize="sentences"
                autoCorrect={false}
                placeholder="e.g. Greeting Lesson"
                returnKeyType="done"
                onSubmitEditing={() => {
                  void handleSubmit(onSubmit)();
                }}
              />
            )}
          />

          <View style={styles.form}>
            <Text style={styles.label}>Document</Text>
            {selectedFile ? (
              <View style={styles.card}>
                <Text style={styles.fileName} testID="upload-file-name">
                  {selectedFile.name}
                </Text>
                <Text style={styles.muted}>
                  {getFileExtension(selectedFile.name).toUpperCase()} ·{' '}
                  {formatFileSize(selectedFile.size)}
                </Text>
                <View style={styles.fileActions}>
                  <Button
                    title="Change file"
                    variant="outline"
                    testID="upload-change-file"
                    loading={pickerBusy}
                    disabled={pickerBusy}
                    onPress={() => {
                      void pickFile();
                    }}
                  />
                  <Button
                    title="Remove"
                    variant="outline"
                    testID="upload-remove-file"
                    disabled={pickerBusy}
                    onPress={() => {
                      setSelectedFile(null);
                      setFileError(null);
                    }}
                  />
                </View>
              </View>
            ) : (
              <View style={styles.emptyCard}>
                <Text style={styles.muted}>No file selected</Text>
                <Text style={styles.muted}>PDF, DOCX or TXT · up to 50 MB</Text>
                <Button
                  title="Select file"
                  variant="outline"
                  testID="upload-select-file"
                  loading={pickerBusy}
                  disabled={pickerBusy}
                  onPress={() => {
                    void pickFile();
                  }}
                />
              </View>
            )}
          </View>

          <Button
            title="Upload"
            testID="upload-submit"
            loading={uploadMutation.isPending}
            disabled={!canUpload}
            onPress={() => {
              void handleSubmit(onSubmit)();
            }}
          />
        </View>
      )}

      <BackLink testID="upload-back-link" onPress={() => router.back()} />
    </AuthScreenLayout>
  );
}

function BackLink({ onPress, testID }: { onPress: () => void; testID: string }) {
  return (
    <Pressable
      accessibilityRole="link"
      testID={testID}
      style={styles.centeredLink}
      hitSlop={8}
      onPress={onPress}
    >
      <Text style={styles.link}>Back to profile</Text>
    </Pressable>
  );
}

function StatusRow({
  label,
  value,
  selectable = false,
}: {
  label: string;
  value: string;
  selectable?: boolean;
}) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowValue} selectable={selectable}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    padding: spacing.lg,
  },
  centeredRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  centeredLink: {
    alignItems: 'center',
  },
  section: {
    gap: spacing.md,
  },
  sectionTitle: {
    fontSize: fontSizes.lg,
    fontWeight: '700',
    color: colors.light.text,
  },
  form: {
    gap: spacing.xs,
  },
  label: {
    fontSize: fontSizes.sm,
    fontWeight: '600',
    color: colors.light.text,
  },
  card: {
    borderWidth: 1,
    borderColor: colors.light.border,
    borderRadius: radii.md,
    padding: spacing.md,
    gap: spacing.md,
    backgroundColor: colors.light.background,
  },
  emptyCard: {
    borderWidth: 1,
    borderColor: colors.light.border,
    borderRadius: radii.md,
    padding: spacing.md,
    gap: spacing.sm,
    alignItems: 'stretch',
    backgroundColor: colors.light.surface,
  },
  fileName: {
    fontSize: fontSizes.md,
    fontWeight: '600',
    color: colors.light.text,
  },
  fileActions: {
    gap: spacing.sm,
  },
  muted: {
    fontSize: fontSizes.sm,
    color: colors.light.textMuted,
  },
  link: {
    fontSize: fontSizes.md,
    fontWeight: '600',
    color: colors.light.primary,
  },
  row: {
    gap: spacing.xs,
  },
  rowLabel: {
    fontSize: fontSizes.sm,
    fontWeight: '600',
    color: colors.light.textMuted,
  },
  rowValue: {
    fontSize: fontSizes.md,
    color: colors.light.text,
  },
});
