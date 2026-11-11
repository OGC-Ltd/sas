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

// The words of one email, as plain text and simple HTML.
type Message = Pick<Mail, 'subject' | 'text' | 'html'>;

// Shipment updates for one person, gathered into one email: each line is a shipment and
// what happened to it. `forTeam` changes the lead (alerts) and the closing line.
export interface NoticeLine { title: string; site: string; text: string }
export function noticesEmail(lines: NoticeLine[], url: string, forTeam: boolean): Message {
  const one = lines.length === 1;
  const subject = one ? `${lines[0].title}: ${lines[0].text.replace(/\.$/, '')}` : `${lines.length} shipment updates from SAS Logistics`;
  const lead = forTeam ? (one ? 'A shipment needs your attention:' : 'These shipments need your attention:') : (one ? 'An update on your shipment:' : 'Updates on your shipments:');
  const foot = forTeam ? 'You get these as a member of the SAS team. A colleague can turn them off for you under Team.'
    : 'You get these from SAS Logistics. To stop them, ask SAS Logistics.';
  const text = [lead, '', ...lines.map((l) => `• ${l.title} (${l.site}): ${l.text}`), '', `Open the tracker: ${url}`, '', foot].join('\n');
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1a1a1a;max-width:560px">
<p>${esc(lead)}</p>
<table style="border-collapse:collapse;width:100%;font-size:14px">${lines.map((l) => `
<tr><td style="padding:8px 12px 8px 0;border-bottom:1px solid #e6e6e6;vertical-align:top;white-space:nowrap"><strong style="font-family:Consolas,monospace">${esc(l.title)}</strong><br><span style="color:#666;font-size:12px">${esc(l.site)}</span></td>
<td style="padding:8px 0;border-bottom:1px solid #e6e6e6;vertical-align:top">${esc(l.text)}</td></tr>`).join('')}
</table>
<p style="margin-top:18px"><a href="${esc(url)}" style="display:inline-block;padding:10px 18px;background:#c8102e;color:#fff;text-decoration:none;border-radius:4px;font-weight:600">Open the tracker</a></p>
<p style="font-size:13px;color:#555">${esc(foot)}</p>
</div>`;
  return { subject, text, html };
}

// A team member's own code: in the invite when they join, or when they ask for a new one.
// It keeps working until they ask again, so they can save it in a password manager.
export function teamCodeEmail(code: string, url: string, invitedBy?: string | null): Message {
  const invite = invitedBy !== undefined;
  const who = invitedBy ? `${invitedBy} added you` : 'You were added';
  const subject = invite ? 'You have been added to the SAS Logistics shipment tracker' : 'Your SAS Logistics team code';
  const lead = invite ? `${who} to the SAS Logistics team on the shipment tracker.` : 'Here is your new team code. Your old one has stopped working.';
  const text = [
    lead, '',
    `Your team code: ${code}`, '',
    `Sign in at ${url}: choose SAS team, then enter the code. Save it in your password manager; it keeps working until you ask for a new one.`, '',
    ...(invite ? [] : ['If you did not ask for a new code, tell a colleague on the team.'])
  ].join('\n');
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1a1a1a;max-width:520px">
<p>${esc(lead)}</p>
<p>Your team code:</p>
<p><strong style="font-family:Consolas,monospace;font-size:24px;letter-spacing:4px">${esc(code)}</strong></p>
<p><a href="${esc(url)}" style="display:inline-block;padding:10px 18px;background:#c8102e;color:#fff;text-decoration:none;border-radius:4px;font-weight:600">Sign in</a></p>
<p>Choose SAS team, then enter the code. Save it in your password manager; it keeps working until you ask for a new one.</p>
${invite ? '' : '<p style="font-size:13px;color:#555">If you did not ask for a new code, tell a colleague on the team.</p>'}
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
