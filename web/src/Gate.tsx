import { useEffect, useRef, useState } from 'react';
import { login, emailSignInStart, emailSignInVerify, forgotClientCode } from './api';
import { Icon } from './ui';
import type { FormEvent } from 'react';
import type { Session, SignedOutReason } from '../../shared/api';

// Keeps only the six digits, so typing 123456 or pasting R-123456 both work.
const digitsOf = (raw: string) => raw.replace(/^\s*R\s*-?/i, '').replace(/\D/g, '').slice(0, 6);
const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

/* This browser remembers the last work email, and a code it is waiting for (until the
   code's 10 minutes are up), so a refresh or a closed tab goes straight back to
   "Check your email" instead of asking for the email again. Storage can be off. */
const LAST_EMAIL = 'sas:signin-email';
const PENDING = 'sas:signin-pending';
// A client's email, once they asked for a new code: filled in next time, and the name a
// password manager saves their code under.
const CLIENT_EMAIL = 'sas:client-email';
const CODE_MS = 10 * 60 * 1000;
const store = {
  get(key: string) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key: string, v: string | null) { try { if (v === null) localStorage.removeItem(key); else localStorage.setItem(key, v); } catch { /* storage off */ } }
};
function pendingEmail() {
  try {
    const p = JSON.parse(store.get(PENDING) || 'null') as { email?: string; until?: number } | null;
    if (p?.email && typeof p.until === 'number' && p.until > Date.now()) return p.email;
  } catch { /* unreadable: start over */ }
  store.set(PENDING, null);
  return null;
}

const NOTICES: Record<SignedOutReason, string> = {
  expired: 'This link has expired. Ask SAS Logistics to extend it.',
  revoked: 'This link has been turned off. Ask SAS Logistics for a new one.',
  session: 'You were signed out. Sign in to continue.',
  logout: 'You have signed out.'
};

/* Hallmark · component: form (access gate) · genre: modern-minimal · theme: project tokens
 * states: default · hover · focus · active · disabled (fewer than 6 digits) · loading (Checking…) · error (inline alert) · success (opens the review)
 * pre-emit critique: P4 H5 E4 S4 R5 V4
 */
// One sign-in page at the main address, with a tab for each kind of visitor:
// Client — their own access code, or a new one by email if they forgot it.
// SAS team — their work email and the code emailed to it; the backup code one click away.
// A full client link (/c/<token>, older shares) shows only the Client tab.
type Mode = 'code' | 'forgot' | 'email' | 'backup';
interface GateProps {
  // The client link this page was opened from, or null on the plain sign-in page.
  token: string | null;
  // The tab to open on.
  tab?: 'client' | 'team';
  // Why this browser is signed out, if it was signed in before.
  notice?: SignedOutReason | null;
  onEnter: (session: Session) => void;
}

export function Gate({ token, tab = 'client', notice, onEnter }: GateProps) {
  const [mode, setMode] = useState<Mode>(token || tab === 'client' ? 'code' : 'email');
  const client = mode === 'code' || mode === 'forgot';
  // The address stays the main one: /client and /signin only pick the first tab.
  useEffect(() => { if (!token && window.location.pathname !== '/') window.history.replaceState(null, '', '/'); }, [token]);
  const pick = (to: 'client' | 'team') => { if (to === 'client' ? !client : client) setMode(to === 'client' ? 'code' : 'email'); };

  return (
    <div className="gate">
      <main className="gate-card" aria-labelledby="gate-title">
        <header className="gate-brand">
          <img src="/up.webp" alt="" aria-hidden="true" />
          <span className="gate-brand-name">SAS <b>Logistics</b></span>
          <span className="gate-brand-ctx">Shipment tracker</span>
        </header>

        {!token && (
          <div className="gate-tabs" role="tablist" aria-label="Sign in as">
            <button type="button" role="tab" id="gate-tab-client" className="gate-tab" aria-selected={client} aria-controls="gate-panel"
              onClick={() => pick('client')}>Client</button>
            <button type="button" role="tab" id="gate-tab-team" className="gate-tab" aria-selected={!client} aria-controls="gate-panel"
              onClick={() => pick('team')}>SAS team</button>
          </div>
        )}

        <div className="gate-body" id="gate-panel" role={token ? undefined : 'tabpanel'} aria-labelledby={token ? undefined : client ? 'gate-tab-client' : 'gate-tab-team'}>
          {mode === 'email' ? <EmailSignIn notice={notice} onEnter={onEnter} />
            : mode === 'forgot' ? <ForgotCode onDone={() => setMode('code')} />
              : <CodeSignIn token={token} backup={mode === 'backup'} notice={notice} onEnter={onEnter} onForgot={() => setMode('forgot')} />}
        </div>

        <footer className="gate-card-foot">
          <span className="gate-lock" aria-hidden="true">{Icon.lock(14)}</span>
          {client ? <p>Your code is yours alone. No code yet? Ask SAS Logistics.</p> : (
            <p>
              {mode === 'email'
                ? <button type="button" className="gate-link" onClick={() => setMode('backup')}>Use the backup code</button>
                : <button type="button" className="gate-link" onClick={() => setMode('email')}>Sign in with email</button>}
            </p>
          )}
        </footer>
      </main>
      <p className="gate-legal"><span aria-label={`Copyright ${new Date().getFullYear()}`}>© {new Date().getFullYear()}</span></p>
    </div>
  );
}

