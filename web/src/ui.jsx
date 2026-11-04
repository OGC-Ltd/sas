import { useEffect, useRef, useState } from 'react';
import { useLogout, fileUrl } from './api.js';
import { plural, overview, siteStats, siteLogo, gaugeBand, GAUGE_BANDS, when, liveEvents, pad2 } from './model.js';

export const Icon = {
  lock: (s = 14) => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>
  ),
  check: (s = 16, color = 'currentColor') => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flex: '0 0 auto', marginTop: 1 }}><path d="M5 12l5 5L20 7" /></svg>
  ),
  close: (s = 20) => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12" /><path d="M18 6L6 18" /></svg>
  ),
  trash: (s = 16) => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 7h16" /><path d="M10 11v6M14 11v6" /><path d="M5 7l1 14h12l1-14M9 7V4h6v3" /></svg>
  ),
  chat: (s = 22) => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 12.5a7.5 7.5 0 0 1-11.1 6.6L4 20.5l1.4-4.6A7.5 7.5 0 1 1 20 12.5z" /></svg>
  ),
  send: (s = 18) => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h13" /><path d="M12 5l7 7-7 7" /></svg>
  ),
  search: (s = 16) => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4.2-4.2" /></svg>
  ),
  plus: (s = 16) => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14" /><path d="M5 12h14" /></svg>
  ),
  link: (s = 16) => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1" /><path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1" /></svg>
  ),
  logout: (s = 16) => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3" /><path d="M10 16l-4-4 4-4" /><path d="M6 12h10" /></svg>
  ),
  share: (s = 16) => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 15V4" /><path d="M8 8l4-4 4 4" /><path d="M5 12v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" /></svg>
  ),
  mail: (s = 16) => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 7l9 6 9-6" /></svg>
  ),
  copy: (s = 16) => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V6a2 2 0 0 1 2-2h9" /></svg>
  ),
  download: (s = 16) => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 4v11" /><path d="M8 11l4 4 4-4" /><path d="M5 19h14" /></svg>
  ),
  external: (s = 16) => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M14 4h6v6" /><path d="M20 4l-9 9" /><path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4" /></svg>
  ),
  eye: (s = 16) => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></svg>
  ),
  attach: (s = 16) => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 11.5l-8.1 8.1a5 5 0 0 1-7.1-7.1l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8" /></svg>
  ),
  chevronRight: (s = 16) => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="var(--muted)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
  ),
  chevronDown: (s = 16) => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
  ),
  chevronLeft: (s = 20) => (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6" /></svg>
  )
};

// Logo, a hairline, then the operator name over what this page is.
export function Brand({ context }) {
  return (
    <div className="brand">
      <img src="/logo.png" alt="RAI Group" />
      <span className="brand-rule" aria-hidden="true" />
      <div className="brand-text">
        <span className="brand-name">RAI Operations</span>
        <span className="brand-context">{context}</span>
      </div>
    </div>
  );
}

// Which view this session opened.
export function Access({ role }) {
  return (
    <span className="access" aria-label={`${role} view, signed in`}>
      <span className="access-role">
        <span className="access-icon" aria-hidden="true">{Icon.lock(12)}</span>
        <span aria-hidden="true">{role} view</span>
      </span>
      <span className="access-scope" aria-hidden="true">Signed in</span>
    </span>
  );
}

export function Header({ role, crumb }) {
  return (
    <header className="topbar">
      <div className="wrap topbar-inner">
        <Brand context={<>Project review{crumb && <span className="hide-sm"> · {crumb}</span>}</>} />
        <div className="topbar-actions"><Access role={role} /><LogoutButton /></div>
      </div>
    </header>
  );
}

// Sessions stay on until this is pressed.
export function LogoutButton() {
  const out = useLogout();
  return (
    <button type="button" className="btn logout-btn" onClick={() => out.mutate()} disabled={out.isPending} aria-busy={out.isPending} title="Log out">
      {Icon.logout(14)}<span>{out.isPending ? 'Logging out…' : 'Log out'}</span>
    </button>
  );
}

// Page foot: the view's guidance note first, then the ownership line. The year is read
// at render, so the copyright never goes stale.
export function Footer({ note, lock = false }) {
  const year = new Date().getFullYear();
  return (
    <footer className="footer">
      <div className="wrap footer-inner">
        {note && (
          <div className="footer-note">
            <p className="footer-guide">{lock && <span className="footer-lock">{Icon.lock(13)}</span>}{note}</p>
          </div>
        )}
        <div className="footer-mark">
          <img src="/logo.png" alt="" aria-hidden="true" />
          <p><span aria-label={`Copyright ${year}`}>© {year}</span> RAI Group</p>
        </div>
      </div>
    </footer>
  );
}

export const CHIP_CLIENT = {
  awaiting: ['Awaiting you', 'chip chip-awaiting'],
  approved: ['Approved', 'chip chip-approved'],
  changes: ['Changes requested', 'chip chip-changes'],
  rejected: ['Rejected', 'chip chip-rejected'],
  draft: ['Not submitted', 'chip-none']
};
export const CHIP_ADMIN = { ...CHIP_CLIENT, awaiting: ['Awaiting client', 'chip chip-awaiting'] };

