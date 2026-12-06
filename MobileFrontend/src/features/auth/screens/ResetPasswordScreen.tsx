import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { useForm, Controller } from 'react-hook-form';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { TextField } from '@/components/ui/TextField';
import { colors, fontSizes, spacing } from '@/theme';

import * as authApi from '../auth-api';
import { AuthScreenLayout } from '../components/AuthScreenLayout';
import { getAuthErrorMessage } from '../errors';
import { resetPasswordSchema, type ResetPasswordFormValues } from '../schemas';

/**
 * Completes a password reset with a token obtained out-of-band (the backend
 * does not yet deliver reset tokens by email). A `?token=` deep-link param
 * is accepted and prefilled. On success the backend revokes all sessions,
 * so the user continues on the login screen.
 */
export function ResetPasswordScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ token?: string | string[] }>();
  const initialToken = Array.isArray(params.token) ? params.token[0] : params.token;

  const [serverError, setServerError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const {
    control,
    handleSubmit,
    formState: { errors },
  } = useForm<ResetPasswordFormValues>({
    resolver: zodResolver(resetPasswordSchema),
    defaultValues: { token: initialToken ?? '', newPassword: '', confirmPassword: '' },
  });

  const resetMutation = useMutation({
    mutationFn: (values: ResetPasswordFormValues) =>
      authApi.resetPassword({ token: values.token, newPassword: values.newPassword }),
    onMutate: () => {
      setServerError(null);
      setSuccessMessage(null);
    },
    onSuccess: (data) => setSuccessMessage(data.message),
    onError: (error) => setServerError(getAuthErrorMessage(error)),
  });

  const onSubmit = (values: ResetPasswordFormValues) => {
    resetMutation.mutate(values);
  };

  return (
    <AuthScreenLayout
      title="Reset password"
      subtitle="Enter your reset token and choose a new password."
    >
      <Banner message={serverError} kind="error" />
      <Banner message={successMessage} kind="success" />

      <View style={styles.form}>
        <Controller
          control={control}
          name="token"
          render={({ field: { onChange, onBlur, value } }) => (
            <TextField
              label="Reset token"
              value={value}
              onChangeText={onChange}
              onBlur={onBlur}
              error={errors.token?.message}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              placeholder="Paste the token you received"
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

      {successMessage ? (
        <Button
          title="Go to log in"
          testID="reset-to-login"
          onPress={() => router.replace('/login')}
        />
      ) : (
        <Button
          title="Reset password"
          testID="reset-password-submit"
          loading={resetMutation.isPending}
          onPress={handleSubmit(onSubmit)}
        />
      )}

      <Pressable
        accessibilityRole="link"
        testID="reset-to-login-link"
        style={styles.centered}
        hitSlop={8}
        onPress={() => router.push('/login')}
      >
        <Text style={styles.link}>Back to log in</Text>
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
