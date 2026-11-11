import { useEffect, useRef, useState } from 'react';
import { dateLong, when } from './model';
import { Icon, Presence } from './ui';
import { useLive } from './api';
import { ShareByEmail, accessMessage } from './ShareByEmail';
import type { FormEvent } from 'react';
import type { Action, ActionRequest } from './api';
import type { ClientLink, ClientPerson, LinkStatus, PresenceState, Snapshot } from '../../shared/api';

const DAY = 24 * 60 * 60 * 1000;
const VALID_FOR = [7, 14, 30, 60, 90];
const ORDER: Record<LinkStatus, number> = { active: 0, expired: 1, revoked: 2 };

// Status as the admin needs to read it: a link inside its last week is flagged early.
type Tone = 'off' | 'bad' | 'warn' | 'ok';
function standing(l: ClientLink, now = Date.now()): { tone: Tone; label: string; meta: string } {
  if (l.status === 'revoked') return { tone: 'off', label: 'Revoked', meta: `Revoked ${dateLong(l.revokedAt)}` };
  if (l.status === 'expired') return { tone: 'bad', label: 'Expired', meta: `Expired ${dateLong(l.expiresAt)}` };
  const left = Math.ceil((Date.parse(l.expiresAt ?? '') - now) / DAY);
  if (left <= 7) return { tone: 'warn', label: left <= 1 ? 'Expires today' : `${left} days left`, meta: `Expires ${dateLong(l.expiresAt)}` };
  return { tone: 'ok', label: 'Active', meta: `Expires ${dateLong(l.expiresAt)}` };
}
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

// The views a long list needs: everyone, who is here now, what needs renewing, what has ended.
type ViewId = 'all' | 'online' | 'expiring' | 'ended';
const VIEWS: { id: ViewId; label: string; test: (l: ClientLink, presence?: PresenceState) => boolean }[] = [
  { id: 'all', label: 'All', test: () => true },
  { id: 'online', label: 'Online', test: (l, p) => l.status !== 'revoked' && (p === 'online' || p === 'away') },
  { id: 'expiring', label: 'Expiring', test: (l) => standing(l).tone === 'warn' },
  { id: 'ended', label: 'Ended', test: (l) => l.status !== 'active' }
];

/* Hallmark · component: dialog (client access register) · genre: modern-minimal · theme: project tokens
 * states: default · hover · focus · active · disabled · loading (aria-busy) · error (footer notice) · success (Copied, footer notice)
 * scale: one line per client, details open in place; search + views with counts; create form on demand
 * pre-emit critique: P5 H5 E4 S5 R5 V4
 */
// One link and code per client. Opened from the admin header, so codes are not on
// screen while the workspace is shared. Built for dozens of clients: each one is a
// single line until opened.
interface ClientLinksProps {
  links: ClientLink[];
  // Whether this server can send email.
  mail: boolean;
  act: Action;
  onClose: () => void;
}