// How a client decision reads in the conversation and the history.
export const DECIDED_AS = {
  approved: (v) => `Approved version ${v}`,
  changes: (v) => `Requested changes on version ${v}`,
  rejected: (v) => `Rejected version ${v}`
};

export function Chip({ status, map }) {
  const [label, cls] = map[status];
  return <span className={cls}>{label}</span>;
}

// Which site groups are folded in the item list. Each visit opens on the first site,
// with every other site folded.
export function useCollapsed(sites) {
  const [closed, setClosed] = useState(() => sites.slice(1));
  return {
    isOpen: (site) => !closed.includes(site),
    toggle: (site) => setClosed((c) => (c.includes(site) ? c.filter((x) => x !== site) : [...c, site])),
    expand: (sites) => setClosed((c) => c.filter((x) => !sites.includes(x))),
    collapse: (sites) => setClosed((c) => [...new Set([...c, ...sites])])
  };
}

// Folding header for a site group. The whole bar is the control; the chevron turns when open.
export function GroupHead({ site, open, onToggle, controls, className = 'group-head', children }) {
  return (
    <button type="button" className={className} aria-expanded={open} aria-controls={controls} onClick={() => onToggle(site)}>
      <span className="group-chevron" aria-hidden="true">{Icon.chevronDown(16)}</span>
      {children}
    </button>
  );
}

// "Collapse all" while any shown group is open, otherwise "Expand all". Hidden for a single group.
export function FoldAll({ sites, collapsed }) {
  if (sites.length < 2) return null;
  const anyOpen = sites.some(collapsed.isOpen);
  return (
    <button type="button" className="btn-link fold-all" onClick={() => (anyOpen ? collapsed.collapse(sites) : collapsed.expand(sites))}>
      {anyOpen ? 'Collapse all' : 'Expand all'}
    </button>
  );
}

// New messages since this viewer last opened the item.
export function Unread({ n }) {
  if (!n) return null;
  // A fixed disc, as in new-ui's counters: the type steps down with data-digits instead of the badge growing.
  return <span className="unread" data-digits={Math.min(String(n).length, 3)} aria-label={`${n} new ${n === 1 ? 'message' : 'messages'}`}>{n > 99 ? '99+' : n}</span>;
}

export function ItemRow({ it, showSite, current, onPick, chips }) {
  return (
    <button className="row" onClick={() => onPick(it.no)} aria-current={current}>
      <span className="mono num">{pad2(it.no)}</span>
      <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <span className="row-title">{it.title}<Unread n={(it.unread || 0) + (it.feedbackUnread || 0)} /></span>
        <span className="row-meta">{showSite ? `${it.site} · ${it.info}` : it.info}</span>
      </span>
      <span className="c-work">
        <span className="c-work-top"><span>{it.stage}</span><span className="num">{it.pct}%</span></span>
        <Bar pct={it.pct} />
      </span>
      <span className="c-rev"><Chip status={it.status} map={chips} /></span>
    </button>
  );
}

// Work-estimate bar. The fill takes the same progress-band colour as the site gauges.
export function Bar({ pct, className = 'bar', style }) {
  return <span className={className} style={style}><span style={{ width: `${pct}%`, background: gaugeBand(pct).color }} /></span>;
}

export function Ring({ pct, size, hole, color, children, label }) {
  return (
    <div
      className="ring"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      style={{ width: size, height: size, background: `conic-gradient(${color} 0 ${pct}%, var(--track) ${pct}% 100%)` }}
    >
      <div className="ring-hole" style={{ inset: hole }}>{children}</div>
    </div>
  );
}

