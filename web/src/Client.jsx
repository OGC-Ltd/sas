import { useEffect, useState } from 'react';
import { useAction, useMarkRead, useLive, useTypingSignal } from './api.js';
import { plural, liveEvents, isSubmitted, siteStats, dateLong, overview, gaugeBand } from './model.js';
import { Header, Footer, LogoutButton, Overview, Chip, CHIP_CLIENT, Bar, Thread, History, SiteFilterPill, ItemRow, Unread, Presence, FileList, FileViewer, Icon, Ring, Brand, useSiteFilter, SiteName, GaugeLegend, useCollapsed, GroupHead, FoldAll, useToast, useMedia } from './ui.jsx';

const LABELS = { 'Awaiting client': 'Awaiting you', 'Client decided': 'Decided by you' };

// The decision flow and comment box, shared by the desktop panel and the phone screen.
function useItemActions(item, toast) {
  const act = useAction({ onError: (e) => toast(e.message) });
  const [mode, setMode] = useState(null);
  const [reason, setReason] = useState('');
  const [reasonErr, setReasonErr] = useState(false);
  const [draft, setDraft] = useState('');
  const typing = useTypingSignal(item.no);
  const path = `/items/${item.no}`;
  return {
    busy: act.isPending, mode, reason, reasonErr, draft,
    onReason: (e) => { setReason(e.target.value); setReasonErr(false); },
    onDraft: (e) => { setDraft(e.target.value); typing.ping(e.target.value); },
    approve: () => act.mutate({ path: path + '/decision', body: { decision: 'approved', version: item.version } }),
    startChanges: () => setMode('changes'),
    cancelChanges: () => { setMode(null); setReason(''); setReasonErr(false); },
    sendChanges: () => {
      if (!reason.trim()) return setReasonErr(true);
      act.mutate(
        { path: path + '/decision', body: { decision: 'changes', version: item.version, reason } },
        { onSuccess: () => { setMode(null); setReason(''); } }
      );
    },
    undo: () => act.mutate({ path: path + '/undo' }),
    post: () => {
      if (!draft.trim()) return;
      typing.stop();
      act.mutate({ path: path + '/comments', body: { text: draft } }, { onSuccess: () => setDraft('') });
    }
  };
}

// The current version was decided through another client's link: shown as an outcome,
// with no undo.
function decidedByOther(item) {
  const d = liveEvents(item).filter((e) => e.kind === 'decision' && e.version === item.version);
  return !!d[d.length - 1]?.other;
}

// The team's presence for this client, and whether the team is typing on this item.
function useTeamLive(no) {
  const live = useLive();
  return {
    state: live.presence.team,
    seen: live.presence.teamSeen,
    typing: live.typing[`${no}`] ? [{ key: 'team', who: 'Project team', initials: 'PT', av: 'av-team' }] : []
  };
}

// Files the team attached for review: open to read, or download.
function ItemFiles({ item, phone }) {
  const [viewing, setViewing] = useState(null);
  if (!item.files.length) return null;
  const head = (
    <div className="review-sec-head">
      <h3 id={`files-${item.no}`} style={phone ? { fontSize: 15 } : undefined}>Files for review</h3>
      <span className="num small muted">{plural(item.files.length, 'file')}</span>
    </div>
  );
  return (
    <section className={phone ? 'm-files' : 'detail-sec'} aria-labelledby={`files-${item.no}`}>
      {head}
      <FileList files={item.files} onOpen={setViewing} />
      {viewing && <FileViewer file={viewing} files={item.files.filter((f) => f.viewable)} onClose={() => setViewing(null)} />}
    </section>
  );
}

function summary(data) {
  const submitted = data.items.filter(isSubmitted);
  const approved = submitted.filter((i) => i.status === 'approved').length;
  const changes = submitted.filter((i) => i.status === 'changes').length;
  const remaining = submitted.length - approved - changes;
  return {
    submitted, approved, changes, remaining,
    decisionSummary: `${approved} approved · ${plural(changes, 'change')} requested · ${remaining} waiting`
  };
}

