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

import { AuthScreenLayout } from '../components/AuthScreenLayout';
import { getAuthErrorMessage } from '../errors';
import { loginSchema, type LoginFormValues } from '../schemas';
import { useAuthStore } from '../auth-store';

export function LoginScreen() {
  const router = useRouter();
  const signIn = useAuthStore((state) => state.signIn);
  const notice = useAuthStore((state) => state.notice);
  const [serverError, setServerError] = useState<string | null>(null);

  const {
    control,
    handleSubmit,
    formState: { errors },
  } = useForm<LoginFormValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: '', password: '' },
  });

  const loginMutation = useMutation({
    mutationFn: (values: LoginFormValues) => signIn(values),
    onError: (error) => setServerError(getAuthErrorMessage(error)),
    onMutate: () => setServerError(null),
  });

  const onSubmit = (values: LoginFormValues) => {
    loginMutation.mutate(values);
  };

  return (
    <AuthScreenLayout title="Welcome back" subtitle="Log in to continue learning with LearnEN.">
      <Banner message={notice} kind="info" />
      <Banner message={serverError} kind="error" />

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
              autoComplete="password"
              textContentType="password"
              placeholder="Your password"
              returnKeyType="done"
              onSubmitEditing={() => {
                void handleSubmit(onSubmit)();
              }}
            />
          )}
        />
      </View>

      <Button
        title="Log in"
        testID="login-submit"
        loading={loginMutation.isPending}
        onPress={handleSubmit(onSubmit)}
      />

      <View style={styles.links}>
        <Pressable
          accessibilityRole="link"
          testID="login-to-register"
          onPress={() => router.push('/register')}
          hitSlop={8}
        >
          <Text style={styles.link}>Create an account</Text>
        </Pressable>
        <Pressable
          accessibilityRole="link"
          testID="login-to-forgot-password"
          onPress={() => router.push('/forgot-password')}
          hitSlop={8}
        >
          <Text style={styles.link}>Forgot password?</Text>
        </Pressable>
      </View>
    </AuthScreenLayout>
  );
}

const styles = StyleSheet.create({
  form: {
    gap: spacing.md,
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