export function Overview({ items, sites, labels, awaitNote, filter }) {
  const ov = overview(items, labels);
  const tiles = [
    { label: 'Tasks tracked', value: ov.total, note: `Across ${plural(sites.length, 'site')}` },
    { label: 'Complete', value: ov.complete, note: 'Work finished', dot: 'var(--st-complete)' },
    { label: 'Active', value: ov.active, note: ov.activeNote },
    { label: ov.awaitingLabel, value: ov.awaiting, note: awaitNote, dot: 'var(--st-awaiting)' }
  ];
  return (
    <section aria-labelledby="ov-title" style={{ paddingBottom: 36 }}>
      <h2 id="ov-title" className="section-title">Where every task stands</h2>
      <div className="ov">
        <div className="card ov-main">
          <Ring pct={ov.pct} size={116} hole={12} color="var(--accent)" label={`Overall work estimate ${ov.pct} percent`}>
            <span className="num" style={{ fontSize: 28, fontWeight: 600, letterSpacing: '-0.02em' }}>{ov.pct}%</span>
            <span className="small muted" style={{ marginTop: 3 }}>overall</span>
          </Ring>
          <div style={{ minWidth: 0, maxWidth: 220 }}>
            <div style={{ fontSize: 15, fontWeight: 600 }}>Overall work</div>
            <p className="ink2" style={{ marginTop: 4, fontSize: 13 }}>Average work estimate across {plural(ov.total, 'task')} at {plural(sites.length, 'site')}.</p>
          </div>
        </div>
        {tiles.map((t) => (
          <div key={t.label} className="card tile">
            <div className="tile-label">{t.dot && <span className="dot" aria-hidden="true" style={{ background: t.dot }} />}<span>{t.label}</span></div>
            <div className="tile-value num">{t.value}</div>
            <div className="small muted">{t.note}</div>
          </div>
        ))}
      </div>
      <div className="card status-card">
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: 13 }}>
          <span style={{ fontWeight: 500 }}>Work status</span><span className="num muted">{plural(ov.total, 'task')}</span>
        </div>
        <div className="stack" role="img" aria-label={'Work status: ' + ov.segs.map((s) => `${s.label} ${s.count}`).join(', ')}>
          {ov.segs.map((s) => <span key={s.key} title={`${s.label}: ${s.count} of ${ov.total}`} style={{ flex: `${s.count} 1 0`, background: s.color }} />)}
        </div>
        <ul className="legend">
          {ov.segs.map((s) => (
            <li key={s.key}><span className="dot" aria-hidden="true" style={{ background: s.color }} />{s.label} <b className="num">{s.count}</b></li>
          ))}
        </ul>
      </div>
      <div className="sites-head">
        <h3 style={{ fontSize: 15, fontWeight: 600 }}>By site</h3>
        <span className="small muted">Select one or more sites to filter the items below</span>
        <button className="filter-all btn-s" aria-pressed={filter.all} onClick={filter.clear}>All sites</button>
      </div>
      <div className="sites">
        {siteStats(items, sites).map((c) => {
          const on = filter.has(c.site);
          return (
            <button
              key={c.site}
              className="sitecard"
              aria-pressed={on}
              aria-label={`${c.site}, ${c.pct} percent average, ${c.done} of ${c.total} complete${on ? '. Selected' : ''}`}
              onClick={() => filter.toggle(c.site)}
            >
              <span className="sitecard-check" aria-hidden="true">{on && Icon.check(12)}</span>
              <Ring pct={c.pct} size={88} hole={10} color={gaugeBand(c.pct).color}>
                <span className="num" style={{ fontSize: 22, fontWeight: 600, letterSpacing: '-0.02em' }}>{c.pct}%</span>
              </Ring>
              <SiteName site={c.site} style={{ marginTop: 8, fontSize: 15 }} />
              <span className="num small muted">{c.done} of {c.total} complete</span>
            </button>
          );
        })}
      </div>
      <GaugeLegend />
    </section>
  );
}

// Key for the site gauge colours; reading the percentage alone still works without it.
export function GaugeLegend() {
  return (
    <ul className="gauge-legend" aria-label="Site gauge colours">
      {[...GAUGE_BANDS].reverse().map((b) => (
        <li key={b.min}><span className="dot" aria-hidden="true" style={{ background: b.color }} />{b.label}</li>
      ))}
    </ul>
  );
}

// Site name with its organisation logo; the logo is decorative because the name is right beside it.
export function SiteName({ site, style }) {
  const logo = siteLogo(site);
  return (
    <span className="site-name" style={style}>
      {logo && <img className="site-logo" src={logo} alt="" aria-hidden="true" />}
      {site}
    </span>
  );
}

export function SiteFilterPill({ filter }) {
  if (filter.all) return null;
  return (
    <button className="filter-pill btn-s" onClick={filter.clear} aria-label={`Clear site filter: ${filter.sel.join(', ')}`}>
      {filter.label}{Icon.close(14)}
    </button>
  );
}

