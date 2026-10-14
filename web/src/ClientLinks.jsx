import { useEffect, useRef, useState } from 'react';
import { dateLong } from './model.js';
import { Icon, Presence } from './ui.jsx';
import { useLive } from './api.js';

const DAY = 24 * 60 * 60 * 1000;
const VALID_FOR = [7, 14, 30, 60, 90];
const ORDER = { active: 0, expired: 1, revoked: 2 };

// Status as the admin needs to read it: a link inside its last week is flagged early.
function standing(l, now = Date.now()) {
  if (l.status === 'revoked') return { tone: 'off', label: 'Revoked', meta: `Revoked ${dateLong(l.revokedAt)}` };
  if (l.status === 'expired') return { tone: 'bad', label: 'Expired', meta: `Expired ${dateLong(l.expiresAt)}` };
  const left = Math.ceil((Date.parse(l.expiresAt) - now) / DAY);
  if (left <= 7) return { tone: 'warn', label: left <= 1 ? 'Expires today' : `Expires in ${left} days`, meta: `Expires ${dateLong(l.expiresAt)}` };
  return { tone: 'ok', label: 'Active', meta: `Expires ${dateLong(l.expiresAt)}` };
}
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/* Hallmark · component: dialog (client access manager) · genre: modern-minimal · theme: project tokens
 * states: default · hover · focus · active · disabled · loading (aria-busy) · error (footer notice) · success (footer notice, Copied)
 * pre-emit critique: P4 H5 E4 S4 R4 V4
 */
