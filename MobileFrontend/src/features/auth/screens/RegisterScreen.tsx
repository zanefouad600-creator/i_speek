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

import { useAuthStore } from '../auth-store';
import { AuthScreenLayout } from '../components/AuthScreenLayout';
import { getAuthErrorMessage } from '../errors';
import { registerSchema, type RegisterFormValues } from '../schemas';

export function RegisterScreen() {
  const router = useRouter();
  const register = useAuthStore((state) => state.register);
  const [serverError, setServerError] = useState<string | null>(null);

  const {
    control,
    handleSubmit,
    formState: { errors },
  } = useForm<RegisterFormValues>({
    resolver: zodResolver(registerSchema),
    defaultValues: { displayName: '', email: '', password: '', confirmPassword: '' },
  });

  // The backend returns a live session on register (no email verification),
  // so the auth store marks the user authenticated and route guards land
  // them on the protected home screen.
  const registerMutation = useMutation({
    mutationFn: (values: RegisterFormValues) =>
      register({
        email: values.email,
        password: values.password,
        displayName: values.displayName?.trim() ? values.displayName.trim() : undefined,
      }),
    onMutate: () => setServerError(null),
    onError: (error) => setServerError(getAuthErrorMessage(error)),
  });

  const onSubmit = (values: RegisterFormValues) => {
    registerMutation.mutate(values);
  };

  return (
    <AuthScreenLayout title="Create your account" subtitle="Start learning English with LearnEN.">
      <Banner message={serverError} kind="error" />

      <View style={styles.form}>
        <Controller
          control={control}
          name="displayName"
          render={({ field: { onChange, onBlur, value } }) => (
            <TextField
              label="Display name (optional)"
              value={value}
              onChangeText={onChange}
              onBlur={onBlur}
              error={errors.displayName?.message}
              autoCapitalize="words"
              autoComplete="name"
              textContentType="name"
              placeholder="How should we call you?"
              returnKeyType="next"
            />
          )}
        />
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
              returnKeyType="next"
            />
          )}
        />
        <Controller
          control={control}
          name="password"
          render={({ field: { onChange, onBlur, value } }) => (
            <TextField
              label="Password"
              value={value}
              onChangeText={onChange}
              onBlur={onBlur}
              error={errors.password?.message}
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
              label="Confirm password"
              value={value}
              onChangeText={onChange}
              onBlur={onBlur}
              error={errors.confirmPassword?.message}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="new-password"
              textContentType="newPassword"
              placeholder="Repeat your password"
              returnKeyType="done"
              onSubmitEditing={() => {
                void handleSubmit(onSubmit)();
              }}
            />
          )}
        />
      </View>

      <Button
        title="Create account"
        testID="register-submit"
        loading={registerMutation.isPending}
        onPress={handleSubmit(onSubmit)}
      />

      <Pressable
        accessibilityRole="link"
        testID="register-to-login"
        style={styles.centered}
        hitSlop={8}
        onPress={() => router.push('/login')}
      >
        <Text style={styles.link}>Already have an account? Log in</Text>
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
