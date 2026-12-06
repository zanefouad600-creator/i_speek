import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { useForm, Controller } from 'react-hook-form';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { ApiError } from '@/api/client';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { TextField } from '@/components/ui/TextField';
import { colors, fontSizes, spacing } from '@/theme';

import * as authApi from '../auth-api';
import { useAuthStore } from '../auth-store';
import { AuthScreenLayout } from '../components/AuthScreenLayout';
import { getAuthErrorMessage } from '../errors';
import { changePasswordSchema, type ChangePasswordFormValues } from '../schemas';

/**
 * Changes the signed-in user's password. The current password is mandatory
 * (backend DTO). On success the backend revokes ALL refresh sessions, so
 * the local session is cleared and route guards return the user to login.
 */
export function ChangePasswordScreen() {
  const router = useRouter();
  const handlePasswordChanged = useAuthStore((state) => state.handlePasswordChanged);
  const [serverError, setServerError] = useState<string | null>(null);

  const {
    control,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<ChangePasswordFormValues>({
    resolver: zodResolver(changePasswordSchema),
    defaultValues: { currentPassword: '', newPassword: '', confirmPassword: '' },
  });

  const changeMutation = useMutation({
    mutationFn: (values: ChangePasswordFormValues) =>
      authApi.changePassword({
        currentPassword: values.currentPassword,
        newPassword: values.newPassword,
      }),
    onMutate: () => setServerError(null),
    onSuccess: async () => {
      await handlePasswordChanged();
    },
    onError: (error) => {
      // A 401 from this endpoint (excluded from auto-refresh) with the
      // backend's current-password message is a field error, not a session
      // failure â€” surface it on the field where the user can fix it.
      if (
        error instanceof ApiError &&
        error.status === 401 &&
        error.message.includes('Current password')
      ) {
        setError('currentPassword', { message: error.message });
        return;
      }
      setServerError(getAuthErrorMessage(error));
    },
  });

  const onSubmit = (values: ChangePasswordFormValues) => {
    changeMutation.mutate(values);
  };

  return (
    <AuthScreenLayout
      title="Change password"
      subtitle="You will be logged out everywhere after changing your password."
    >
      <Banner message={serverError} kind="error" />

      <View style={styles.form}>
        <Controller
          control={control}
          name="currentPassword"
          render={({ field: { onChange, onBlur, value } }) => (
            <TextField
              label="Current password"
              value={value}
              onChangeText={onChange}
              onBlur={onBlur}
              error={errors.currentPassword?.message}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="current-password"
              textContentType="password"
              placeholder="Your current password"
              returnKeyType="next"
            />
          )}
        />
        <Controller
          control={control}
          name="newPassword"
          render={({ field: { onChange, onBlur, value } }) => (
            <TextField
              label="New password"
              value={value}
              onChangeText={onChange}
              onBlur={onBlur}
              error={errors.newPassword?.message}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="new-password"
              textContentType="newPassword"
              placeholder="At least 8 characters"
              returnKeyType="next"
            />
          )}
        />
        <Controller
          control={control}
          name="confirmPassword"
          render={({ field: { onChange, onBlur, value } }) => (
            <TextField
              label="Confirm new password"
              value={value}
              onChangeText={onChange}
              onBlur={onBlur}
              error={errors.confirmPassword?.message}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="new-password"
              textContentType="newPassword"
              placeholder="Repeat your new password"
              returnKeyType="done"
              onSubmitEditing={() => {
                void handleSubmit(onSubmit)();
              }}
            />
          )}
        />
      </View>

      <Button
        title="Change password"
        testID="change-password-submit"
        loading={changeMutation.isPending}
        onPress={handleSubmit(onSubmit)}
      />

      <Pressable
        accessibilityRole="link"
        testID="change-password-back"
        style={styles.centered}
        hitSlop={8}
        onPress={() => router.back()}
      >
        <Text style={styles.link}>Back to profile</Text>
      </Pressable>
    </AuthScreenLayout>
  );
}

const styles = StyleSheet.create({
  form: {
    gap: spacing.md,
  },
  centered: {
    alignItems: 'center',
  },
  link: {
    fontSize: fontSizes.md,
    fontWeight: '600',
    color: colors.light.primary,
  },
});
