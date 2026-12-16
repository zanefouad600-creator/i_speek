import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { Screen } from '@/components/common/Screen';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { useAuthStore } from '@/features/auth/auth-store';
import { getProfile } from '@/features/auth/auth-api';
import { getAuthErrorMessage } from '@/features/auth/errors';
import { colors, fontSizes, spacing } from '@/theme';

function formatMemberSince(isoValue: string): string {
  const date = new Date(isoValue);
  if (Number.isNaN(date.getTime())) {
    return isoValue;
  }
  return date.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

function ProfileRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowValue}>{value}</Text>
    </View>
  );
}

/**
 * Minimal authenticated home: the signed-in user's profile as returned by
 * `GET /users/me` (falling back to the auth store's snapshot while loading).
 * Only fields the backend actually provides are shown — there is no
 * first/last name, avatar, or preferences in the contract. Subscription
 * relations in the payload are intentionally not displayed here.
 */
export function ProfileScreen() {
  const router = useRouter();
  const storeUser = useAuthStore((state) => state.user);
  const signOut = useAuthStore((state) => state.signOut);
  const signOutAll = useAuthStore((state) => state.signOutAll);
  const [busyAction, setBusyAction] = useState<'logout' | 'logoutAll' | null>(null);

  const profileQuery = useQuery({
    queryKey: ['profile'],
    queryFn: () => getProfile(),
  });

  const profile = profileQuery.data;
  const displayName = profile?.displayName ?? storeUser?.displayName;
  const email = profile?.email ?? storeUser?.email ?? '';

  const runSignOut = async (action: 'logout' | 'logoutAll') => {
    setBusyAction(action);
    try {
      if (action === 'logout') {
        await signOut();
      } else {
        await signOutAll();
      }
      // Route guards redirect to login once the store is unauthenticated.
    } finally {
      setBusyAction(null);
    }
  };

  const confirmSignOut = (all: boolean) => {
    Alert.alert(
      all ? 'Log out of all sessions?' : 'Log out?',
      all
        ? 'Every device signed in to this account will be logged out.'
        : 'You will be logged out on this device.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: all ? 'Log out everywhere' : 'Log out',
          style: 'destructive',
          onPress: () => {
            void runSignOut(all ? 'logoutAll' : 'logout');
          },
        },
      ],
    );
  };

  return (
    <Screen>
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={profileQuery.isRefetching}
            onRefresh={() => {
              void profileQuery.refetch();
            }}
          />
        }
      >
        <View style={styles.header}>
          <Text style={styles.appName}>LearnEN</Text>
          <Text style={styles.title}>{displayName ?? 'Your profile'}</Text>
          {email ? <Text style={styles.subtitle}>{email}</Text> : null}
        </View>

        {profileQuery.isPending ? (
          <View style={styles.centered}>
            <ActivityIndicator accessibilityLabel="Loading profile" color={colors.light.primary} />
            <Text style={styles.muted}>Loading your profile…</Text>
          </View>
        ) : profileQuery.isError ? (
          <View style={styles.section}>
            <Banner message={getAuthErrorMessage(profileQuery.error)} kind="error" />
            <Button
              title="Retry"
              variant="outline"
              loading={profileQuery.isFetching}
              onPress={() => {
                void profileQuery.refetch();
              }}
            />
          </View>
        ) : profile ? (
          <View style={styles.card}>
            <ProfileRow label="Display name" value={profile.displayName ?? 'Not set'} />
            <ProfileRow label="Email" value={profile.email} />
            <ProfileRow label="Status" value={profile.status} />
            <ProfileRow label="Role" value={profile.role?.name ?? 'Not available'} />
            <ProfileRow label="Member since" value={formatMemberSince(profile.createdAt)} />
          </View>
        ) : null}

        <View style={styles.actions}>
          <Button
            title="Reading Library"
            testID="profile-reading-library"
            onPress={() => router.push('/contents')}
          />
          {profile?.role?.name === 'ADMIN' ? (
            <Button
              title="Upload New Content"
              testID="profile-upload-content"
              onPress={() => router.push('/upload')}
            />
          ) : null}
          {__DEV__ ? (
            <Button
              title="Dev: Connection Diagnostic"
              variant="outline"
              testID="profile-diagnostic"
              onPress={() => router.push('/diagnostic')}
            />
          ) : null}
          <Button
            title="Change password"
            variant="outline"
            testID="profile-change-password"
            onPress={() => router.push('/change-password')}
          />
          <Button
            title="Log out"
            variant="outline"
            testID="profile-logout"
            loading={busyAction === 'logout'}
            disabled={busyAction !== null}
            onPress={() => confirmSignOut(false)}
          />
          <Button
            title="Log out of all sessions"
            variant="danger"
            testID="profile-logout-all"
            loading={busyAction === 'logoutAll'}
            disabled={busyAction !== null}
            onPress={() => confirmSignOut(true)}
          />
        </View>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    flexGrow: 1,
    padding: spacing.lg,
    gap: spacing.lg,
  },
  header: {
    gap: spacing.xs,
  },
  appName: {
    fontSize: fontSizes.sm,
    fontWeight: '700',
    letterSpacing: 0.5,
    color: colors.light.primary,
  },
  title: {
    fontSize: fontSizes.xl,
    fontWeight: '700',
    color: colors.light.text,
  },
  subtitle: {
    fontSize: fontSizes.md,
    color: colors.light.textMuted,
  },
  centered: {
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.xl,
  },
  muted: {
    fontSize: fontSizes.sm,
    color: colors.light.textMuted,
  },
  section: {
    gap: spacing.md,
  },
  card: {
    borderWidth: 1,
    borderColor: colors.light.border,
    borderRadius: 12,
    padding: spacing.md,
    gap: spacing.md,
    backgroundColor: colors.light.background,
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
  actions: {
    gap: spacing.sm,
  },
});
