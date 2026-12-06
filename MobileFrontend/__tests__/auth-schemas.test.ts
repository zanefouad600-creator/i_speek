import {
  changePasswordSchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
} from '@/features/auth/schemas';

describe('auth form schemas (backend DTO rules: email ≤320, password 8–128)', () => {
  it('login accepts a valid email and 8-char password', () => {
    const result = loginSchema.safeParse({ email: 'a@example.com', password: '12345678' });
    expect(result.success).toBe(true);
  });

  it('login rejects invalid email and short password with field messages', () => {
    const result = loginSchema.safeParse({ email: 'not-an-email', password: 'short' });
    expect(result.success).toBe(false);
    if (!result.success) {
      const messages = result.error.issues.map((issue) => issue.message);
      expect(messages).toContain('Enter a valid email address.');
      expect(messages).toContain('Password must be at least 8 characters long.');
    }
  });

  it('login trims the email before validation', () => {
    const result = loginSchema.safeParse({ email: '  a@example.com  ', password: '12345678' });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.email).toBe('a@example.com');
    }
  });

  it('register requires matching password confirmation', () => {
    const mismatch = registerSchema.safeParse({
      displayName: 'Zane',
      email: 'a@example.com',
      password: 'password-1',
      confirmPassword: 'password-2',
    });
    expect(mismatch.success).toBe(false);
    if (!mismatch.success) {
      expect(mismatch.error.issues[0]?.path).toEqual(['confirmPassword']);
      expect(mismatch.error.issues[0]?.message).toBe('Passwords do not match.');
    }

    const match = registerSchema.safeParse({
      email: 'a@example.com',
      password: 'password-1',
      confirmPassword: 'password-1',
    });
    expect(match.success).toBe(true);
  });

  it('reset requires a token and a long-enough new password', () => {
    expect(
      resetPasswordSchema.safeParse({
        token: '',
        newPassword: 'password-1',
        confirmPassword: 'password-1',
      }).success,
    ).toBe(false);
    expect(
      resetPasswordSchema.safeParse({
        token: 'abc',
        newPassword: 'password-1',
        confirmPassword: 'password-1',
      }).success,
    ).toBe(true);
  });

  it('change-password requires current + new + confirmation', () => {
    const result = changePasswordSchema.safeParse({
      currentPassword: 'old-password',
      newPassword: 'new-password',
      confirmPassword: 'new-password',
    });
    expect(result.success).toBe(true);

    const missingCurrent = changePasswordSchema.safeParse({
      currentPassword: '',
      newPassword: 'new-password',
      confirmPassword: 'new-password',
    });
    expect(missingCurrent.success).toBe(false);
  });
});
