import { useEffect, useRef, useState } from 'react';
import { Icon } from './ui.jsx';
import { resetTeamCode } from './api.js';

const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

// Reset the SAS team's own sign-in code. The server emails the new code first and only
// then switches to it, so a failed email leaves the old code working.
export function TeamCode({ canSend, onClose }) {
  const ref = useRef();
  // Starts empty and clears once the code is sent.
  const [email, setEmail] = useState('');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(null);
  const [copied, setCopied] = useState(false);
  // showModal moves focus to the first button; put it in the address field instead.
  useEffect(() => { ref.current?.showModal(); ref.current?.querySelector('input')?.focus(); }, []);

  const value = email.trim();
  const invalid = !value ? 'Enter the email address to send the new code to.' : !EMAIL.test(value) ? `Check ${value}.` : null;
  const submit = async (e) => {
    e.preventDefault();
    setTried(true);
    if (invalid || busy) return;
    setBusy(true);
    setError(null);
    try {
      setDone(await resetTeamCode(value));
      setEmail('');
      setTried(false);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(done.code); setCopied(true); } catch { /* select by hand */ }
  };

  return (
    <dialog ref={ref} className="dialog sheet" onClose={onClose} aria-labelledby="tc-title">
      <form className="sheet-form" onSubmit={submit} noValidate>
        <header className="sheet-head">
          <div style={{ minWidth: 0 }}>
            <h2 id="tc-title" className="sheet-title">Team code</h2>
            <p className="sheet-sub">The code the SAS team signs in with.</p>
          </div>
          <button type="button" className="icon-btn" onClick={() => ref.current.close()} aria-label="Close">{Icon.close(18)}</button>
        </header>

        <div className="sheet-body">
          {done ? (
            <div className="tc-done" role="status">
              <p className="tc-ok">{Icon.check(16)} New code emailed to {done.sent}</p>
              <div className="tc-code-row">
                <span className="tc-code num" aria-label={`New code ${done.code.split('').join(' ')}`}>{done.code}</span>
                <button type="button" className="btn btn-s" onClick={copy}>{copied ? Icon.check(16) : Icon.copy(16)}{copied ? 'Copied' : 'Copy'}</button>
              </div>
              <p className="small muted">The old code no longer works. Anyone else signed in to the team view has been signed out; you stay signed in.</p>
            </div>
          ) : !canSend ? (
            <p className="hint-warn">Email is not set up on this server, so the code cannot be reset here.</p>
          ) : (
            <>
              <p className="small muted tc-lead">You get a new code by email. The old code stops working, and everyone else signed in to the team view is signed out.</p>
              <div>
                <label className="label" htmlFor="tc-email">Send the new code to</label>
                <input id="tc-email" type="email" className="field" value={email} autoFocus autoComplete="email"
                  placeholder="you@company.com" aria-invalid={tried && !!invalid} onChange={(e) => { setEmail(e.target.value); setError(null); }} />
                {tried && invalid && <p role="alert" className="field-err">{invalid}</p>}
              </div>
              {error && <p role="alert" className="field-err">{error}</p>}
            </>
          )}
        </div>

        <footer className="sheet-foot">
          {done || !canSend ? (
            <button type="button" className="btn btn-p" onClick={() => ref.current.close()}>Done</button>
          ) : (
            <>
              <button type="button" className="btn btn-s" onClick={() => ref.current.close()}>Cancel</button>
              <button type="submit" className="btn btn-p" disabled={busy} aria-busy={busy}>{Icon.lock(14)}{busy ? 'Sending…' : 'Reset and email me'}</button>
            </>
          )}
        </footer>
      </form>
    </dialog>
  );
}