// The SAS team: email first, then the 6-digit code from that email.
function EmailSignIn({ notice, onEnter }: Omit<GateProps, 'token'>) {
  const [email, setEmail] = useState(() => store.get(LAST_EMAIL) || '');
  const [sentTo, setSentTo] = useState<string | null>(pendingEmail);
  const [digits, setDigits] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [resent, setResent] = useState(false);
  const codeRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (sentTo) codeRef.current?.focus(); }, [sentTo]);

  const value = email.trim();
  const ask = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!EMAIL.test(value)) return setErr(value ? `Check ${value}.` : 'Enter your work email.');
    setBusy(true);
    setErr(null);
    try {
      const r = await emailSignInStart(value);
      setResent(!!sentTo);
      setSentTo(r.email);
      store.set(LAST_EMAIL, r.email);
      store.set(PENDING, JSON.stringify({ email: r.email, until: Date.now() + CODE_MS }));
      setDigits('');
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const verify = async (e: FormEvent) => {
    e.preventDefault();
    if (digits.length !== 6) return setErr('Enter all 6 digits.');
    setBusy(true);
    setErr(null);
    try {
      const session = await emailSignInVerify(sentTo!, digits);
      store.set(PENDING, null);
      onEnter(session);
    } catch (x) {
      setBusy(false);
      setErr((x as Error).message);
      // An expired code (or too many tries) needs a new one: the next try starts there.
      if ((x as { code?: string }).code === 'code_expired') store.set(PENDING, null);
    }
  };
  const differentEmail = () => {
    store.set(PENDING, null);
    setSentTo(null);
    setErr(null);
    setResent(false);
  };

  if (!sentTo) {
    return (
      <>
        <h1 id="gate-title">Sign in</h1>
        <p className="gate-lede">SAS team: enter your work email and we’ll email you a code. No password needed.</p>
        {notice && <p className="gate-notice" role="status">{NOTICES[notice]}</p>}
        <form className="gate-form" onSubmit={ask} noValidate>
          <label className="label" htmlFor="gate-email">Work email</label>
          <div className={err ? 'gate-field is-error' : 'gate-field'}>
            <input id="gate-email" type="email" className="gate-text" name="username" autoComplete="username" inputMode="email" value={email}
              onChange={(e) => { setEmail(e.target.value); setErr(null); }} placeholder="you@company.com" spellCheck={false}
              aria-invalid={!!err} aria-describedby={err ? 'gate-err' : undefined} autoFocus />
          </div>
          {err && <p id="gate-err" role="alert" className="gate-msg gate-err">{err}</p>}
          <button type="submit" className="btn gate-submit" disabled={busy || !value} aria-busy={busy}>
            {busy ? 'Sending…' : 'Email me a code'}
          </button>
        </form>
      </>
    );
  }

  return (
    <>
      <h1 id="gate-title">Check your email</h1>
      <p className="gate-lede">If <b className="gate-email">{sentTo}</b> is on the SAS team list, a 6-digit code is on its way. It works for 10 minutes.</p>
      {resent && <p className="gate-notice gate-ok" role="status">{Icon.check(14)} New code sent.</p>}
      <form className="gate-form" onSubmit={verify} noValidate>
        <input type="email" name="username" autoComplete="username" value={sentTo} readOnly hidden />
        <label className="label" htmlFor="gate-otp">Code from the email</label>
        <div className={err ? 'gate-field is-error' : 'gate-field'}>
          <input id="gate-otp" ref={codeRef} type="text" className="gate-otp" inputMode="numeric" autoComplete="one-time-code" value={digits}
            onChange={(e) => { setDigits(e.target.value.replace(/\D/g, '').slice(0, 6)); setErr(null); }} placeholder="000000"
            spellCheck={false} aria-invalid={!!err} aria-describedby={err ? 'gate-err' : 'gate-help'} />
        </div>
        {err
          ? <p id="gate-err" role="alert" className="gate-msg gate-err">{err}</p>
          : <p id="gate-help" className="gate-msg">Not there? Check spam, or ask a colleague to add you to the team.</p>}
        <button type="submit" className="btn gate-submit" disabled={busy || digits.length !== 6} aria-busy={busy}>
          {busy ? 'Checking…' : 'Sign in'}
        </button>
        <div className="gate-alt">
          <button type="button" className="gate-link" onClick={differentEmail}>Use a different email</button>
          <button type="button" className="gate-link" onClick={() => ask()} disabled={busy}>Send a new code</button>
        </div>
      </form>
    </>
  );
}