// perspective: 'client' shows the client as "You"; 'admin' shows the team as "You".
// The team can narrow to one client's thread (`thread` = link id); broadcasts show in
// every thread. Another client's decision never appears here, only in History.
// Only the latest `recent` messages show at first; older ones fold behind one control,
// so a long conversation does not push the comment box off the card.
export const initialsOf = (label) => (label || 'C').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
export function Thread({ item, perspective, thread = 'all', typing = [], recent = 3 }) {
  const all = liveEvents(item).filter((e) => (e.kind === 'comment' || e.kind === 'decision') && !e.other
    && (thread === 'all' || e.thread === thread || e.thread === null));
  const [full, setFull] = useState(false);
  const hidden = full ? 0 : Math.max(0, all.length - recent);
  const msgs = all.slice(hidden);
  const now = Date.now();
  return (
    <>
      {all.length === 0 && typing.length === 0 && <p className="muted" style={{ marginTop: 12, fontSize: 13 }}>No comments yet.</p>}
      {hidden > 0 && (
        <button type="button" className="thread-more" onClick={() => setFull(true)}>
          <span aria-hidden="true" className="thread-more-chev">{Icon.chevronDown(14)}</span>Show {hidden} earlier {hidden === 1 ? 'message' : 'messages'}
        </button>
      )}
      <ol className="thread">
        {msgs.map((m) => {
          const mine = (perspective === 'client') === (m.author === 'client');
          const clientName = perspective === 'admin' ? m.threadLabel || 'Client' : 'Client';
          const who = mine ? 'You' : m.author === 'client' ? clientName : 'Project team';
          const initials = mine ? 'Y' : m.author === 'client' ? initialsOf(clientName) : 'PT';
          const av = mine ? 'av-you' : m.author === 'client' ? 'av-client' : 'av-team';
          // Who a team message reached: the team sees it on every reply, a client only on broadcasts.
          const to = m.author !== 'team' ? null
            : perspective === 'admin' ? (m.thread ? `to ${m.threadLabel}` : 'to all clients')
            : m.broadcast ? 'to all clients' : null;
          const tag = m.kind === 'decision'
            ? DECIDED_AS[m.decision](m.version)
            : null;
          const body = m.text || (m.decision === 'approved' ? 'Approved as submitted.' : '');
          return (
            <li key={m.id}>
              <span className={`avatar ${av}`} aria-hidden="true">{initials}</span>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
                  <span style={{ fontWeight: 500, fontSize: 13 }}>{who}</span>
                  {to && <span className="msg-to">{to}</span>}
                  <span className="small muted">{when(m.at, now)}</span>
                </div>
                {tag && <div className={`msg-tag${m.decision === 'rejected' ? ' is-rejected' : ''}`} style={{ color: m.decision === 'approved' ? 'var(--accent)' : 'var(--chg-fg)' }}>{tag}</div>}
                {body && <p className="msg-text">{body}</p>}
              </div>
            </li>
          );
        })}
        {typing.map((t) => <TypingRow key={t.key} {...t} />)}
      </ol>
    </>
  );
}

// iMessage-style "is typing" bubble, shown at the foot of the thread.
export function TypingRow({ who, initials, av }) {
  return (
    <li className="typing-row" role="status" aria-label={`${who} is typing`}>
      <span className={`avatar ${av}`} aria-hidden="true">{initials}</span>
      <span className="typing-bubble" aria-hidden="true"><i /><i /><i /></span>
    </li>
  );
}

// Presence dot with a word: online, away (page open but hidden or idle), or offline
// with when they were last active, if known.
export function Presence({ state = 'offline', lastSeen, label }) {
  const word = state === 'online' ? 'Online'
    : state === 'away' ? 'Away'
    : lastSeen ? `Last active ${when(lastSeen).replace(/^Just now$/, 'just now')}` : 'Offline';
  return (
    <span className={`presence${state === 'online' ? ' is-on' : state === 'away' ? ' is-away' : ''}`}>
      <span className="presence-dot" aria-hidden="true" />
      {label && <span className="presence-name">{label}</span>}
      <span className="presence-state">{word}</span>
    </span>
  );
}

export function History({ item, className = '' }) {
  const rows = liveEvents(item)
    .filter((e) => e.kind === 'submitted' || e.kind === 'decision')
    .map((e) => ({
      id: e.id,
      at: e.at,
      text: e.kind === 'submitted'
        ? `Version ${e.version} submitted`
        : `${e.decision === 'changes' ? `Changes requested on version ${e.version}` : DECIDED_AS[e.decision](e.version)}${e.threadLabel ? ` · ${e.threadLabel}` : e.other ? ' · another reviewer' : ''}`
    }))
    .reverse();
  if (rows.length < 2) return null;
  // Reference only, so it starts closed; the summary still says how much is inside.
  return (
    <details className={`history-fold ${className}`}>
      <summary>
        <span className="history-fold-title">History</span>
        <span className="small muted num">{plural(rows.length, 'entry', 'entries')}</span>
        <span className="history-fold-chev" aria-hidden="true">{Icon.chevronDown(16)}</span>
      </summary>
      <ol className="history">
        {rows.map((r) => <li key={r.id}><span>{r.text}</span><span className="muted">{when(r.at)}</span></li>)}
      </ol>
      {item.version > 1 && <p className="small muted" style={{ marginTop: 12 }}>Earlier decisions are kept for reference and don&apos;t apply to version {item.version}.</p>}
    </details>
  );
}

export function useToast() {
  const [msg, setMsg] = useState(null);
  const t = useRef();
  useEffect(() => () => clearTimeout(t.current), []);
  const show = (m) => {
    setMsg(m);
    clearTimeout(t.current);
    t.current = setTimeout(() => setMsg(null), 4000);
  };
  const node = msg ? <div className="toast" role="status">{msg}</div> : null;
  return [node, show];
}

// Site filter: none selected means all sites. Picking every site collapses back to "All sites".
export function useSiteFilter(sites) {
  const [sel, setSel] = useState([]);
  const ordered = sites.filter((s) => sel.includes(s));
  const all = ordered.length === 0 || ordered.length === sites.length;
  const label = all ? 'All sites' : ordered.length <= 2 ? ordered.join(', ') : `${ordered.length} sites`;
  return {
    sel: all ? [] : ordered,
    all,
    label,
    has: (site) => !all && ordered.includes(site),
    match: (site) => all || ordered.includes(site),
    toggle: (site) => setSel((prev) => {
      const cur = sites.filter((s) => prev.includes(s));
      if (cur.length === sites.length) return [site];
      return cur.includes(site) ? cur.filter((s) => s !== site) : [...cur, site];
    }),
    clear: () => setSel([])
  };
}

