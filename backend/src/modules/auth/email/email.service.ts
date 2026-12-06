import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createTransport, type Transporter } from 'nodemailer';
import {
  passwordChangedEmail,
  passwordResetCodeEmail,
  type RenderedEmail,
} from './templates.js';

/**
 * Centralized transactional email over SMTP (Mailpit locally, any real
 * SMTP provider in production). Delivery failures never throw to callers
 * and are logged without codes, credentials, or message bodies.
 */
@Injectable()
export class EmailService implements OnModuleInit {
  private readonly logger = new Logger(EmailService.name);
  private readonly enabled: boolean;
  private readonly from: string;
  private transporter: Transporter | null = null;

  constructor(config: ConfigService) {
    this.enabled = config.get<boolean>('EMAIL_ENABLED', true);
    const fromName =
      config.get<string>('SMTP_FROM_NAME', 'LearnEN') || 'LearnEN';
    const fromAddress = config.get<string>('SMTP_FROM', 'no-reply@learnen.dev');
    this.from = `"${fromName.replaceAll('"', '')}" <${fromAddress}>`;

    if (this.enabled) {
      const user = config.get<string>('SMTP_USER', '');
      const password = config.get<string>('SMTP_PASSWORD', '');
      const port = config.get<number>('SMTP_PORT', 1025);
      this.transporter = createTransport({
        host: config.get<string>('SMTP_HOST', 'localhost'),
        port,
        secure: port === 465,
        auth: user ? { user, pass: password } : undefined,
        connectionTimeout: 5000,
        greetingTimeout: 5000,
        socketTimeout: 10000,
      });
    }
  }

  async onModuleInit(): Promise<void> {
    if (!this.enabled || !this.transporter) {
      this.logger.log('Email delivery is disabled (EMAIL_ENABLED=false)');
      return;
    }
    try {
      await this.transporter.verify();
      this.logger.log('SMTP transport verified');
    } catch (error) {
      this.logger.warn(
        `SMTP verification failed at startup (mail will be attempted on send): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  async sendPasswordResetCode(
    to: string,
    code: string,
    ttlSeconds: number,
  ): Promise<boolean> {
    return this.send(
      to,
      passwordResetCodeEmail({ code, ttlMinutes: ttlSeconds / 60 }),
    );
  }

  async sendPasswordChanged(to: string, changedAt: Date): Promise<boolean> {
    return this.send(to, passwordChangedEmail({ changedAt }));
  }

  private async send(to: string, rendered: RenderedEmail): Promise<boolean> {
    if (!this.enabled || !this.transporter) {
      this.logger.warn(
        `Email delivery skipped (disabled) subject="${rendered.subject}"`,
      );
      return false;
    }
    try {
      await this.transporter.sendMail({
        from: this.from,
        to,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
      });
      return true;
    } catch (error) {
      this.logger.error(
        `Email delivery failed subject="${rendered.subject}": ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return false;
    }
  }
}
