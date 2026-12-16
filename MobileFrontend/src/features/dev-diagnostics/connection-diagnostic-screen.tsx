import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Screen } from '@/components/common/Screen';
import { Button } from '@/components/ui/Button';
import { colors, fontSizes, radii, spacing } from '@/theme';

import { runConnectionDiagnostics, type ConnectionCheckResult } from './connection-diagnostic';

/**
 * TEMPORARY dev-only screen: shows real HTTP status/body/latency for the
 * readiness probe and the unauthenticated catalogue call against the
 * currently configured API base URL. No token is read or sent.
 */
export function ConnectionDiagnosticScreen() {
  const [results, setResults] = useState<ConnectionCheckResult[] | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const hasRunRef = useRef(false);

  const run = useCallback(async () => {
    setIsRunning(true);
    try {
      setResults(await runConnectionDiagnostics());
    } finally {
      setIsRunning(false);
    }
  }, []);

  useEffect(() => {
    if (!__DEV__ || hasRunRef.current) {
      return;
    }
    hasRunRef.current = true;
    void run();
  }, [run]);

  if (!__DEV__) {
    return (
      <Screen>
        <View style={styles.centered}>
          <Text style={styles.muted}>
            Connection diagnostics are only available in development builds.
          </Text>
        </View>
      </Screen>
    );
  }

  return (
    <Screen>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <Text style={styles.title}>Connection Diagnostic (dev only)</Text>
        <Text style={styles.muted}>
          Probes the configured backend directly. No token is sent or stored by this diagnostic.
        </Text>

        <Button
          title={isRunning ? 'Running…' : 'Run again'}
          testID="diagnostic-run"
          loading={isRunning}
          disabled={isRunning}
          onPress={() => {
            void run();
          }}
        />

        {isRunning && !results ? (
          <View style={styles.centeredRow}>
            <ActivityIndicator accessibilityLabel="Running connection tests" />
            <Text style={styles.muted}>Contacting backend…</Text>
          </View>
        ) : null}

        {results?.map((result) => (
          <View key={result.label} style={styles.card} testID="diagnostic-result">
            <Text style={styles.label}>{result.label}</Text>
            <Text style={styles.url} selectable>
              {result.url}
            </Text>
            <Text style={styles.statusLine}>
              {result.status === null ? 'FAILED — no HTTP response' : `HTTP ${result.status}`}
              {'  ·  '}
              {result.latencyMs} ms
            </Text>
            <Text
              style={[
                styles.interpretation,
                result.ok || result.status === 401 ? styles.good : styles.bad,
              ]}
            >
              {result.interpretation}
            </Text>
            {result.body ? <Text style={styles.body}>{result.body}</Text> : null}
          </View>
        ))}
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    padding: spacing.lg,
    gap: spacing.md,
  },
  title: {
    fontSize: fontSizes.xl,
    fontWeight: '700',
    color: colors.light.text,
  },
  muted: {
    fontSize: fontSizes.sm,
    color: colors.light.textMuted,
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.lg,
  },
  centeredRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  card: {
    borderWidth: 1,
    borderColor: colors.light.border,
    borderRadius: radii.md,
    padding: spacing.md,
    gap: spacing.xs,
    backgroundColor: colors.light.background,
  },
  label: {
    fontSize: fontSizes.md,
    fontWeight: '700',
    color: colors.light.text,
  },
  url: {
    fontSize: fontSizes.sm,
    color: colors.light.primary,
  },
  statusLine: {
    fontSize: fontSizes.md,
    fontWeight: '600',
    color: colors.light.text,
    fontVariant: ['tabular-nums'],
  },
  interpretation: {
    fontSize: fontSizes.sm,
  },
  good: {
    color: colors.light.success,
  },
  bad: {
    color: colors.light.danger,
  },
  body: {
    fontSize: fontSizes.sm,
    color: colors.light.textMuted,
    fontFamily: 'monospace',
  },
});
