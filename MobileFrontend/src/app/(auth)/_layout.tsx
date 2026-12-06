import { Redirect, Stack } from 'expo-router';

import { useAuthStore } from '@/features/auth/auth-store';

/** Public auth screens. Authenticated users are bounced to the protected home. */
export default function AuthLayout() {
  const status = useAuthStore((state) => state.status);

  if (status === 'initializing') {
    return null;
  }

  if (status === 'authenticated') {
    return <Redirect href="/home" />;
  }

  return <Stack screenOptions={{ headerShown: false }} />;
}
