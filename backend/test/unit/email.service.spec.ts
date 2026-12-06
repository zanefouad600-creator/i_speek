/* eslint-disable @typescript-eslint/require-await -- in-memory fakes resolve immediately by design */
import type { ConfigService } from '@nestjs/config';
import { EmailService } from '../../src/modules/auth/email/email.service.js';
import {
  passwordChangedEmail,
  passwordResetCodeEmail,
} from '../../src/modules/auth/email/templates.js';

function fakeConfig(values: Record<string, unknown>): ConfigService {
  return {
    get: (key: string, fallback?: unknown) =>
      key in values ? values[key] : fallback,
  } as unknown as ConfigService;
}

const enabledConfig = fakeConfig({
  EMAIL_ENABLED: true,
  SMTP_FROM_NAME: 'LearnEN',
  SMTP_FROM: 'no-reply@learnen.dev',
  SMTP_HOST: 'localhost',
  SMTP_PORT: 1025,
  SMTP_USER: '',
  SMTP_PASSWORD: '',
});

describe('email templates', () => {
  it('password reset template contains the code and expiry, no password', () => {
    const rendered = passwordResetCodeEmail({ code: '042069', ttlMinutes: 10 });
    expect(rendered.subject).toContain('LearnEN');
    expect(rendered.html).toContain('042069');
    expect(rendered.html).toContain('10 minutes');
    expect(rendered.text).toContain('042069');
    expect(rendered.html).not.toContain('href="http');
  });

  it('password changed template carries security guidance', () => {
    const rendered = passwordChangedEmail({
      changedAt: new Date('2026-12-05T12:00:00Z'),
    });
    expect(rendered.subject).toContain('password was changed');
    expect(rendered.text).toContain('signed out');
    expect(rendered.html).toContain('contact LearnEN support');
  });
});

describe('EmailService', () => {
  it('sends through the transport and returns true', async () => {
    const service = new EmailService(enabledConfig);
    const sent: Array<Record<string, unknown>> = [];
    (service as unknown as { transporter: unknown }).transporter = {
      sendMail: async (mail: Record<string, unknown>) => {
        sent.push(mail);
        return { messageId: '1' };
      },
      verify: async () => true,
    };

    const ok = await service.sendPasswordResetCode('a@test.dev', '123456', 600);

    expect(ok).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe('a@test.dev');
    expect(String(sent[0]?.html)).toContain('123456');
  });

  it('returns false without throwing when the transport fails', async () => {
    const service = new EmailService(enabledConfig);
    (service as unknown as { transporter: unknown }).transporter = {
      sendMail: async () => {
        throw new Error('SMTP connection refused');
      },
      verify: async () => true,
    };

    await expect(
      service.sendPasswordChanged('a@test.dev', new Date()),
    ).resolves.toBe(false);
  });

  it('returns false and sends nothing when email is disabled', async () => {
    const service = new EmailService(
      fakeConfig({ ...{ EMAIL_ENABLED: false } }),
    );

    await expect(
      service.sendPasswordResetCode('a@test.dev', '123456', 600),
    ).resolves.toBe(false);
  });
});