// One link and code per client. Opened from the admin header, so codes are not on
// screen while the workspace is shared.
export function ClientLinks({ links, act, onClose }) {
  const ref = useRef();
  const live = useLive();
  const [name, setName] = useState('');
  const [days, setDays] = useState(30);
  const [tried, setTried] = useState(false);
  const [copied, setCopied] = useState(null);
  const [editing, setEditing] = useState(null);
  const [until, setUntil] = useState('');
  const [confirm, setConfirm] = useState(null);
  const [fresh, setFresh] = useState(null);
  // The page toast sits under the modal's top layer, so the sheet reports in its own footer.
  const [notice, setNotice] = useState(null);
  useEffect(() => { ref.current?.showModal(); }, []);

  const sorted = [...links].sort((a, b) => ORDER[a.status] - ORDER[b.status] || b.id - a.id);
  const urlOf = (l) => `${window.location.origin}/c/${l.token}`;
  const run = (req, ok, after) => {
    setNotice(null);
    act.mutate(req, {
      onSuccess: (snap) => { setNotice({ tone: 'ok', text: typeof ok === 'function' ? ok(snap) : ok }); after?.(snap); },
      onError: (e) => setNotice({ tone: 'err', text: e.message })
    });
  };
  const copy = async (l, what) => {
    try {
      await navigator.clipboard.writeText(what === 'link' ? urlOf(l) : l.code);
      setCopied(`${l.id}:${what}`);
      setNotice(null);
    } catch {
      setNotice({ tone: 'err', text: 'Copy failed. Select the text and copy it by hand.' });
    }
  };
  const create = (e) => {
    e.preventDefault();
    setTried(true);
    if (!name.trim()) return;
    run({ path: '/links', body: { label: name.trim(), days } }, `Link created for ${name.trim()}. Copy the link and the code below.`, (snap) => {
      setFresh(snap.links[0]?.id);
      setName('');
      setTried(false);
    });
  };
  const extend = (l, body) => run({ path: `/links/${l.id}/expiry`, body },
    (snap) => `${l.label} now expires ${dateLong(snap.links.find((x) => x.id === l.id)?.expiresAt)}.`,
    () => setEditing(null));
  const busy = act.isPending;

  return (
    <dialog ref={ref} className="dialog sheet share-sheet cl-sheet" onClose={onClose} aria-labelledby="cl-title" aria-describedby="cl-sub">
      <div className="sheet-form">
        <header className="sheet-head">
          <div style={{ minWidth: 0 }}>
            <h2 id="cl-title" className="sheet-title">Client access</h2>
            <p id="cl-sub" className="sheet-sub">Each client gets a link and a 6-digit code. Send the code separately, for example by phone or SMS.</p>
          </div>
          <button type="button" className="icon-btn" onClick={() => ref.current.close()} aria-label="Close">{Icon.close(18)}</button>
        </header>

        <div className="sheet-body cl-body">
          <form className="cl-new" onSubmit={create} noValidate>
            <div className="cl-new-name">
              <label className="label" htmlFor="cl-name">Client name</label>
              <input id="cl-name" className="field" value={name} onChange={(e) => setName(e.target.value)} maxLength={80}
                placeholder="For example, Kabras operations" aria-invalid={tried && !name.trim()} />
            </div>
            <div className="cl-new-days">
              <label className="label" htmlFor="cl-days">Valid for</label>
              <select id="cl-days" className="field" value={days} onChange={(e) => setDays(Number(e.target.value))}>
                {VALID_FOR.map((d) => <option key={d} value={d}>{d} days</option>)}
              </select>
            </div>
            <button type="submit" className="btn btn-p cl-new-go" disabled={busy} aria-busy={busy}>{Icon.plus()}Create link</button>
            {tried && !name.trim() && <p role="alert" className="field-err cl-new-err">Name the client this link is for.</p>}
          </form>

          {sorted.length === 0 && <p className="cl-empty">No client links yet. Create one above.</p>}
          <ul className="cl-list">
            {sorted.map((l) => {
              const st = standing(l);
              const off = l.status === 'revoked';
              const asking = confirm?.id === l.id ? confirm.what : null;
              return (
                <li key={l.id} className={`cl-row${fresh === l.id ? ' is-fresh' : ''}${off ? ' is-off' : ''}`}>
                  <div className="cl-head">
                    <h3 className="cl-name">{l.label}</h3>
                    <span className={`cl-state cl-${st.tone}`}>{st.label}</span>
                  </div>
                  <p className="cl-meta">
                    {!off && <Presence state={live.presence.clients[l.id]} lastSeen={l.lastUsedAt} />}
                    <span>{st.meta}{!l.lastUsedAt && ' · Not used yet'}</span>
                  </p>

                  {!off && (
                    <div className="cl-creds">
                      <div className="cl-cred cl-cred-link">
                        <input className="link-url" readOnly aria-label={`${l.label} link`} value={urlOf(l)} onFocus={(e) => e.target.select()} />
                        <button type="button" className="btn btn-s" data-state={copied === `${l.id}:link` ? 'success' : undefined} onClick={() => copy(l, 'link')}>
                          {copied === `${l.id}:link` ? Icon.check(16) : Icon.copy(16)}{copied === `${l.id}:link` ? 'Copied' : 'Copy link'}
                        </button>
                      </div>
                      <div className="cl-cred">
                        <span className="cl-code num" aria-label={`Code ${l.code.split('').join(' ')}`}>{l.code}</span>
                        <button type="button" className="btn btn-s" data-state={copied === `${l.id}:code` ? 'success' : undefined} onClick={() => copy(l, 'code')}>
                          {copied === `${l.id}:code` ? Icon.check(16) : Icon.copy(16)}{copied === `${l.id}:code` ? 'Copied' : 'Copy code'}
                        </button>
                      </div>
                    </div>
                  )}

                  {asking ? (
                    <div className="share-confirm" role="alert">
                      <p>{asking === 'revoke'
                        ? `${l.label} is signed out straight away and the link stops working until you reactivate it.`
                        : `${l.label} is signed out and the current code stops working. Send them the new code.`}</p>
                      <div className="share-confirm-actions">
                        <button type="button" className="btn btn-s" onClick={() => setConfirm(null)} disabled={busy}>Keep it</button>
                        <button type="button" className="btn btn-dark" disabled={busy} aria-busy={busy}
                          onClick={() => run(
                            { path: `/links/${l.id}/${asking === 'revoke' ? 'revoke' : 'code'}` },
                            asking === 'revoke' ? `${l.label}'s link is revoked.` : `New code issued for ${l.label}.`,
                            () => setConfirm(null)
                          )}>
                          {asking === 'revoke' ? 'Revoke link' : 'Issue new code'}
                        </button>
                      </div>
                    </div>
                  ) : editing === l.id ? (
                    <div className="cl-extend">
                      <button type="button" className="btn btn-s" disabled={busy} onClick={() => extend(l, { days: 30 })}>Add 30 days</button>
                      <label className="cl-until">
                        <span className="sr-only">Expires on</span>
                        <input type="date" className="field" value={until} min={isoDay(Date.now() + DAY)} onChange={(e) => setUntil(e.target.value)} />
                      </label>
                      <button type="button" className="btn btn-p" disabled={busy || !until} onClick={() => extend(l, { until })}>Set date</button>
                      <button type="button" className="btn-link" onClick={() => setEditing(null)}>Cancel</button>
                    </div>
                  ) : (
                    <div className="cl-actions">
                      {off ? (
                        <button type="button" className="btn btn-s" disabled={busy}
                          onClick={() => run({ path: `/links/${l.id}/reactivate` }, `${l.label}'s link works again.`)}>Reactivate</button>
                      ) : (
                        <>
                          <button type="button" className="btn btn-s" disabled={busy}
                            onClick={() => { setEditing(l.id); setUntil(isoDay(Math.max(Date.now(), Date.parse(l.expiresAt)) + 30 * DAY)); setConfirm(null); }}>
                            {l.status === 'expired' ? 'Renew' : 'Extend'}
                          </button>
                          <button type="button" className="btn-link" onClick={() => { setConfirm({ id: l.id, what: 'code' }); setEditing(null); }}>New code</button>
                          <button type="button" className="btn-link cl-revoke" onClick={() => { setConfirm({ id: l.id, what: 'revoke' }); setEditing(null); }}>Revoke</button>
                        </>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          <p className="sr-only" aria-live="polite">{copied ? 'Copied.' : ''}</p>
        </div>

        <footer className="sheet-foot share-foot">
          <p className={`share-notice${notice ? ` is-${notice.tone}` : ''}`} role="status">{notice?.text}</p>
          <button type="button" className="btn btn-s" onClick={() => ref.current.close()}>Done</button>
        </footer>
      </div>
    </dialog>
  );
}
