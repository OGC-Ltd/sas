import { useEffect, useRef, useState } from 'react';
import { dateLong } from './model.js';
import { Icon } from './ui.jsx';
import { emailLink } from './api.js';

// Share one client's access: the link and code are already on the clipboard; this
// sheet takes the recipient's email and sends it from the server (Mailtrap). Without
// email on the server, it opens a ready-to-send draft in a mail app, Gmail or Outlook.
const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
const remembered = (id) => { try { return localStorage.getItem(`sas.share.${id}`) || ''; } catch { return ''; } };
const remember = (id, v) => { try { localStorage.setItem(`sas.share.${id}`, v); } catch { /* private mode */ } };

export function accessMessage(link, url) {
  const subject = 'Your SAS Logistics shipment tracker access';
  const body = [
    `Hello ${link.label},`,
    '',
    'You can follow your shipments with SAS Logistics here:',
    url,
    '',
    `Access code: ${link.code}`,
    `Valid until ${dateLong(link.expiresAt)}.`,
    '',
    'Open the link, then enter the code when asked.',
    '',
    'SAS Logistics'
  ].join('\n');
  return { subject, body };
}

export function ShareByEmail({ link, url, copied, canSend, onClose }) {
  const ref = useRef();
  const [to, setTo] = useState(() => remembered(link.id));
  const [tried, setTried] = useState(false);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState(null);
  // showModal moves focus to the first button; put it in the address field instead.
  useEffect(() => { ref.current?.showModal(); ref.current?.querySelector('input')?.focus(); }, []);

  const { subject, body } = accessMessage(link, url);
  const list = to.split(/[,;\s]+/).filter(Boolean);
  const bad = list.filter((e) => !EMAIL.test(e));
  const error = !list.length ? 'Enter the email address to send it to.' : bad.length ? `Check ${bad.join(', ')}.` : null;
  const enc = encodeURIComponent;
  const recipients = list.join(',');
  const targets = {
    app: `mailto:${recipients}?subject=${enc(subject)}&body=${enc(body)}`,
    gmail: `https://mail.google.com/mail/?view=cm&fs=1&to=${enc(recipients)}&su=${enc(subject)}&body=${enc(body)}`,
    outlook: `https://outlook.office.com/mail/deeplink/compose?to=${enc(recipients)}&subject=${enc(subject)}&body=${enc(body)}`
  };
  // Links stay real anchors so the browser opens them; an invalid address stops the click.
  const go = (e) => {
    setTried(true);
    if (error) { e.preventDefault(); return; }
    remember(link.id, recipients);
  };
  const send = async (e) => {
    e.preventDefault();
    setTried(true);
    if (error || sending) return;
    setSending(true);
    setResult(null);
    try {
      const r = await emailLink(link.id, list);
      remember(link.id, recipients);
      setResult({ ok: true, text: `Sent to ${r.sent.join(', ')}.` });
    } catch (err) {
      setResult({ ok: false, text: err.message });
    } finally {
      setSending(false);
    }
  };

  return (
    <dialog ref={ref} className="dialog sheet mail-sheet" onClose={onClose} aria-labelledby="mail-title">
      <form className="sheet-form" onSubmit={canSend ? send : (e) => { e.preventDefault(); document.getElementById('mail-open')?.click(); }} noValidate>
        <header className="sheet-head">
          <div style={{ minWidth: 0 }}>
            <h2 id="mail-title" className="sheet-title">Share {link.label}’s access</h2>
            <p className={`sheet-sub${copied ? ' mail-copied' : ''}`}>
              {copied ? <>{Icon.check(14)} Link and code copied. Paste them anywhere, or email them below.</> : 'Email the link and code below.'}
            </p>
          </div>
          <button type="button" className="icon-btn" onClick={() => ref.current.close()} aria-label="Close">{Icon.close(18)}</button>
        </header>

        <div className="sheet-body">
          <div>
            <label className="label" htmlFor="mail-to">Send to</label>
            <input id="mail-to" type="email" multiple className="field" value={to} autoFocus autoComplete="email"
              placeholder="name@company.com" aria-invalid={tried && !!error} aria-describedby="mail-to-hint"
              onChange={(e) => { setTo(e.target.value); setResult(null); }} />
            {tried && error
              ? <p id="mail-to-hint" role="alert" className="field-err">{error}</p>
              : <p id="mail-to-hint" className="small muted mail-hint">Separate several addresses with commas.</p>}
          </div>
          <div>
            <p className="label">Message</p>
            <div className="mail-preview">
              <p className="mail-subject">{subject}</p>
              <pre className="mail-body">{body}</pre>
            </div>
          </div>
        </div>

        <footer className="sheet-foot mail-foot">
          {result && <p role="status" className={`mail-result ${result.ok ? 'is-ok' : 'is-err'}`}>{result.ok && Icon.check(14)}{result.text}</p>}
          {canSend ? (
            <>
              <a className="btn btn-s" href={targets.app} onClick={go}>Use my email app</a>
              <button type="submit" className="btn btn-p" disabled={sending} aria-busy={sending}>{Icon.send(16)}{sending ? 'Sending…' : result?.ok ? 'Send again' : 'Send email'}</button>
            </>
          ) : (
            <>
              <a className="btn btn-s" href={targets.gmail} target="_blank" rel="noopener noreferrer" onClick={go}>Gmail</a>
              <a className="btn btn-s" href={targets.outlook} target="_blank" rel="noopener noreferrer" onClick={go}>Outlook</a>
              <a id="mail-open" className="btn btn-p" href={targets.app} onClick={go}>{Icon.mail()}Open in email app</a>
            </>
          )}
        </footer>
      </form>
    </dialog>
  );
}