export function ClientLinks({ links, mail, act, onClose }: ClientLinksProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const live = useLive();
  const [q, setQ] = useState('');
  const [view, setView] = useState<ViewId>('all');
  const [adding, setAdding] = useState(links.length === 0);
  const [open, setOpen] = useState<number | null>(null);
  const [name, setName] = useState('');
  const [days, setDays] = useState(30);
  const [tried, setTried] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [until, setUntil] = useState('');
  const [confirm, setConfirm] = useState<{ id: number; what: 'code' | 'revoke' } | null>(null);
  // A person's new code or removal waits for a second click on the same row.
  const [personAsk, setPersonAsk] = useState<{ id: number; what: 'code' | 'remove' } | null>(null);
  const [fresh, setFresh] = useState<number | null>(null);
  // The page toast sits under the modal's top layer, so the sheet reports in its own footer.
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [sharing, setSharing] = useState<{ link: ClientLink; copied: boolean } | null>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  useEffect(() => {
    if (!copied) return undefined;
    const t = setTimeout(() => setCopied(null), 1600);
    return () => clearTimeout(t);
  }, [copied]);

  const presence = (l: ClientLink) => live.presence.clients[l.id];
  const needle = q.trim().toLowerCase();
  const digits = needle.replace(/\D/g, '');
  const matches = (l: ClientLink) => !needle || l.label.toLowerCase().includes(needle)
    || l.people.some((p) => p.email.includes(needle) || (digits.length >= 3 && p.code.replace(/\D/g, '').includes(digits)))
    || (digits.length >= 3 && l.code.replace(/\D/g, '').includes(digits));
  const found = links.filter(matches);
  const counts = Object.fromEntries(VIEWS.map((v) => [v.id, found.filter((l) => v.test(l, presence(l))).length]));
  const active = VIEWS.find((v) => v.id === view)!;
  // A new link stays on top; then current before ended, by name, so a client is easy to find.
  const shown = found
    .filter((l) => active.test(l, presence(l)))
    .sort((a, b) => Number(b.id === fresh) - Number(a.id === fresh) || ORDER[a.status] - ORDER[b.status] || a.label.localeCompare(b.label));

  // Clients sign in at the main address, on the Client tab, with their own code.
  const clientUrl = window.location.origin;
  const run = (req: ActionRequest, ok: string | ((snap: Snapshot) => string), after?: (snap: Snapshot) => void) => {
    setNotice(null);
    act.mutate(req, {
      onSuccess: (snap) => { setNotice({ tone: 'ok', text: typeof ok === 'function' ? ok(snap) : ok }); after?.(snap); },
      onError: (e) => setNotice({ tone: 'err', text: e.message })
    });
  };
  const copy = async (l: ClientLink, what: 'link' | 'code') => {
    try {
      await navigator.clipboard.writeText(what === 'link' ? clientUrl : l.code);
      setCopied(`${l.id}:${what}`);
      setNotice(null);
    } catch {
      setNotice({ tone: 'err', text: 'Copy failed. Open the client and select the text by hand.' });
    }
  };
  const copyPerson = async (p: ClientPerson) => {
    try {
      await navigator.clipboard.writeText(p.code);
      setCopied(`p${p.id}`);
      setNotice(null);
    } catch {
      setNotice({ tone: 'err', text: 'Copy failed. Select the code by hand.' });
    }
  };
  const personAct = (l: ClientLink, p: ClientPerson, what: 'code' | 'remove') => run(
    { path: `/links/${l.id}/people/${p.id}/${what}` },
    what === 'code' ? (mail ? `New code emailed to ${p.email}.` : `New code made for ${p.email}. Copy it and send it to them.`) : `${p.email} no longer has access.`,
    () => setPersonAsk(null)
  );
  // Share: the whole message (link and code) goes on the clipboard, then the email sheet opens.
  const share = async (l: ClientLink) => {
    let ok = true;
    try { await navigator.clipboard.writeText(accessMessage(l, clientUrl).body); } catch { ok = false; }
    setNotice(null);
    setSharing({ link: l, copied: ok });
  };
  const create = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (!name.trim()) return;
    const label = name.trim();
    run({ path: '/links', body: { label, days } }, `Link created for ${label}. Copy the link and the code below.`, (snap) => {
      const id = snap.links?.[0]?.id ?? null;
      setFresh(id);
      setOpen(id);
      setName('');
      setTried(false);
      setAdding(false);
      setQ('');
      setView('all');
    });
  };
  const extend = (l: ClientLink, body: { days: number } | { until: string }) => run({ path: `/links/${l.id}/expiry`, body },
    (snap) => `${l.label} now expires ${dateLong(snap.links?.find((x) => x.id === l.id)?.expiresAt)}.`,
    () => setEditing(null));
  const toggle = (id: number) => { setOpen(open === id ? null : id); setEditing(null); setConfirm(null); };
  const busy = act.isPending;
  const onlineNow = links.filter((l) => VIEWS[1].test(l, presence(l))).length;

  return (
    <dialog ref={ref} className="dialog sheet share-sheet cl-sheet" onClose={onClose} aria-labelledby="cl-title" aria-describedby="cl-sub">
      <div className="sheet-form">
        <header className="sheet-head">
          <div style={{ minWidth: 0 }}>
            <h2 id="cl-title" className="sheet-title">Client access</h2>
            <p id="cl-sub" className="sheet-sub">
              {links.length} {links.length === 1 ? 'client' : 'clients'}
              {onlineNow > 0 && <> · <span className="cl-sub-on">{onlineNow} online now</span></>}
              {' · '}Share emails each person their own code.
            </p>
          </div>
          <button type="button" className="icon-btn" onClick={() => ref.current?.close()} aria-label="Close">{Icon.close(18)}</button>
        </header>

        <div className="cl-tools">
          <div className="cl-find">
            <label className="cl-search">
              <span className="cl-search-icon">{Icon.search(16)}</span>
              <span className="sr-only">Find a client</span>
              <input ref={searchRef} type="search" className="field" value={q} onChange={(e) => setQ(e.target.value)}
                placeholder="Find by name or code" autoComplete="off" spellCheck={false}
                onKeyDown={(e) => { if (e.key === 'Escape' && q) { e.preventDefault(); setQ(''); } }} />
            </label>
            <button type="button" className={`btn ${adding ? 'btn-s' : 'btn-p'} cl-add`} aria-expanded={adding} aria-controls="cl-new"
              onClick={() => { setAdding(!adding); setTried(false); }}>
              {adding ? Icon.close(16) : Icon.plus()}<span>{adding ? 'Cancel' : 'New link'}</span>
            </button>
          </div>

          {adding && (
            <form id="cl-new" className="cl-new" onSubmit={create} noValidate>
              <div className="cl-new-name">
                <label className="label" htmlFor="cl-name">Client name</label>
                <input id="cl-name" className="field" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus
                  placeholder="For example, Kabras operations" aria-invalid={tried && !name.trim()} />
              </div>
              <div className="cl-new-days">
                <label className="label" htmlFor="cl-days">Valid for</label>
                <select id="cl-days" className="field" value={days} onChange={(e) => setDays(Number(e.target.value))}>
                  {VALID_FOR.map((d) => <option key={d} value={d}>{d} days</option>)}
                </select>
              </div>
              <button type="submit" className="btn btn-p cl-new-go" disabled={busy} aria-busy={busy}>{busy ? 'Creating…' : 'Create link'}</button>
              {tried && !name.trim() && <p role="alert" className="field-err cl-new-err">Name the client this link is for.</p>}
            </form>
          )}

          {links.length > 0 && (
            <div className="cl-views" role="group" aria-label="Show">
              {VIEWS.map((v) => (
                <button key={v.id} type="button" className="cl-view" aria-pressed={view === v.id} onClick={() => setView(v.id)}>
                  {v.id === 'online' && <span className="cl-view-dot" aria-hidden="true" />}
                  {v.label}<span className="cl-view-n">{counts[v.id]}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="sheet-body cl-body">
          {links.length === 0 ? (
            <p className="cl-empty">No client links yet. Name the first client above to create one.</p>
          ) : shown.length === 0 ? (
            <div className="cl-empty">
              <p>{needle ? `No ${view === 'all' ? '' : `${active.label.toLowerCase()} `}clients match “${q.trim()}”.` : `No ${active.label.toLowerCase()} clients.`}</p>
              <button type="button" className="btn-link" onClick={() => { setQ(''); setView('all'); searchRef.current?.focus(); }}>Show all clients</button>
            </div>
          ) : (
            <ul className="cl-list">
              {shown.map((l) => {
                const st = standing(l);
                const off = l.status === 'revoked';
                const isOpen = open === l.id;
                const asking = confirm?.id === l.id ? confirm.what : null;
                const done = (what: 'link' | 'code') => copied === `${l.id}:${what}`;
                return (
                  <li key={l.id} className={`cl-row${isOpen ? ' is-open' : ''}${fresh === l.id ? ' is-fresh' : ''}${off ? ' is-off' : ''}`}>
                    <div className="cl-line">
                      <button type="button" className="cl-toggle" aria-expanded={isOpen} aria-controls={`cl-d-${l.id}`} onClick={() => toggle(l.id)}>
                        <span className="cl-chev" aria-hidden="true">{Icon.chevronDown(16)}</span>
                        <span className="cl-who">
                          <span className="cl-name" title={l.label}>{l.label}</span>
                          <span className="cl-meta">
                            {off ? st.meta : <Presence state={presence(l)} lastSeen={l.lastUsedAt} />}
                          </span>
                        </span>
                        {st.tone !== 'ok' && <span className={`cl-state cl-${st.tone}`}>{st.label}</span>}
                      </button>
                      {!off && (
                        <span className="cl-quick">
                          <span className="cl-code-sm num" aria-hidden="true">{l.code}</span>
                          <button type="button" className="cl-q" data-state={done('code') ? 'success' : undefined} onClick={() => copy(l, 'code')}
                            aria-label={`Copy ${l.label}'s code`} title="Copy code">{done('code') ? Icon.check(16) : Icon.copy(16)}</button>
                          <button type="button" className="cl-q" data-state={done('link') ? 'success' : undefined} onClick={() => copy(l, 'link')}
                            aria-label={`Copy ${l.label}'s link`} title="Copy link">{done('link') ? Icon.check(16) : Icon.link(16)}</button>
                          <button type="button" className="cl-q" onClick={() => share(l)} aria-haspopup="dialog"
                            aria-label={`Share ${l.label}'s link and code`} title="Share link and code">{Icon.share(16)}</button>
                        </span>
                      )}
                    </div>

                    {isOpen && (
                      <div className="cl-detail" id={`cl-d-${l.id}`}>
                        <p className="cl-detail-meta">{st.meta}{!off && !l.lastUsedAt && ' · Not used yet'}</p>
                        <div className="cl-people">
                          <p className="cl-people-head">People · {l.people.length}</p>
                          {l.people.length === 0 ? (
                            <p className="cl-people-empty">No one yet. Share by email and each person gets their own code.</p>
                          ) : (
                            <ul className="cl-people-list">
                              {l.people.map((p) => {
                                const ask = personAsk?.id === p.id ? personAsk.what : null;
                                return (
                                  <li key={p.id} className="cl-person">
                                    <span className="cl-person-who">
                                      <span className="cl-person-email" title={p.email}>{p.email}</span>
                                      <span className="cl-person-meta">{p.lastUsedAt ? `Signed in ${when(p.lastUsedAt)}` : 'Not signed in yet'}</span>
                                    </span>
                                    {ask ? (
                                      <span className="cl-person-ask" role="alert">
                                        <span>{ask === 'remove' ? 'Remove and sign out?' : 'New code and sign out?'}</span>
                                        <button type="button" className="btn btn-dark" disabled={busy} aria-busy={busy} onClick={() => personAct(l, p, ask)}>
                                          {ask === 'remove' ? 'Remove' : 'New code'}
                                        </button>
                                        <button type="button" className="btn-link" onClick={() => setPersonAsk(null)}>Keep</button>
                                      </span>
                                    ) : (
                                      <span className="cl-person-tools">
                                        {!off && <span className="cl-code-sm num">{p.code}</span>}
                                        {!off && (
                                          <button type="button" className="cl-q" data-state={copied === `p${p.id}` ? 'success' : undefined} onClick={() => copyPerson(p)}
                                            aria-label={`Copy ${p.email}'s code`} title="Copy code">{copied === `p${p.id}` ? Icon.check(16) : Icon.copy(16)}</button>
                                        )}
                                        <label className="mail-toggle" title="Emails when a shipment is added, moves to a new stage or finishes">
                                          <input type="checkbox" checked={p.notify} disabled={busy}
                                            onChange={() => run({ path: `/links/${l.id}/people/${p.id}/notify`, body: { on: !p.notify } },
                                              p.notify ? `${p.email} will no longer get update emails.` : `${p.email} will get update emails.`)} />
                                          Updates
                                        </label>
                                        {!off && <button type="button" className="btn-link" onClick={() => setPersonAsk({ id: p.id, what: 'code' })}>New code</button>}
                                        <button type="button" className="btn-link cl-revoke" onClick={() => setPersonAsk({ id: p.id, what: 'remove' })}>Remove</button>
                                      </span>
                                    )}
                                  </li>
                                );
                              })}
                            </ul>
                          )}
                        </div>
                        {!off && (
                          <div className="cl-creds">
                            <div className="cl-cred cl-cred-link">
                              <input className="link-url" readOnly aria-label="Sign-in address" value={clientUrl} onFocus={(e) => e.target.select()} />
                              <button type="button" className="btn btn-s" data-state={done('link') ? 'success' : undefined} onClick={() => copy(l, 'link')}>
                                {done('link') ? Icon.check(16) : Icon.copy(16)}{done('link') ? 'Copied' : 'Copy link'}
                              </button>
                            </div>
                            <div className="cl-cred">
                              <span className="cl-code num" title="Shared code: works for anyone at this client" aria-label={`Shared code ${l.code.split('').join(' ')}`}>{l.code}</span>
                              <button type="button" className="btn btn-s" data-state={done('code') ? 'success' : undefined} onClick={() => copy(l, 'code')}>
                                {done('code') ? Icon.check(16) : Icon.copy(16)}{done('code') ? 'Copied' : 'Copy code'}
                              </button>
                            </div>
                          </div>
                        )}

                        {asking ? (
                          <div className="share-confirm" role="alert">
                            <p>{asking === 'revoke'
                              ? `${l.label} is signed out straight away and the link stops working until you reactivate it.`
                              : `Whoever signed in with ${l.label}'s shared code is signed out, and that code stops working. People with their own codes stay signed in.`}</p>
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
                                <button type="button" className="btn btn-p" onClick={() => share(l)} aria-haspopup="dialog">{Icon.share(16)}Share</button>
                                <button type="button" className="btn btn-s" disabled={busy}
                                  onClick={() => { setEditing(l.id); setUntil(isoDay(Math.max(Date.now(), Date.parse(l.expiresAt ?? '') || 0) + 30 * DAY)); setConfirm(null); }}>
                                  {l.status === 'expired' ? 'Renew' : 'Extend'}
                                </button>
                                <button type="button" className="btn-link" onClick={() => { setConfirm({ id: l.id, what: 'code' }); setEditing(null); }}>New shared code</button>
                                <button type="button" className="btn-link cl-revoke" onClick={() => { setConfirm({ id: l.id, what: 'revoke' }); setEditing(null); }}>Revoke</button>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          <p className="sr-only" aria-live="polite">{copied ? 'Copied.' : ''}</p>
        </div>

        <footer className="sheet-foot share-foot">
          <p className={`share-notice${notice ? ` is-${notice.tone}` : ''}`} role="status">{notice?.text}</p>
          <button type="button" className="btn btn-s" onClick={() => ref.current?.close()}>Done</button>
        </footer>
      </div>
      {sharing && <ShareByEmail link={sharing.link} url={clientUrl} copied={sharing.copied} canSend={mail} onClose={() => setSharing(null)} />}
    </dialog>
  );
}
