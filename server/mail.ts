// Email through Mailtrap's sending API. The token is MAILTRAP_TOKEN (or MAIL_TRAP);
// the sender must be on the domain verified in Mailtrap (sas.raioperations.com); the
// token is scoped to that domain, and any other sender gets 401 Unauthorized.
const SEND_URL = 'https://send.api.mailtrap.io/api/send';
const token = () => process.env.MAILTRAP_TOKEN || process.env.MAIL_TRAP || '';

export const mailReady = () => Boolean(token());

export class MailError extends Error {}

export interface Mail {
  to: string[];
  subject: string;
  text: string;
  html: string;
  // Mailtrap's label for the kind of email, for its stats.
  category?: string;
}

export async function sendMail({ to, subject, text, html, category }: Mail): Promise<void> {
  const res = await fetch(SEND_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: { email: process.env.MAIL_FROM_EMAIL || 'no-reply@sas.raioperations.com', name: process.env.MAIL_FROM_NAME || 'SAS Logistics' },
      to: to.map((email) => ({ email })),
      subject,
      text,
      html,
      category: category || 'client-access'
    }),
    signal: AbortSignal.timeout(15000)
  }).catch((e: Error) => { throw new MailError(e.name === 'TimeoutError' ? 'The mail service did not answer. Try again.' : 'The mail service could not be reached. Try again.'); });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { errors?: string[] };
    console.error('Mailtrap refused the email', res.status, body);
    throw new MailError(res.status === 401 || res.status === 403
      ? 'The mail service refused the sending key. Check MAIL_TRAP on the server.'
      : `The email could not be sent${body.errors?.length ? `: ${body.errors.join('; ')}` : ''}.`);
  }
}

const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);
const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Dar_es_Salaam' });

// A team member's one-time sign-in code.
// The words of one email, as plain text and simple HTML.
type Message = Pick<Mail, 'subject' | 'text' | 'html'>;

export function signInEmail(code: string, url: string): Message {
  const subject = `${code} is your SAS Logistics sign-in code`;
  const text = [
    `Your sign-in code: ${code}`, '',
    'Enter it on the sign-in page within 10 minutes.', url, '',
    'If you did not try to sign in, ignore this email.'
  ].join('\n');
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1a1a1a;max-width:520px">
<p>Your SAS Logistics sign-in code:</p>
<p><strong style="font-family:Consolas,monospace;font-size:24px;letter-spacing:4px">${esc(code)}</strong></p>
<p>Enter it on the sign-in page within 10 minutes.</p>
<p style="font-size:13px;color:#555">If you did not try to sign in, ignore this email.</p>
</div>`;
  return { subject, text, html };
}

// Sent when someone is added to the team list.
export function teamInviteEmail(by: string | null, url: string): Message {
  const subject = 'You have been added to the SAS Logistics shipment tracker';
  const who = by ? `${by} added you` : 'You were added';
  const text = [
    `${who} to the SAS Logistics team on the shipment tracker.`, '',
    `Sign in at ${url} with this email address. We email you a code each time; there is no password.`
  ].join('\n');
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1a1a1a;max-width:520px">
<p>${esc(who)} to the SAS Logistics team on the shipment tracker.</p>
<p><a href="${esc(url)}" style="display:inline-block;padding:10px 18px;background:#c8102e;color:#fff;text-decoration:none;border-radius:4px;font-weight:600">Sign in</a></p>
<p style="font-size:13px;color:#555">Sign in with this email address. We email you a code each time; there is no password.</p>
</div>`;
  return { subject, text, html };
}

// The access email: the same words the Share sheet shows, as text and simple HTML.
// A person's own code, sent when the team shares access with them, resets it, or
// they ask for a new one because they forgot it.
export function personCodeEmail({ label, code, expiresAt, reason }: { label: string; code: string; expiresAt: string; reason: 'shared' | 'reset' | 'forgot' }, url: string): Message {
  const subject = reason === 'shared' ? 'Your SAS Logistics shipment tracker access' : 'Your new SAS Logistics access code';
  const until = day(expiresAt);
  const lead = reason === 'shared'
    ? `You can follow ${label}'s shipments with SAS Logistics here:`
    : reason === 'forgot' ? 'Here is your new access code. Your old one has stopped working.' : 'SAS Logistics gave you a new access code. Your old one has stopped working.';
  const text = [
    lead, url, '',
    `Your access code: ${code}`, `Valid until ${until}. This code is yours alone; please don't share it.`, '',
    'Open the link, choose Client, then enter the code.', '',
    ...(reason === 'forgot' ? ['If you did not ask for a new code, tell SAS Logistics.', ''] : []),
    'SAS Logistics'
  ].join('\n');
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1a1a1a;max-width:520px">
<p>${esc(lead)}</p>
<p><a href="${esc(url)}" style="display:inline-block;padding:10px 18px;background:#c8102e;color:#fff;text-decoration:none;border-radius:4px;font-weight:600">Open the shipment tracker</a></p>
<p style="font-size:13px;color:#555;word-break:break-all">${esc(url)}</p>
<p>Your access code: <strong style="font-family:Consolas,monospace;font-size:17px;letter-spacing:1px">${esc(code)}</strong><br>Valid until ${esc(until)}. This code is yours alone; please don't share it.</p>
<p>Open the link, choose Client, then enter the code.</p>
${reason === 'forgot' ? '<p style="font-size:13px;color:#555">If you did not ask for a new code, tell SAS Logistics.</p>' : ''}
<p>SAS Logistics</p>
</div>`;
  return { subject, text, html };
}
