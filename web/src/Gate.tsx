import { useEffect, useState } from 'react';
import { login, emailSignInStart, forgotClientCode } from './api';
import { Icon } from './ui';
import { TrackForm } from './Track';
import { PHASES } from './model';
import type { FormEvent } from 'react';
import type { Session, SignedOutReason } from '../../shared/api';

// Keeps only the six digits, so typing 123456 or pasting R-123456 both work.
const digitsOf = (raw: string) => raw.replace(/^\s*R\s*-?/i, '').replace(/\D/g, '').slice(0, 6);
const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

// The email last used to ask for a code, filled in the next time. Storage can be off.
const LAST_EMAIL = { team: 'sas:signin-email', client: 'sas:client-email' } as const;
const store = {
  get(key: string) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key: string, v: string | null) { try { if (v === null) localStorage.removeItem(key); else localStorage.setItem(key, v); } catch { /* storage off */ } }
};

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
// One sign-in page at the main address, with a tab for each kind of visitor. Everyone
// signs in with their own code, which a password manager can keep; without it, they
// enter their email and a new one is emailed to them. The team's backup code is one
// click away. A full client link (/c/<token>, older shares) shows only the Client tab.
type Who = 'client' | 'team';
type Mode = 'code' | 'email' | 'backup';
interface GateProps {
  // The client link this page was opened from, or null on the plain sign-in page.
  token: string | null;
  // The tab to open on.
  tab?: Who;
  // Why this browser is signed out, if it was signed in before.
  notice?: SignedOutReason | null;
  onEnter: (session: Session) => void;
  // A tracking ID entered beside sign-in: opens that shipment's public page.
  onTrack: (code: string) => void;
}

// The page is split: on one side anyone can track a shipment by its ID, with no sign-in;
// on the other, SAS and RAI sign in. Under 60rem the tracking pane sits above the card.
export function Gate({ token, tab = 'client', notice, onEnter, onTrack }: GateProps) {
  const [who, setWho] = useState<Who>(token ? 'client' : tab);
  const [mode, setMode] = useState<Mode>('code');
  // The address stays the main one: /client and /signin only pick the first tab.
  useEffect(() => { if (!token && window.location.pathname !== '/') window.history.replaceState(null, '', '/'); }, [token]);
  const pick = (to: Who) => { if (to !== who) { setWho(to); setMode('code'); } };

  return (
    <div className="gate-split">
      <TrackPane onTrack={onTrack} />
      <div className="gate">
        <main className="gate-card" aria-labelledby="gate-title">
          <header className="gate-brand">
            <img src="/up.webp" alt="" aria-hidden="true" />
            <span className="gate-brand-name">SAS <b>Logistics</b></span>
            <span className="gate-brand-ctx">Shipment tracker</span>
          </header>

          {!token && (
            <div className="gate-tabs" role="tablist" aria-label="Sign in as">
              <button type="button" role="tab" id="gate-tab-client" className="gate-tab" aria-selected={who === 'client'} aria-controls="gate-panel"
                onClick={() => pick('client')}>Client</button>
              <button type="button" role="tab" id="gate-tab-team" className="gate-tab" aria-selected={who === 'team'} aria-controls="gate-panel"
                onClick={() => pick('team')}>SAS team</button>
            </div>
          )}

          <div className="gate-body" id="gate-panel" role={token ? undefined : 'tabpanel'} aria-labelledby={token ? undefined : `gate-tab-${who}`}>
            {mode === 'email'
              ? <NewCode key={who} who={who} onDone={() => setMode('code')} />
              : <CodeSignIn key={`${who}-${mode}`} who={who} backup={mode === 'backup'} token={token} notice={notice} onEnter={onEnter}
                onNewCode={() => setMode('email')} onBackup={(on) => setMode(on ? 'backup' : 'code')} />}
          </div>

          <footer className="gate-card-foot">
            <span className="gate-lock" aria-hidden="true">{Icon.lock(14)}</span>
            <p>{who === 'client' ? 'Your code is yours alone. No code yet? Ask SAS Logistics.' : 'Your code is yours alone. Not on the team yet? Ask a colleague to add you.'}</p>
          </footer>
        </main>
        <p className="gate-legal"><span aria-label={`Copyright ${new Date().getFullYear()}`}>© {new Date().getFullYear()}</span></p>
      </div>
    </div>
  );
}

