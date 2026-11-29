// Login codes by email through Cloudflare Email Service (the EMAIL send_email binding).
import { t, type Locale } from '../i18n.ts';
import { ApiError } from '../lib/http.ts';
import type { Env } from '../types.ts';

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function buildLoginEmail(locale: Locale, code: string, minutes: number): { subject: string; text: string; html: string } {
  const tr = (key: string, vars: Record<string, string | number> = {}) => t(locale, `email.login.${key}`, vars);
  const subject = tr('subject', { code });
  const text = [tr('intro'), '', code, '', tr('expiry', { minutes }), tr('ignore')].join('\n');
  // Email clients ignore stylesheets and CSS variables, so the app's colours are written out here.
  const html = `<!doctype html>
<html lang="${locale}">
<body style="margin:0;padding:24px;background:#FAF7F1;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#2A2622;">
  <div style="max-width:420px;margin:0 auto;background:#ffffff;border:1px solid #E8E0D1;border-radius:16px;padding:32px;text-align:center;">
    <h1 style="font-size:22px;margin:0 0 12px;">${escapeHtml(tr('heading'))}</h1>
    <p style="margin:0 0 20px;color:#6F665B;font-size:16px;">${escapeHtml(tr('intro'))}</p>
    <p style="font-size:34px;font-weight:700;letter-spacing:8px;margin:0 0 24px;color:#A15F12;">${escapeHtml(code)}</p>
    <p style="margin:0;color:#6F665B;font-size:13px;">${escapeHtml(tr('expiry', { minutes }))} ${escapeHtml(tr('ignore'))}</p>
  </div>
</body>
</html>`;
  return { subject, text, html };
}

/** Sends the login code. Locally (no EMAIL binding) the code is written to the console instead. */
export async function sendLoginCode(env: Env, to: string, code: string, locale: Locale, minutes: number): Promise<void> {
  if (!env.EMAIL || !env.EMAIL_FROM) {
    if (env.APP_ENV === 'local') {
      console.log(`[email] Login code for ${to}: ${code}`);
      return;
    }
    console.error('[email] EMAIL binding or EMAIL_FROM is not configured');
    throw new ApiError(503, 'EMAIL_UNAVAILABLE');
  }
  try {
    await env.EMAIL.send({
      to,
      from: { email: env.EMAIL_FROM, name: t(locale, 'email.senderName') },
      ...buildLoginEmail(locale, code, minutes),
    });
  } catch (error) {
    const err = error as { code?: string; name?: string };
    console.error('[email] send failed:', err.code ?? err.name ?? 'unknown');
    throw new ApiError(503, 'EMAIL_UNAVAILABLE');
  }
}
