import { Redirect } from 'expo-router';

import { useAuthStore } from '@/features/auth/auth-store';

/** Root decision route: splash-guarded until session restoration settles. */
export default function IndexScreen() {
  const status = useAuthStore((state) => state.status);

  if (status === 'initializing') {
    return null;
  }

  return <Redirect href={status === 'authenticated' ? '/home' : '/login'} />;
}