// Client hero title: the waiting count carries the weight, the sentence stays at reading size.
// The sentence never opens on a numeral.
function DecisionHead({ s, className, label }) {
  return (
    <div className={className}>
      {label && <div className="mono" style={{ marginBottom: 6 }}>{label}</div>}
      <h1 className="decide-title">
        {s.remaining > 0
          ? <>Your decision is needed on <span className="decide-count num">{s.remaining}</span> {s.remaining === 1 ? 'item' : 'items'}</>
          : 'Every submitted item has a decision'}
      </h1>
      <p className="decide-sub">{s.remaining > 0 ? 'Open each one to approve it or ask for changes.' : 'Nothing is waiting on you right now.'}</p>
    </div>
  );
}

function Segments({ submitted }) {
  return (
    <div className="segments" aria-hidden="true">
      {submitted.map((i) => <span key={i.no} className={i.status === 'approved' ? 's-approved' : i.status === 'changes' ? 's-changes' : ''} />)}
    </div>
  );
}

export default function Client({ data }) {
  const phone = useMedia('(max-width: 720px)');
  return phone ? <ClientPhone data={data} /> : <ClientDesktop data={data} />;
}

function ClientDesktop({ data }) {
  const [toastNode, toast] = useToast();
  const [tab, setTab] = useState('review');
  const filter = useSiteFilter(data.sites);
  const collapsed = useCollapsed(data.sites);
  // Picking a site in the filter opens its group, so the selection never lands on a folded list.
  useEffect(() => { if (!filter.all) collapsed.expand(filter.sel); }, [filter.label]); // eslint-disable-line react-hooks/exhaustive-deps
  const shownSites = data.sites.filter(filter.match);
  const s = summary(data);
  const firstAwaiting = data.items.find((i) => i.status === 'awaiting') || data.items[0];
  const [sel, setSel] = useState(firstAwaiting?.no);
  const [panel, setPanel] = useState(false);
  const item = data.items.find((i) => i.no === sel) || data.items[0];
  const inSite = (i) => filter.match(i.site);
  const reviewRows = s.submitted.filter(inSite);
  const pick = (no) => { setSel(no); setPanel(true); };

  return (
    <div className="page">
      <Header role="Client" crumb={`Today · ${dateLong(new Date())}`} />
      <main className="wrap">
        <section className="hero hero-decide">
          <DecisionHead s={s} className="decide-head" label={data.project.updateLabel} />
          {s.submitted.length > 0 && (
            <div className="decisions">
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }} className="ink2">
                <span>Your decisions</span><span className="num" style={{ color: 'var(--ink)', fontWeight: 600 }}>{s.approved + s.changes} of {s.submitted.length}</span>
              </div>
              <Segments submitted={s.submitted} />
              <div className="num small muted" style={{ marginTop: 8 }}>{s.decisionSummary}</div>
            </div>
          )}
        </section>

        <Overview items={data.items} sites={data.sites} labels={LABELS} awaitNote="Submitted for your decision" filter={filter} />

        <div className="tabbar">
          <div className="tabs" role="tablist" aria-label="Item views">
            <button className="tab" role="tab" aria-selected={tab === 'review'} onClick={() => setTab('review')}>To review <span className="count num">{s.remaining}</span></button>
            <button className="tab" role="tab" aria-selected={tab === 'all'} onClick={() => setTab('all')}>All work <span className="count num">{data.items.length}</span></button>
          </div>
          <div className="tabbar-tools">
            {tab === 'all' && <FoldAll sites={shownSites} collapsed={collapsed} />}
            <SiteFilterPill filter={filter} />
          </div>
        </div>

        <div className="split">
          <section aria-label="Items" className="list">
            <div className="head" aria-hidden="true"><span>No.</span><span>Item</span><span className="h-work">Work estimate</span><span>Decision</span></div>
            {tab === 'review' && reviewRows.map((it) => <ItemRow key={it.no} it={it} showSite current={it.no === item?.no} onPick={pick} chips={CHIP_CLIENT} />)}
            {tab === 'review' && reviewRows.length === 0 && (
              <div className="empty">
                <p style={{ fontWeight: 500 }}>Nothing waiting for you here</p>
                <p className="ink2" style={{ marginTop: 4, fontSize: 13 }}>Items appear in this list when the project team submits them for your decision.</p>
              </div>
            )}
            {tab === 'all' && siteStats(data.items, data.sites).filter((g) => filter.match(g.site)).map((g) => {
              const open = collapsed.isOpen(g.site);
              const id = `grp-${g.site.replace(/\W+/g, '-')}`;
              return (
                <div key={g.site}>
                  <GroupHead site={g.site} open={open} onToggle={collapsed.toggle} controls={id}>
                    <span className="group-title">{g.site} <span className="muted" style={{ fontWeight: 400, fontSize: 13 }}>{plural(g.total, 'item')}</span></span>
                    <span className="ink2" style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 12 }}>
                      <span className="num">{g.done} of {g.total} complete · {g.pct}%</span><Bar pct={g.pct} />
                    </span>
                  </GroupHead>
                  <div id={id} hidden={!open}>
                    {g.items.map((it) => <ItemRow key={it.no} it={it} current={it.no === item?.no} onPick={pick} chips={CHIP_CLIENT} />)}
                  </div>
                </div>
              );
            })}
          </section>

          {item && <ClientDetail key={item.no} item={item} toast={toast} open={panel} onClose={() => setPanel(false)} />}
        </div>
      </main>
      <Footer />
      {toastNode}
    </div>
  );
}

