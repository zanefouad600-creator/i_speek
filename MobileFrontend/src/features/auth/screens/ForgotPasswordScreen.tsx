import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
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
import { forgotPasswordSchema, type ForgotPasswordFormValues } from '../schemas';

/**
 * Requests a password reset. Honesty note: the backend currently generates
 * a reset token but does NOT send email (no mailer is wired server-side),
 * so this screen must never promise that an email is on its way. Users who
 * obtain a token out-of-band continue on the reset screen.
 */
export function ForgotPasswordScreen() {
  const router = useRouter();
  const [serverError, setServerError] = useState<string | null>(null);
  const [submittedMessage, setSubmittedMessage] = useState<string | null>(null);

  const {
    control,
    handleSubmit,
    formState: { errors },
  } = useForm<ForgotPasswordFormValues>({
    resolver: zodResolver(forgotPasswordSchema),
    defaultValues: { email: '' },
  });

  const forgotMutation = useMutation({
    mutationFn: (values: ForgotPasswordFormValues) => authApi.forgotPassword(values),
    onMutate: () => {
      setServerError(null);
      setSubmittedMessage(null);
    },
    onSuccess: (data) => setSubmittedMessage(data.message),
    onError: (error) => setServerError(getAuthErrorMessage(error)),
  });

  const onSubmit = (values: ForgotPasswordFormValues) => {
    forgotMutation.mutate(values);
  };

  return (
    <AuthScreenLayout
      title="Forgot password"
      subtitle="Enter your account email to request a password reset."
    >
      <Banner message={serverError} kind="error" />

      {submittedMessage ? (
        <View style={styles.result}>
          <Banner message={submittedMessage} kind="info" />
          <Banner
            kind="info"
            message="Email delivery is not yet implemented by the backend, so no reset email will arrive yet. If you have a reset token, you can reset your password with it below."
          />
        </View>
      ) : null}

      <View style={styles.form}>
        <Controller
          control={control}
          name="email"
          render={({ field: { onChange, onBlur, value } }) => (
            <TextField
              label="Email"
              value={value}
              onChangeText={onChange}
              onBlur={onBlur}
              error={errors.email?.message}
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="email"
              textContentType="emailAddress"
              placeholder="you@example.com"
              returnKeyType="done"
              onSubmitEditing={() => {
                void handleSubmit(onSubmit)();
              }}
            />
          )}
        />
      </View>

      <Button
        title="Request password reset"
        testID="forgot-password-submit"
        loading={forgotMutation.isPending}
        onPress={handleSubmit(onSubmit)}
      />

      <View style={styles.links}>
        <Pressable
          accessibilityRole="link"
          testID="forgot-to-login"
          hitSlop={8}
          onPress={() => router.push('/login')}
        >
          <Text style={styles.link}>Back to log in</Text>
        </Pressable>
        <Pressable
          accessibilityRole="link"
          testID="forgot-to-reset"
          hitSlop={8}
          onPress={() => router.push('/reset-password')}
        >
          <Text style={styles.link}>I have a reset token</Text>
        </Pressable>
      </View>
    </AuthScreenLayout>
  );
}

const styles = StyleSheet.create({
  form: {
    gap: spacing.md,
  },
  result: {
    gap: spacing.sm,
  },
  links: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  link: {
    fontSize: fontSizes.md,
    fontWeight: '600',
    color: colors.light.primary,
  },
});
