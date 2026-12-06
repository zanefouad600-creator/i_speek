import { QueryClientProvider } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { useAuthStore } from '@/features/auth/auth-store';
import { createQueryClient } from '@/lib/query-client';

// Keep the native splash visible until the root layout is ready to render.
// Called at module scope so it runs before the first frame.
SplashScreen.preventAutoHideAsync().catch(() => undefined);

export default function RootLayout() {
  // One QueryClient per app root; survives re-renders, never shared across users.
  const [queryClient] = useState(createQueryClient);
  const authStatus = useAuthStore((state) => state.status);

  // Restore any persisted session exactly once on startup.
  useEffect(() => {
    void useAuthStore.getState().initialize();
  }, []);

  // Hide the splash only after restoration settles (group layouts render
  // nothing while initializing, so there is no auth-screen flash).
  useEffect(() => {
    if (authStatus !== 'initializing') {
      SplashScreen.hideAsync().catch(() => undefined);
    }
  }, [authStatus]);

  return (
    <SafeAreaProvider>
      <QueryClientProvider client={queryClient}>
        <StatusBar style="auto" />
        <Stack screenOptions={{ headerShown: false }} />
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}