// Review card. Head and decision dock stay put; only the middle scrolls, so the
// decision is always one glance away however long the conversation gets.
function ClientDetail({ item, toast, open, onClose }) {
  const a = useItemActions(item, toast);
  const sub = isSubmitted(item);
  const canDecide = item.status === 'awaiting' && a.mode !== 'changes';
  const requesting = item.status === 'awaiting' && a.mode === 'changes';
  const comments = item.events.filter((e) => !e.undone && !e.other && (e.kind === 'comment' || e.kind === 'decision')).length;
  const byOther = decidedByOther(item);
  const team = useTeamLive(item.no);
  useMarkRead(item);
  return (
    <aside aria-label="Selected item" className={open ? 'detail review open' : 'detail review'}>
      <div className="close-sm">
        <span style={{ fontWeight: 600 }}>Item details</span>
        <button className="icon-btn" onClick={onClose} aria-label="Close item details">{Icon.close()}</button>
      </div>
      <header className="review-head">
        <div className="mono review-meta"><span>Item {item.no} · {item.site}</span>{sub && <span>Version {item.version}</span>}</div>
        <h2>{item.title}</h2>
        <Chip status={item.status} map={CHIP_CLIENT} />
      </header>

      <div className="review-scroll">
        <section className="detail-sec" aria-label="Submitted update">
          <p className="review-update">{item.info || '—'}</p>
          {item.version > 1 && item.changeNote && (
            <div className="note">
              <div className="note-title">What changed since version {item.version - 1}</div>
              <p className="msg-text">{item.changeNote}</p>
            </div>
          )}
          <dl className="review-facts">
            <div><dt>Work stage</dt><dd>{item.stage}</dd></div>
            <div><dt>Work estimate</dt><dd className="num review-pct"><span>{item.pct}%</span><Bar pct={item.pct} /></dd></div>
            <div><dt>Submitted</dt><dd>{dateLong(item.submittedAt)}</dd></div>
          </dl>
        </section>

        <ItemFiles item={item} />

        <section className="detail-sec" aria-labelledby="conv-title">
          <div className="review-sec-head">
            <h3 id="conv-title">Conversation</h3><span className="num small muted">{plural(comments, 'comment')}</span>
          </div>
          <p className="conv-presence"><Presence state={team.state} lastSeen={team.seen} label="Project team" /></p>
          <Thread item={item} perspective="client" typing={team.typing} />
          <label className="label" htmlFor="comment" style={{ marginTop: 16 }}>Add a comment</label>
          <textarea id="comment" className="field review-compose" rows={2} value={a.draft} onChange={a.onDraft} placeholder="Ask a question or add context" />
          <div className="review-compose-foot">
            <span className="small muted">Visible to you and the project team. A comment is not a decision.</span>
            <button className="btn btn-s" onClick={a.post} disabled={a.busy || !a.draft.trim()} aria-busy={a.busy}>Post comment</button>
          </div>
        </section>

        <History item={item} className="detail-sec" />
      </div>

      <footer className={`review-dock review-dock-${item.status}`} aria-label="Your decision">
        {canDecide && (
          <>
            <p className="review-dock-note">Your decision applies only to version {item.version}.</p>
            <div className="review-dock-actions">
              <button className="btn btn-s" onClick={a.startChanges} disabled={a.busy}>Request changes</button>
              <button className="btn btn-p" onClick={a.approve} disabled={a.busy} aria-busy={a.busy}>{Icon.check()}{item.version > 1 ? `Approve version ${item.version}` : 'Approve'}</button>
            </div>
          </>
        )}
        {requesting && (
          <>
            <label className="label" htmlFor="reason">What needs to change?</label>
            <textarea id="reason" className="field" rows={3} value={a.reason} onChange={a.onReason} aria-invalid={a.reasonErr} placeholder="Be specific so the team can act on it" autoFocus />
            {a.reasonErr && <p role="alert" className="field-err">Add a reason before sending the request.</p>}
            <div className="review-dock-actions">
              <button className="btn btn-s" onClick={a.cancelChanges}>Cancel</button>
              <button className="btn btn-dark" onClick={a.sendChanges} disabled={a.busy} aria-busy={a.busy}>{a.busy ? 'Sending…' : 'Send request'}</button>
            </div>
          </>
        )}
        {item.status === 'approved' && (
          <div className="review-dock-line">
            <p>{Icon.check(18, 'var(--accent)')}<span>{byOther ? `Another reviewer approved version ${item.version}.` : `You approved version ${item.version}. The project team has been notified.`}</span></p>
            {!byOther && <button className="btn-link" onClick={a.undo} disabled={a.busy}>Undo</button>}
          </div>
        )}
        {item.status === 'changes' && (
          <div className="review-dock-line">
            <p><span>{byOther ? `Another reviewer requested changes on version ${item.version}.` : `You requested changes on version ${item.version}.`} The team will revise and resubmit it.</span></p>
            {!byOther && <button className="btn-link" onClick={a.undo} disabled={a.busy}>Undo</button>}
          </div>
        )}
        {item.status === 'draft' && <p className="review-dock-note">Not submitted yet. You can decide once the project team submits it. Comments are open now.</p>}
      </footer>
    </aside>
  );
}

