import { Redirect, Stack } from 'expo-router';

import { useAuthStore } from '@/features/auth/auth-store';

/** Protected screens. Unauthenticated users are bounced to login. */
export default function ProtectedLayout() {
  const status = useAuthStore((state) => state.status);

  if (status === 'initializing') {
    return null;
  }

  if (status !== 'authenticated') {
    return <Redirect href="/login" />;
  }

  return <Stack screenOptions={{ headerShown: false }} />;
}