// A client link's access code, or the team's backup code.
function CodeSignIn({ token, backup, notice, onEnter, onForgot }: GateProps & { backup: boolean; onForgot: () => void }) {
  const [digits, setDigits] = useState('');
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (digits.length !== 6) return setErr('Enter all 6 digits.');
    setBusy(true);
    setErr(null);
    try {
      onEnter(await login(`R-${digits}`, token || undefined));
    } catch (x) {
      setBusy(false);
      setErr((x as Error).message);
    }
  };

  return (
    <>
      <h1 id="gate-title">{backup ? 'Backup code' : 'Enter your access code'}</h1>
      <p className="gate-lede">{backup
        ? 'For when email sign-in is unavailable. Whoever runs the server has it.'
        : 'SAS Logistics emailed it to you. It opens your shipment tracker.'}</p>
      {notice && !backup && <p className="gate-notice" role="status">{NOTICES[notice]}</p>}

      {/* These codes stay the same, so the form reads as a sign-in a password manager
          (Google, Microsoft Edge, iCloud) offers to save and fill next time. */}
      <form className="gate-form" onSubmit={submit} noValidate>
        <input type="text" name="username" autoComplete="username" value={backup ? 'SAS backup code' : store.get(CLIENT_EMAIL) || 'SAS client access'} readOnly hidden />
        <label className="label" htmlFor="gate-code">{backup ? 'Backup code' : 'Access code'}</label>
        <div className={err ? 'gate-field is-error' : 'gate-field'}>
          <span className="gate-prefix" aria-hidden="true">R-</span>
          <input
            id="gate-code"
            name="password"
            type={shown ? 'text' : 'password'}
            inputMode="numeric"
            autoComplete="current-password"
            value={digits}
            onChange={(e) => { setDigits(digitsOf(e.target.value)); setErr(null); }}
            placeholder="000000"
            spellCheck={false}
            aria-invalid={!!err}
            aria-describedby={err ? 'gate-err' : 'gate-help'}
            autoFocus
          />
          <button type="button" className="gate-reveal" aria-pressed={shown} aria-controls="gate-code" onClick={() => setShown((v) => !v)}>
            {shown ? 'Hide' : 'Show'}
          </button>
        </div>
        {err
          ? <p id="gate-err" role="alert" className="gate-msg gate-err">{err}</p>
          : <p id="gate-help" className="gate-msg">The 6 digits after R-. Pasting the whole code works too.</p>}
        <button type="submit" className="btn gate-submit" disabled={busy || digits.length !== 6} aria-busy={busy}>
          {busy ? 'Checking…' : 'Continue'}
        </button>
        {!backup && (
          <div className="gate-alt">
            <button type="button" className="gate-link" onClick={onForgot}>Forgot your code?</button>
          </div>
        )}
      </form>
    </>
  );
}

// A client who forgot their code: their email gets a new one, and the old one stops working.
function ForgotCode({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState(() => store.get(CLIENT_EMAIL) || '');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const value = email.trim();

  const ask = async (e: FormEvent) => {
    e.preventDefault();
    if (!EMAIL.test(value)) return setErr(value ? `Check ${value}.` : 'Enter your email address.');
    setBusy(true);
    setErr(null);
    try {
      const r = await forgotClientCode(value);
      store.set(CLIENT_EMAIL, r.email);
      setSentTo(r.email);
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (sentTo) {
    return (
      <>
        <h1 id="gate-title">Check your email</h1>
        <p className="gate-lede">If <b className="gate-email">{sentTo}</b> has access, a new code is on its way. Your old code has stopped working.</p>
        <button type="button" className="btn gate-submit" onClick={onDone} autoFocus>Enter the new code</button>
        <p className="gate-msg">Not there after a few minutes? Check spam, or ask SAS Logistics.</p>
      </>
    );
  }
  return (
    <>
      <h1 id="gate-title">Forgot your code?</h1>
      <p className="gate-lede">Enter the email SAS Logistics sent your code to. We’ll email you a new one.</p>
      <form className="gate-form" onSubmit={ask} noValidate>
        <label className="label" htmlFor="gate-forgot">Your email</label>
        <div className={err ? 'gate-field is-error' : 'gate-field'}>
          <input id="gate-forgot" type="email" className="gate-text" name="username" autoComplete="username" inputMode="email" value={email}
            onChange={(e) => { setEmail(e.target.value); setErr(null); }} placeholder="you@company.com" spellCheck={false}
            aria-invalid={!!err} aria-describedby={err ? 'gate-err' : undefined} autoFocus />
        </div>
        {err && <p id="gate-err" role="alert" className="gate-msg gate-err">{err}</p>}
        <button type="submit" className="btn gate-submit" disabled={busy || !value} aria-busy={busy}>
          {busy ? 'Sending…' : 'Email me a new code'}
        </button>
        <div className="gate-alt">
          <button type="button" className="gate-link" onClick={onDone}>Back to the code</button>
        </div>
      </form>
    </>
  );
}