// ---- phone ----

function ClientPhone({ data }) {
  const filter = useSiteFilter(data.sites);
  const collapsed = useCollapsed(data.sites);
  // Picking a site in the filter opens its group, so the selection never lands on a folded list.
  useEffect(() => { if (!filter.all) collapsed.expand(filter.sel); }, [filter.label]); // eslint-disable-line react-hooks/exhaustive-deps
  const [toastNode, toast] = useToast();
  const [tab, setTab] = useState('review');
  const [sel, setSel] = useState(null);
  const item = sel != null && data.items.find((i) => i.no === sel);
  if (item) return <PhoneDetail key={item.no} item={item} toast={toast} toastNode={toastNode} onBack={() => setSel(null)} />;

  const s = summary(data);
  const ov = overview(data.items, LABELS);
  const tiles = [
    { label: 'Tasks tracked', value: ov.total, note: `Across ${plural(data.sites.length, 'site')}` },
    { label: 'Complete', value: ov.complete, note: 'Work finished', dot: 'var(--st-complete)' },
    { label: 'Active', value: ov.active, note: ov.activeNote },
    { label: ov.awaitingLabel, value: ov.awaiting, note: 'Submitted for your decision', dot: 'var(--st-awaiting)' }
  ];
  const open = (no) => { setSel(no); window.scrollTo(0, 0); };

  return (
    <div className="m-shell">
      <header className="m-top topbar">
        <Brand context="Project review" />
        <LogoutButton />
      </header>
      <div className="m-body">
        <div className="mono">{data.project.updateLabel}</div>
        <DecisionHead s={s} className="decide-head m-decide-head" />
        {s.submitted.length > 0 && <><div style={{ marginTop: 16 }}><Segments submitted={s.submitted} /></div><div className="num small muted" style={{ marginTop: 8 }}>{s.decisionSummary}</div></>}

        <h2 className="section-title" style={{ margin: '24px 0 10px' }}>Where every task stands</h2>
        <div className="card" style={{ padding: 16, display: 'flex', alignItems: 'center', gap: 16 }}>
          <Ring pct={ov.pct} size={88} hole={10} color="var(--accent)" label={`Overall work estimate ${ov.pct} percent`}>
            <span className="num" style={{ fontSize: 22, fontWeight: 600 }}>{ov.pct}%</span><span className="muted" style={{ marginTop: 3, fontSize: 11 }}>overall</span>
          </Ring>
          <div><div style={{ fontWeight: 600 }}>Overall work</div><div className="ink2" style={{ fontSize: 13 }}>Average across {plural(ov.total, 'task')} at {plural(data.sites.length, 'site')}</div></div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10, marginTop: 10 }}>
          {tiles.map((t) => (
            <div key={t.label} className="card" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
              <div className="tile-label" style={{ fontSize: 12, gap: 6 }}>{t.dot && <span className="dot" aria-hidden="true" style={{ background: t.dot }} />}<span>{t.label}</span></div>
              <div className="num" style={{ fontSize: 28, lineHeight: 1, fontWeight: 600 }}>{t.value}</div>
              <div className="small muted">{t.note}</div>
            </div>
          ))}
        </div>
        <div className="card" style={{ marginTop: 10, padding: '14px 16px' }}>
          <div style={{ fontSize: 13, fontWeight: 500 }}>Work status</div>
          <div className="stack" style={{ height: 10, marginTop: 10 }} role="img" aria-label={'Work status: ' + ov.segs.map((x) => `${x.label} ${x.count}`).join(', ')}>
            {ov.segs.map((x) => <span key={x.key} style={{ flex: `${x.count} 1 0`, background: x.color }} />)}
          </div>
          <ul className="legend" style={{ marginTop: 10, gap: '6px 14px', fontSize: 12 }}>
            {ov.segs.map((x) => <li key={x.key} style={{ gap: 5 }}><span className="dot" aria-hidden="true" style={{ background: x.color }} />{x.label} <b className="num">{x.count}</b></li>)}
          </ul>
        </div>
        <div className="sites-head" style={{ margin: '20px 0 10px' }}>
          <h3 className="section-title">By site</h3>
          <button className="filter-all btn-s" aria-pressed={filter.all} onClick={filter.clear}>All sites</button>
        </div>
        <div className="m-sites">
          {siteStats(data.items, data.sites).map((c) => {
            const on = filter.has(c.site);
            return (
              <button key={c.site} className="card m-sitecard" aria-pressed={on} aria-label={`${c.site}, ${c.pct} percent average, ${c.done} of ${c.total} complete${on ? '. Selected' : ''}`} onClick={() => filter.toggle(c.site)}>
                <span className="sitecard-check" aria-hidden="true">{on && Icon.check(12)}</span>
                <Ring pct={c.pct} size={68} hole={8} color={gaugeBand(c.pct).color}><span className="num" style={{ fontSize: 17, fontWeight: 600 }}>{c.pct}%</span></Ring>
                <SiteName site={c.site} style={{ marginTop: 6 }} />
                <span className="num small muted">{c.done} of {c.total} complete</span>
              </button>
            );
          })}
        </div>
        <GaugeLegend />

        <div className="m-seg" role="tablist" aria-label="Item views">
          <button role="tab" aria-selected={tab === 'review'} onClick={() => setTab('review')}>To review · {s.remaining}</button>
          <button role="tab" aria-selected={tab === 'all'} onClick={() => setTab('all')}>All work · {data.items.length}</button>
        </div>

        {tab === 'review' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 16 }}>
            {s.submitted.filter((it) => filter.match(it.site)).map((it) => (
              <button key={it.no} className="m-card" onClick={() => open(it.no)}>
                <span style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <span className="mono">Item {it.no} · {it.site}</span><Chip status={it.status} map={CHIP_CLIENT} />
                </span>
                <span style={{ display: 'block', marginTop: 6, fontSize: 16, fontWeight: 600, lineHeight: 1.35 }}>{it.title}</span>
                <span className="clamp ink2" style={{ marginTop: 4 }}>{it.info}</span>
                <span className="ink2" style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 12, fontSize: 12 }}>
                  <span className="num" style={{ whiteSpace: 'nowrap' }}>Work {it.pct}%</span><Bar pct={it.pct} style={{ flex: 1 }} />{Icon.chevronRight()}
                </span>
              </button>
            ))}
            {!s.submitted.some((it) => filter.match(it.site)) && <p className="ink2" style={{ textAlign: 'center', padding: '24px 0' }}>Nothing waiting for you here.</p>}
          </div>
        )}
        {tab === 'all' && (
          <div className="m-fold">
            <FoldAll sites={data.sites.filter(filter.match)} collapsed={collapsed} />
          </div>
        )}
        {tab === 'all' && siteStats(data.items, data.sites).filter((g) => filter.match(g.site)).map((g) => {
          const open = collapsed.isOpen(g.site);
          const id = `m-grp-${g.site.replace(/\W+/g, '-')}`;
          return (
            <div key={g.site}>
              <GroupHead site={g.site} open={open} onToggle={collapsed.toggle} controls={id} className="m-group-head">
                <span className="group-title">{g.site}</span><span className="num small muted">{g.done} of {g.total} complete · {g.pct}%</span>
              </GroupHead>
              <div id={id} className="card" hidden={!open} style={{ overflow: 'hidden' }}>
                  {g.items.map((it) => (
                    <button key={it.no} className="m-row" onClick={() => open(it.no)}>
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <span style={{ display: 'block', fontWeight: 500, lineHeight: 1.35 }}>{it.title}<Unread n={it.unread} /></span>
                        <span className="small muted" style={{ display: 'block', marginTop: 2 }}>{it.stage} · <span className="num">{it.pct}%</span></span>
                      </span>
                      {it.status !== 'draft' && <span className={CHIP_CLIENT[it.status][1]}>{it.status === 'changes' ? 'Changes' : CHIP_CLIENT[it.status][0]}</span>}
                    </button>
                  ))}
              </div>
            </div>
          );
        })}
      </div>
      <Footer lock note="Work percentages are estimates. Your link and code are private, so please don't forward them." />
      {toastNode}
    </div>
  );
}