export function useMedia(query) {
  const [on, setOn] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const f = () => setOn(m.matches);
    m.addEventListener('change', f);
    return () => m.removeEventListener('change', f);
  }, [query]);
  return on;
}

// Shown before the app knows whether the sign-in page or the review comes next, so it
// is a mark and a track, not a skeleton of either. CSS holds it back for a moment so a
// fast load never flashes it; past SLOW_MS it says the connection may be the reason.
const SLOW_MS = 8000;
export function Loading() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(t);
  }, []);
  return (
    <div className="loader" data-state={slow ? 'slow' : undefined} role="status" aria-live="polite">
      <img className="loader-mark" src="/logo.png" alt="" />
      <span className="loader-track" aria-hidden="true"><span /></span>
      <p className="loader-text">{slow ? 'Still loading. Check your connection.' : 'Loading the project…'}</p>
    </div>
  );
}

export function LoadFailed({ error, onRetry }) {
  return (
    <div className="inactive">
      <main>
        <h1 style={{ marginTop: 0 }}>Couldn&apos;t load the project</h1>
        <p>{error.message}</p>
        <button className="btn btn-s" style={{ marginTop: 20 }} onClick={onRetry}>Try again</button>
      </main>
    </div>
  );
}

// ---- files ----
const KINDS = [
  [/pdf$/, 'PDF'],
  [/^image\//, 'IMG'],
  [/(sheet|excel|csv)/, 'XLS'],
  [/(word|document|rtf)/, 'DOC'],
  [/(presentation|powerpoint)/, 'PPT'],
  [/(zip|compressed|tar|rar|7z)/, 'ZIP'],
  [/^text\//, 'TXT']
];
const EXT = { pdf: 'PDF', png: 'IMG', jpg: 'IMG', jpeg: 'IMG', gif: 'IMG', webp: 'IMG', heic: 'IMG', xls: 'XLS', xlsx: 'XLS', csv: 'XLS', doc: 'DOC', docx: 'DOC', ppt: 'PPT', pptx: 'PPT', zip: 'ZIP', txt: 'TXT', md: 'TXT', dwg: 'CAD', dxf: 'CAD' };
export function fileKind(f) {
  const ext = /\.([a-z0-9]+)$/i.exec(f.name)?.[1]?.toLowerCase();
  if (ext && EXT[ext]) return EXT[ext];
  return KINDS.find(([re]) => re.test(f.type || ''))?.[1] || 'FILE';
}
export function fileSize(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

/* Hallmark · component: attachments (list, picker, viewer) · genre: modern-minimal · theme: project tokens
 * states: default · hover · focus · active · disabled · loading (uploading n of m, bar) · error (failed names, inline) · success (row appears)
 * pre-emit critique: P4 H4 E4 S5 R5 V4
 */
// What the viewer can show from a file the admin has picked but not uploaded yet.
// Mirrors the server's list, so a preview before upload matches what clients get after.
const LOCAL_VIEW = /^(application\/pdf|image\/(png|jpeg|gif|webp)|text\/(plain|csv|markdown))$/;
const LOCAL_EXT = /\.(pdf|png|jpe?g|gif|webp|txt|csv|md)$/i;
export const canPreviewLocal = (f) => LOCAL_VIEW.test(f.type) || (!f.type && LOCAL_EXT.test(f.name));
// An object URL for a picked file. Text goes in as plain text so the browser shows it
// rather than downloading a CSV. The caller revokes it when the viewer closes.
export function localPreview(f) {
  const text = /^text\//.test(f.type) || /\.(txt|csv|md)$/i.test(f.name);
  const blob = text ? new Blob([f], { type: 'text/plain;charset=utf-8' }) : f;
  const type = f.type || (text ? 'text/plain' : /\.pdf$/i.test(f.name) ? 'application/pdf' : 'image/' + (f.name.split('.').pop() || 'png'));
  return { name: f.name, size: f.size, type, src: URL.createObjectURL(blob), local: true };
}

// The type badge, or for an image a small thumbnail so it reads as a picture at a glance.
function FileThumb({ file, src }) {
  const [broken, setBroken] = useState(false);
  const kind = fileKind(file);
  if (kind === 'IMG' && src && !broken) return <img className="file-thumb" src={src} alt="" onError={() => setBroken(true)} />;
  return <span className={`file-kind file-kind-${kind.toLowerCase()}`} aria-hidden="true">{kind}</span>;
}
function LocalThumb({ file }) {
  const [src, setSrc] = useState(null);
  useEffect(() => {
    if (fileKind(file) !== 'IMG' || !canPreviewLocal(file)) return undefined;
    const u = URL.createObjectURL(file);
    setSrc(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);
  return <FileThumb file={file} src={src} />;
}

// One row: thumbnail, name and meta, then Preview (when the browser can show it),
// Download, and for the team Remove. The name opens the same thing Preview does.
function FileRow({ file, thumb, meta, canPreview, onPreview, downloadHref, onRemove, removeBusy, removeDisabled }) {
  const label = canPreview ? meta : downloadHref ? `${meta} · no preview, download to open` : `${meta} · no preview for this type`;
  return (
    <li className="file-row">
      {thumb}
      {canPreview
        ? <button type="button" className="file-name" onClick={onPreview} title={`Preview ${file.name}`}><span>{file.name}</span><span className="file-meta">{label}</span></button>
        : downloadHref
          ? <a className="file-name" href={downloadHref} download={file.name} title={`Download ${file.name}`}><span>{file.name}</span><span className="file-meta">{label}</span></a>
          : <span className="file-name is-static"><span>{file.name}</span><span className="file-meta">{label}</span></span>}
      {canPreview && (
        <button type="button" className="file-preview" onClick={onPreview} aria-label={`Preview ${file.name}`}>{Icon.eye(16)}<span>Preview</span></button>
      )}
      {downloadHref && <a className="file-act" href={downloadHref} download={file.name} aria-label={`Download ${file.name}`} title="Download">{Icon.download(16)}</a>}
      {onRemove && (
        <button type="button" className="file-act file-remove" onClick={onRemove} disabled={removeDisabled || removeBusy} aria-busy={removeBusy} aria-label={`Remove ${file.name}`} title="Remove">{Icon.close(16)}</button>
      )}
    </li>
  );
}

// The files on an item. Viewable ones preview in the viewer; the rest download. The
// team also gets a remove control per row.
export function FileList({ files, onOpen, onRemove, removing }) {
  if (!files.length) return null;
  return (
    <ul className="files">
      {files.map((f) => (
        <FileRow key={f.id} file={f}
          thumb={<FileThumb file={f} src={f.viewable ? fileUrl(f) : null} />}
          meta={`${fileSize(f.size)} · ${dateShort(f.at)}`}
          canPreview={f.viewable} onPreview={() => onOpen(f)}
          downloadHref={fileUrl(f, true)}
          onRemove={onRemove && (() => onRemove(f))} removeBusy={removing === f.id} />
      ))}
    </ul>
  );
}

// Files picked in a form but not uploaded yet: preview them from this computer, or drop them.
// error(file) returns a message for a file that cannot be sent, or null.
export function PendingFiles({ files, onRemove, disabled, error }) {
  const [viewing, setViewing] = useState(null);
  const close = () => { URL.revokeObjectURL(viewing.src); setViewing(null); };
  if (!files.length) return null;
  return (
    <>
      <ul className="files files-pending">
        {files.map((f, i) => {
          const err = error?.(f);
          return (
            <FileRow key={`${f.name}:${f.size}:${f.lastModified}`} file={f}
              thumb={<LocalThumb file={f} />}
              meta={err ? `${fileSize(f.size)} · ${err}` : `${fileSize(f.size)} · not uploaded yet`}
              canPreview={canPreviewLocal(f)} onPreview={() => setViewing(localPreview(f))}
              onRemove={() => onRemove(i)} removeDisabled={disabled} />
          );
        })}
      </ul>
      {viewing && <FileViewer file={viewing} onClose={close} />}
    </>
  );
}
const dateShort = (iso) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

// Choose files or drop them on the box. progress is { index, total, name, fraction } while
// an upload runs; errors are [{ name, message }] from the last run.
export function FilePicker({ onPick, progress, errors = [], disabled, hint = 'PDF, images, Office files and more · up to 25 MB each' }) {
  const input = useRef();
  const [over, setOver] = useState(false);
  const take = (list) => { const files = [...(list || [])]; if (files.length) onPick(files); };
  const busy = !!progress;
  const pct = busy ? Math.round(((progress.index + progress.fraction) / progress.total) * 100) : 0;
  return (
    <div className="file-pick-wrap">
      <label
        className={`file-pick${over ? ' is-over' : ''}${busy ? ' is-busy' : ''}`}
        aria-disabled={disabled || busy}
        onDragOver={(e) => { if (disabled || busy) return; e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); if (!disabled && !busy) take(e.dataTransfer.files); }}
      >
        <input ref={input} type="file" multiple className="sr-only" disabled={disabled || busy}
          onChange={(e) => { take(e.target.files); e.target.value = ''; }} />
        <span className="file-pick-icon" aria-hidden="true">{Icon.attach(18)}</span>
        <span className="file-pick-text">
          {busy
            ? <><b>Uploading {progress.total > 1 ? `${progress.index + 1} of ${progress.total}` : progress.name}</b><span className="num">{pct}%</span></>
            : <><b>Attach files</b><span>or drop them here</span></>}
        </span>
        {busy && <span className="file-pick-bar" aria-hidden="true"><span style={{ transform: `scaleX(${pct / 100})` }} /></span>}
      </label>
      {busy && <span className="sr-only" role="status">Uploading, {pct} percent</span>}
      {!busy && <p className="file-pick-hint">{hint}</p>}
      {errors.length > 0 && (
        <p className="field-err" role="alert">
          {errors.length === 1 ? 'Not attached: ' : `${errors.length} files not attached: `}
          {errors.map((e) => `${e.name} (${e.message})`).join(', ')}
        </p>
      )}
    </div>
  );
}

// How the viewer shows a file: the browser's PDF reader, a fitted image, or text and
// CSV read here and set as a page or a table, so they follow the app's type and colours.
const TEXT_LIMIT = 2 * 1024 * 1024;
const CSV_ROWS = 500;
function viewKind(f) {
  if (f.type.startsWith('image/')) return 'image';
  if (f.type === 'application/pdf') return 'pdf';
  if (/csv/.test(f.type) || /\.csv$/i.test(f.name)) return f.size <= TEXT_LIMIT ? 'csv' : 'frame';
  if (f.type.startsWith('text/')) return f.size <= TEXT_LIMIT ? 'text' : 'frame';
  return 'frame';
}
// Quoted fields, doubled quotes and newlines inside quotes; enough for spreadsheet exports.
function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

// Text and CSV are fetched and drawn here; PDFs and images load in their own elements.
function useFileBody(file, kind) {
  const [state, setState] = useState({ status: 'loading' });
  const src = file.src || fileUrl(file);
  useEffect(() => {
    setState({ status: 'loading' });
    if (kind !== 'text' && kind !== 'csv') return undefined;
    let live = true;
    fetch(src, { credentials: 'same-origin' })
      .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.text(); })
      .then((t) => { if (live) setState({ status: 'ready', text: t }); })
      .catch(() => { if (live) setState({ status: 'error' }); });
    return () => { live = false; };
  }, [src, kind]);
  return [state, setState];
}

/* Hallmark · component: document viewer · genre: modern-minimal · theme: project tokens
 * states: loading (loader track) · ready · error (plain words + Download) · image fit/actual · pager disabled at ends
 * pre-emit critique: P4 H5 E4 S5 R4 V4 — the document is the hero; chrome is one bar and an optional strip
 */
// Reads files in place. files is every file on the item, so the viewer pages through
// them (arrows, ← →, or the strip) without closing. A picked-but-not-uploaded file
// comes with src, an object URL, and previews alone.
export function FileViewer({ file: start, files, onClose }) {
  const ref = useRef();
  const list = files?.length ? files : [start];
  const [at, setAt] = useState(() => Math.max(0, list.findIndex((f) => f === start || (f.id && f.id === start.id))));
  const file = list[at] || start;
  const kind = viewKind(file);
  const [body, setBody] = useFileBody(file, kind);
  const [actual, setActual] = useState(false);
  const src = file.src || fileUrl(file);
  const download = file.src || fileUrl(file, true);
  const many = list.length > 1;
  const go = (d) => { setAt((i) => Math.min(list.length - 1, Math.max(0, i + d))); setActual(false); };
  useEffect(() => { ref.current?.showModal(); }, []);
  useEffect(() => {
    if (!many) return undefined;
    const key = (e) => {
      if (e.target.closest?.('input, textarea, select')) return;
      if (e.key === 'ArrowLeft') go(-1);
      if (e.key === 'ArrowRight') go(1);
    };
    const d = ref.current;
    d.addEventListener('keydown', key);
    return () => d.removeEventListener('keydown', key);
  }, [many, list.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const loaded = () => setBody({ status: 'ready' });
  const failed = () => setBody({ status: 'error' });

  let stage;
  if (body.status === 'error') {
    stage = (
      <div className="viewer-msg" role="alert">
        <p className="viewer-msg-title">This file couldn&apos;t be shown here</p>
        <p>Download it to open it on your device.</p>
        <a className="btn btn-s" href={download} download={file.name}>{Icon.download(16)}Download</a>
      </div>
    );
  } else if (kind === 'image') {
    stage = (
      <button type="button" className={`viewer-image${actual ? ' is-actual' : ''}`} onClick={() => setActual(!actual)}
        aria-label={actual ? 'Fit image to the window' : 'Show image at full size'} aria-pressed={actual}>
        <img src={src} alt={file.name} onLoad={loaded} onError={failed} />
      </button>
    );
  } else if (kind === 'csv' && body.text != null) {
    const rows = parseCsv(body.text).filter((r) => r.some((c) => c.trim()));
    const [head = [], ...rest] = rows;
    const shown = rest.slice(0, CSV_ROWS);
    stage = (
      <div className="viewer-paper viewer-sheet">
        <table>
          <thead><tr>{head.map((h, i) => <th key={i} scope="col">{h}</th>)}</tr></thead>
          <tbody>{shown.map((r, i) => <tr key={i}>{head.map((_, j) => <td key={j} className={/^-?[\d.,]+%?$/.test(r[j] || '') ? 'num' : undefined}>{r[j]}</td>)}</tr>)}</tbody>
        </table>
        <p className="viewer-note">{rest.length > CSV_ROWS ? `Showing the first ${CSV_ROWS} of ${rest.length} rows. Download for the rest.` : `${rest.length} ${rest.length === 1 ? 'row' : 'rows'}`}</p>
      </div>
    );
  } else if (kind === 'text' && body.text != null) {
    stage = <div className="viewer-paper"><pre className="viewer-text">{body.text}</pre></div>;
  } else if (kind === 'pdf' || kind === 'frame') {
    stage = <iframe key={src} src={src} title={file.name} onLoad={loaded} />;
  }

  return (
    // React carries a dialog's close event up its component tree, so a viewer opened from
    // the New item sheet would close the sheet too. Stop it at the viewer.
    <dialog ref={ref} className="dialog viewer" onClose={(e) => { e.stopPropagation(); onClose(); }} aria-labelledby="viewer-title">
      <header className="viewer-bar">
        <div className="viewer-id">
          <FileThumb file={file} src={kind === 'image' ? src : null} />
          <div className="viewer-title-wrap">
            <h2 id="viewer-title" className="viewer-title" title={file.name}>{file.name}</h2>
            <p className="file-meta">{fileSize(file.size)} · {file.local ? 'preview before upload' : `added ${dateShort(file.at)}`}</p>
          </div>
        </div>
        {many && (
          <div className="viewer-pager" role="group" aria-label="Files on this item">
            <button type="button" className="viewer-step" onClick={() => go(-1)} disabled={at === 0} aria-label="Previous file">{Icon.chevronLeft(18)}</button>
            <span className="num" aria-live="polite">{at + 1} of {list.length}</span>
            <button type="button" className="viewer-step" onClick={() => go(1)} disabled={at === list.length - 1} aria-label="Next file">{Icon.chevronRight(18)}</button>
          </div>
        )}
        <div className="viewer-actions">
          <a className="btn btn-s viewer-btn hide-sm" href={src} target="_blank" rel="noopener">{Icon.external(16)}New tab</a>
          <a className="btn btn-s viewer-btn" href={download} download={file.name} aria-label={`Download ${file.name}`}>{Icon.download(16)}<span className="hide-sm">Download</span></a>
          <button type="button" className="viewer-close" onClick={() => ref.current.close()} aria-label="Close">{Icon.close(18)}</button>
        </div>
      </header>

      <div className={`viewer-stage viewer-stage-${kind}`} aria-busy={body.status === 'loading'}>
        {stage}
        {body.status === 'loading' && (
          <div className="viewer-loading" role="status"><span className="loader-track" aria-hidden="true"><span /></span><span>Opening {file.name}…</span></div>
        )}
      </div>

      {many && (
        <nav className="viewer-strip" aria-label="Switch file">
          {list.map((f, i) => (
            <button key={f.id ?? f.name} type="button" className="viewer-tab" aria-current={i === at ? 'true' : undefined} onClick={() => { setAt(i); setActual(false); }} title={f.name}>
              <FileThumb file={f} src={viewKind(f) === 'image' ? (f.src || fileUrl(f)) : null} />
              <span>{f.name}</span>
            </button>
          ))}
        </nav>
      )}
    </dialog>
  );
}

// ---- client feedback ----
// How a link reads in a list: the site, then as much of the path as fits.
export function linkLabel(href) {
  try {
    const u = new URL(href);
    const rest = `${u.pathname === '/' ? '' : u.pathname}${u.search}`;
    return { host: u.hostname.replace(/^www\./, ''), rest };
  } catch {
    return { host: href, rest: '' };
  }
}

// One client's feedback entry: their notes, links and files. The team sees who sent it;
// the client sees their own with a way to remove it.
export function FeedbackEntry({ fb, perspective, onRemove, busy }) {
  const [viewing, setViewing] = useState(null);
  const [asking, setAsking] = useState(false);
  return (
    <li className="fb-entry">
      <div className="fb-meta">
        {perspective === 'admin' && <span className="fb-from">{fb.from || 'Client'}</span>}
        <span>{fb.version > 0 ? `On version ${fb.version}` : 'Before submission'} · {dateShort(fb.at)}</span>
        {onRemove && !asking && <button type="button" className="btn-link fb-remove" onClick={() => setAsking(true)} disabled={busy}>Remove</button>}
      </div>
      <p className="fb-text">{fb.text}</p>
      {fb.links.length > 0 && (
        <ul className="fb-links" aria-label="Links">
          {fb.links.map((href) => {
            const l = linkLabel(href);
            return (
              <li key={href}>
                <a href={href} target="_blank" rel="noopener noreferrer nofollow" className="fb-link" title={href}>
                  {Icon.link(14)}<span className="fb-link-host">{l.host}</span>{l.rest && <span className="fb-link-rest">{l.rest}</span>}{Icon.external(13)}
                </a>
              </li>
            );
          })}
        </ul>
      )}
      {fb.files.length > 0 && <FileList files={fb.files} onOpen={setViewing} />}
      {viewing && <FileViewer file={viewing} files={fb.files.filter((f) => f.viewable)} onClose={() => setViewing(null)} />}
      {asking && (
        <div className="share-confirm fb-confirm" role="alert">
          <p>Remove this feedback and its files? The project team will no longer see it.</p>
          <div className="share-confirm-actions">
            <button type="button" className="btn btn-s" onClick={() => setAsking(false)} disabled={busy}>Keep it</button>
            <button type="button" className="btn btn-danger" onClick={onRemove} disabled={busy} aria-busy={busy}>Remove feedback</button>
          </div>
        </div>
      )}
    </li>
  );
}
