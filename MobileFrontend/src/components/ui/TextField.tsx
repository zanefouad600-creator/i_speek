import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View, type TextInputProps } from 'react-native';

import { colors, fontSizes, radii, spacing } from '@/theme';

export interface TextFieldProps extends TextInputProps {
  label: string;
  error?: string;
}

/**
 * Labeled text input with inline field error and an optional show/hide
 * toggle for secure (password) entries. Designed for React Hook Form's
 * `Controller` render prop: pass `value`, `onChangeText`, `onBlur` through.
 */
export function TextField({ label, error, secureTextEntry, style, ...inputProps }: TextFieldProps) {
  const [isPasswordVisible, setIsPasswordVisible] = useState(false);
  const showToggle = secureTextEntry === true;

  return (
    <View style={styles.container}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.inputRow}>
        <TextInput
          {...inputProps}
          secureTextEntry={showToggle ? !isPasswordVisible : secureTextEntry}
          accessibilityLabel={label}
          style={[styles.input, error ? styles.inputError : styles.inputBorder, style]}
        />
        {showToggle ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={isPasswordVisible ? 'Hide password' : 'Show password'}
            hitSlop={8}
            onPress={() => setIsPasswordVisible((visible) => !visible)}
            style={styles.toggle}
          >
            <Text style={styles.toggleText}>{isPasswordVisible ? 'Hide' : 'Show'}</Text>
          </Pressable>
        ) : null}
      </View>
      {error ? (
        <Text style={styles.error} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: spacing.xs,
  },
  label: {
    fontSize: fontSizes.sm,
    fontWeight: '600',
    color: colors.light.text,
  },
  inputRow: {
    position: 'relative',
  },
  input: {
    minHeight: 48,
    borderRadius: radii.md,
    borderWidth: 1,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    fontSize: fontSizes.md,
    color: colors.light.text,
    backgroundColor: colors.light.background,
  },
  inputBorder: {
    borderColor: colors.light.border,
  },
  inputError: {
    borderColor: colors.light.danger,
  },
  toggle: {
    position: 'absolute',
    right: spacing.md,
    top: 0,
    bottom: 0,
    justifyContent: 'center',
  },
  toggleText: {
    fontSize: fontSizes.sm,
    fontWeight: '600',
    color: colors.light.primary,
  },
  error: {
    fontSize: fontSizes.sm,
    color: colors.light.danger,
  },
});
