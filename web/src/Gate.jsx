import { useState } from 'react';
import { login } from './api.js';
import { Icon } from './ui.jsx';

// Keeps only the six digits, so typing 123456 or pasting R-123456 both work.
const digitsOf = (raw) => raw.replace(/^\s*R\s*-?/i, '').replace(/\D/g, '').slice(0, 6);

const NOTICES = {
  expired: 'This link has expired. Ask the project team to extend it.',
  revoked: 'This link has been turned off. Ask the project team for a new one.',
  session: 'You were signed out. Enter your code to continue.',
  logout: 'You have signed out.'
};

/* Hallmark · component: form (access gate) · genre: modern-minimal · theme: project tokens
 * states: default · hover · focus · active · disabled (fewer than 6 digits) · loading (Checking…) · error (inline alert) · success (opens the review)
 * pre-emit critique: P4 H5 E4 S4 R5 V4
 */
// token: the client link this page was opened from, or null on the plain sign-in page.
export function Gate({ token, notice, onEnter }) {
  const [digits, setDigits] = useState('');
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);

  const submit = async (e) => {
    e.preventDefault();
    if (digits.length !== 6) return setErr('Enter all 6 digits.');
    setBusy(true);
    setErr(null);
    try {
      onEnter(await login(`R-${digits}`, token || undefined));
    } catch (x) {
      setBusy(false);
      setErr(x.message);
    }
  };

  return (
    <div className="gate">
      <main className="gate-card" aria-labelledby="gate-title">
        <header className="gate-brand">
          <img src="/logo.png" alt="" aria-hidden="true" />
          <span className="gate-brand-name">RAI Group</span>
          <span className="gate-brand-ctx">Project review</span>
        </header>

        <div className="gate-body">
          <h1 id="gate-title">Enter your access code</h1>
          <p className="gate-lede">{token
            ? 'Your project team sent it with this link. It opens your view of the project.'
            : 'Clients: open the link your project team sent you, then enter its code.'}</p>
          {notice && <p className="gate-notice" role="status">{NOTICES[notice]}</p>}

          <form className="gate-form" onSubmit={submit} noValidate>
            <label className="label" htmlFor="gate-code">Access code</label>
            <div className={err ? 'gate-field is-error' : 'gate-field'}>
              <span className="gate-prefix" aria-hidden="true">R-</span>
              <input
                id="gate-code"
                type={shown ? 'text' : 'password'}
                inputMode="numeric"
                autoComplete="one-time-code"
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
          </form>
        </div>

        <footer className="gate-card-foot">
          <span className="gate-lock" aria-hidden="true">{Icon.lock(14)}</span>
          <p>No code? Ask the project team that sent you the review.</p>
        </footer>
      </main>
      <p className="gate-legal"><span aria-label={`Copyright ${new Date().getFullYear()}`}>© {new Date().getFullYear()}</span></p>
    </div>
  );
}
