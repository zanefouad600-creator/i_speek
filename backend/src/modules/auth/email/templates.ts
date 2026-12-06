export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function pageShell(bodyHtml: string): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6;padding:24px 0;">
    <tr><td align="center">
      <table role="presentation" width="520" cellpadding="0" cellspacing="0" style="max-width:520px;width:100%;background:#ffffff;border-radius:12px;overflow:hidden;">
        <tr><td style="background:#4f46e5;padding:20px 28px;color:#ffffff;font-size:20px;font-weight:bold;">LearnEN</td></tr>
        <tr><td style="padding:28px;color:#111827;font-size:15px;line-height:1.6;">${bodyHtml}</td></tr>
        <tr><td style="padding:16px 28px;background:#f9fafb;color:#6b7280;font-size:12px;line-height:1.5;">
          LearnEN security — never share codes or passwords with anyone. We will never ask for them by email.
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

/** Password-reset verification code email. Contains only the short-lived OTP. */
export function passwordResetCodeEmail(input: {
  code: string;
  ttlMinutes: number;
}): RenderedEmail {
  const minutes = Math.max(1, Math.round(input.ttlMinutes));
  const subject = 'Your LearnEN verification code';
  const text = [
    'LearnEN password reset',
    '',
    `Your verification code is: ${input.code}`,
    `It expires in ${minutes} minutes and can be used once.`,
    '',
    'If you did not request a password reset, ignore this email — your password will not be changed.',
  ].join('\n');
  const html = pageShell(`
    <p style="margin-top:0;">We received a request to reset your LearnEN password.</p>
    <p>Enter this verification code in the app to continue:</p>
    <p style="font-size:32px;font-weight:bold;letter-spacing:6px;text-align:center;margin:20px 0;color:#4f46e5;">${escapeHtml(input.code)}</p>
    <p>The code expires in <strong>${minutes} minutes</strong> and can be used once.</p>
    <p>If you did not request a password reset, you can safely ignore this email — your password will not be changed.</p>`);
  return { subject, html, text };
}

/** Sent after a successful authenticated password change. */
export function passwordChangedEmail(input: {
  changedAt: Date;
}): RenderedEmail {
  const when =
    input.changedAt.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  const subject = 'Your LearnEN password was changed';
  const text = [
    'LearnEN security notification',
    '',
    `Your password was changed successfully at ${when}.`,
    'All existing sessions have been signed out. If you did not make this change, secure your account immediately: sign in with Google or contact LearnEN support, and review your account activity.',
  ].join('\n');
  const html = pageShell(`
    <p style="margin-top:0;">Your LearnEN password was changed successfully at <strong>${escapeHtml(when)}</strong>.</p>
    <p>For your security, all existing sessions have been signed out.</p>
    <p>If you did not make this change, secure your account right away and contact LearnEN support.</p>`);
  return { subject, html, text };
}

/** Generic security notification (future-proofing; currently unused by flows). */
export function securityNoticeEmail(input: {
  title: string;
  message: string;
}): RenderedEmail {
  const subject = `LearnEN security: ${input.title}`;
  const text = `LearnEN security notification\n\n${input.message}\n`;
  const html = pageShell(
    `<p style="margin-top:0;"><strong>${escapeHtml(input.title)}</strong></p><p>${escapeHtml(input.message)}</p>`,
  );
  return { subject, html, text };
}