// Public tracking, beside sign-in. The rail under the form is the journey every shipment
// takes: 14 stages in four phases, each phase in its own colour, as the tracker shows them.
function TrackPane({ onTrack }: { onTrack: (code: string) => void }) {
  return (
    <section className="gate-track trk-dark" aria-labelledby="gate-track-h">
      <div className="gate-track-in">
        <h2 id="gate-track-h" className="gate-track-h">Track a shipment</h2>
        <p className="gate-track-p">Enter your tracking ID or consignment number. No sign-in needed.</p>
        <TrackForm idp="gate-track" onTrack={onTrack} />
        <div className="gate-rail" aria-hidden="true">
          {PHASES.map((p) => <span key={p.key} style={{ '--ph': p.color, flexGrow: p.to - p.from + 1 }} />)}
        </div>
        <ul className="gate-phases" aria-label="What tracking shows">
          {PHASES.map((p) => (
            <li key={p.key} style={{ '--ph': p.color }}>
              <span className="gate-phase-name">{p.label}</span>
              <span className="gate-phase-n num">{p.from === p.to ? `Stage ${p.from + 1}` : `Stages ${p.from + 1} to ${p.to + 1}`}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

interface CodeProps {
  who: Who;
  backup: boolean;
  token: string | null;
  notice?: SignedOutReason | null;
  onEnter: (session: Session) => void;
  onNewCode: () => void;
  onBackup: (on: boolean) => void;
}

// Someone's own code (a client's or a team member's), or the team's backup code.
function CodeSignIn({ who, backup, token, notice, onEnter, onNewCode, onBackup }: CodeProps) {
  const [digits, setDigits] = useState('');
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const team = who === 'team';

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

  const title = backup ? 'Backup code' : team ? 'Enter your team code' : 'Enter your access code';
  const lede = backup ? 'For when email is unavailable. Whoever runs the server has it.'
    : team ? 'Your own code, from your invite or the last one we emailed you.'
      : 'SAS Logistics emailed it to you. It opens your shipment tracker.';
  return (
    <>
      <h1 id="gate-title">{title}</h1>
      <p className="gate-lede">{lede}</p>
      {notice && !backup && <p className="gate-notice" role="status">{NOTICES[notice]}</p>}

      {/* These codes stay the same, so a password manager (Google, Microsoft Edge, iCloud)
          offers to save the code and fills only the code next time. A client's code is
          saved on its own; the team and backup codes carry a name, so entries stay apart. */}
      <form className="gate-form" onSubmit={submit} noValidate>
        {(team || backup) && <input type="text" name="username" autoComplete="username" value={backup ? 'SAS backup code' : 'SAS team code'} readOnly hidden />}
        <label className="label" htmlFor="gate-code">{backup ? 'Backup code' : team ? 'Team code' : 'Access code'}</label>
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
        <div className="gate-alt is-inline">
          {backup
            ? <button type="button" className="gate-link" onClick={() => onBackup(false)}>Use your team code</button>
            : <button type="button" className="gate-link" onClick={onNewCode}>{team ? 'No code, or forgot it?' : 'Forgot your code?'}</button>}
          {team && !backup && (
            <>
              <span className="gate-alt-sep" aria-hidden="true">/</span>
              <button type="button" className="gate-link" onClick={() => onBackup(true)}>Use the backup code</button>
            </>
          )}
        </div>
      </form>
    </>
  );
}

// No code to hand: their email gets a new one, and the old one stops working.
function NewCode({ who, onDone }: { who: Who; onDone: () => void }) {
  const team = who === 'team';
  const [email, setEmail] = useState(() => store.get(LAST_EMAIL[who]) || '');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const value = email.trim();

  const ask = async (e: FormEvent) => {
    e.preventDefault();
    if (!EMAIL.test(value)) return setErr(value ? `Check ${value}.` : `Enter your ${team ? 'work ' : ''}email.`);
    setBusy(true);
    setErr(null);
    try {
      const r = await (team ? emailSignInStart(value) : forgotClientCode(value));
      store.set(LAST_EMAIL[who], r.email);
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
        <p className="gate-lede">
          If <b className="gate-email">{sentTo}</b> {team ? 'is on the SAS team list' : 'has access'}, a new code is on its way. Any old code has stopped working.
        </p>
        <button type="button" className="btn gate-submit" onClick={onDone} autoFocus>Enter the code</button>
        <p className="gate-msg">Save it in your password manager when your browser offers. Not there after a few minutes? Check spam{team ? ', or ask a colleague to add you to the team' : ', or ask SAS Logistics'}.</p>
      </>
    );
  }
  return (
    <>
      <h1 id="gate-title">{team ? 'Get your team code' : 'Forgot your code?'}</h1>
      <p className="gate-lede">{team ? 'Enter your work email and we’ll email you your code. No password needed.' : 'Enter the email SAS Logistics sent your code to. We’ll email you a new one.'}</p>
      <form className="gate-form" onSubmit={ask} noValidate>
        <label className="label" htmlFor="gate-email">{team ? 'Work email' : 'Your email'}</label>
        <div className={err ? 'gate-field is-error' : 'gate-field'}>
          <input id="gate-email" type="email" className="gate-text" name="email" autoComplete="email" inputMode="email" value={email}
            onChange={(e) => { setEmail(e.target.value); setErr(null); }} placeholder="you@company.com" spellCheck={false}
            aria-invalid={!!err} aria-describedby={err ? 'gate-err' : undefined} autoFocus />
        </div>
        {err && <p id="gate-err" role="alert" className="gate-msg gate-err">{err}</p>}
        <button type="submit" className="btn gate-submit" disabled={busy || !value} aria-busy={busy}>
          {busy ? 'Sending…' : 'Email me a code'}
        </button>
        <div className="gate-alt">
          <button type="button" className="gate-link" onClick={onDone}>I have my code</button>
        </div>
      </form>
    </>
  );
}