function PhoneDetail({ item, toast, toastNode, onBack }) {
  const a = useItemActions(item, toast);
  const canDecide = item.status === 'awaiting' && a.mode !== 'changes';
  const requesting = item.status === 'awaiting' && a.mode === 'changes';
  const showBar = item.status === 'awaiting';
  const comments = item.events.filter((e) => !e.undone && !e.other && (e.kind === 'comment' || e.kind === 'decision')).length;
  const byOther = decidedByOther(item);
  const team = useTeamLive(item.no);
  useMarkRead(item);
  return (
    <div className="m-shell">
      <header className="m-top" style={{ justifyContent: 'flex-start', gap: 4, padding: '0 8px' }}>
        <button className="icon-btn" onClick={onBack} aria-label="Back to list">{Icon.chevronLeft()}</button>
        <span className="mono" style={{ fontSize: 13, color: 'var(--ink-2)' }}>Item {item.no} · {item.site}</span>
      </header>
      <div className={showBar ? 'm-body with-bar' : 'm-body'}>
        {item.status === 'draft'
          ? <span className="chip" style={{ background: 'var(--chip-neutral)', color: 'var(--ink-2)' }}>Not submitted</span>
          : <Chip status={item.status} map={CHIP_CLIENT} />}
        <h1 style={{ marginTop: 10, fontSize: 22, lineHeight: 1.25, fontWeight: 600, letterSpacing: '-0.015em' }}>{item.title}</h1>
        <p style={{ marginTop: 10, fontSize: 15, color: 'var(--ink-body)' }}>{item.info}</p>
        {item.version > 1 && item.changeNote && (
          <div className="note"><div className="note-title">What changed since version {item.version - 1}</div><p className="msg-text">{item.changeNote}</p></div>
        )}
        <dl className="dl card" style={{ marginTop: 18, padding: '14px 16px', gap: '12px 16px' }}>
          <div><dt>Work stage</dt><dd>{item.stage}</dd></div>
          <div><dt>Estimate</dt><dd className="num">{item.pct}%</dd></div>
          <div><dt>Version</dt><dd>{isSubmitted(item) ? `Version ${item.version}` : '—'}</dd></div>
          <div><dt>Submitted</dt><dd>{dateLong(item.submittedAt)}</dd></div>
        </dl>

        <ItemFiles item={item} phone />

        {requesting && (
          <div style={{ marginTop: 20 }}>
            <label className="label" htmlFor="m-reason">What needs to change?</label>
            <textarea id="m-reason" className="field" rows={4} value={a.reason} onChange={a.onReason} aria-invalid={a.reasonErr} placeholder="Be specific so the team can act on it" autoFocus />
            {a.reasonErr && <p role="alert" className="field-err">Add a reason before sending the request.</p>}
          </div>
        )}
        {item.status === 'approved' && (
          <div className="m-banner" style={{ background: 'var(--ok-bg)', color: 'var(--ok-ink)' }}>
            <span>{byOther ? 'Another reviewer approved' : 'You approved'} version {item.version}.</span>{!byOther && <button className="btn-link" onClick={a.undo} disabled={a.busy}>Undo</button>}
          </div>
        )}
        {item.status === 'changes' && (
          <div className="m-banner" style={{ background: 'var(--chg-bg)', color: '#7E2614' }}>
            <span>Changes requested{byOther ? ' by another reviewer' : ''}. The team will revise and resubmit.</span>{!byOther && <button className="btn-link" onClick={a.undo} disabled={a.busy}>Undo</button>}
          </div>
        )}
        {item.status === 'draft' && <p className="ink2" style={{ marginTop: 20 }}>Not submitted yet. You can decide once the project team submits it.</p>}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginTop: 28 }}>
          <h2 style={{ fontSize: 15, fontWeight: 600 }}>Conversation</h2><span className="num small muted">{plural(comments, 'comment')}</span>
        </div>
        <p className="conv-presence"><Presence state={team.state} lastSeen={team.seen} label="Project team" /></p>
        <Thread item={item} perspective="client" typing={team.typing} />
        <label className="label" htmlFor="m-comment" style={{ marginTop: 20 }}>Add a comment</label>
        <textarea id="m-comment" className="field" rows={3} value={a.draft} onChange={a.onDraft} placeholder="Ask a question or add context" style={{ resize: 'none' }} />
        <button className="btn btn-s m-full" style={{ marginTop: 10 }} onClick={a.post} disabled={a.busy || !a.draft.trim()}>Post comment</button>
        <p className="small muted" style={{ marginTop: 8 }}>Visible to you and the project team. A comment is not a decision.</p>
        <History item={item} className="m-history" />
      </div>
      {showBar && (
        <div className="m-bar">
          {canDecide && <><button className="btn btn-s" onClick={a.startChanges} disabled={a.busy}>Request changes</button><button className="btn btn-p" onClick={a.approve} disabled={a.busy}>Approve</button></>}
          {requesting && <><button className="btn btn-s" onClick={a.cancelChanges}>Cancel</button><button className="btn btn-dark" onClick={a.sendChanges} disabled={a.busy}>Send request</button></>}
        </div>
      )}
      {toastNode}
    </div>
  );
}
