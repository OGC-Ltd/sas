import { useEffect, useRef, useState } from 'react';
import { useAction, useMarkRead, useUpload, MAX_FILE } from './api.js';
import { ClientLinks } from './ClientLinks.jsx';
import { ChatDock } from './Chat.jsx';
import { plural, siteStats, siteLogo, latestChangeRequest, dateLong, dateTimeLong } from './model.js';
import { Header, Footer, Overview, Bar, Chip, CHIP_ADMIN, Thread, History, Presence, initialsOf, FileList, FilePicker, FileViewer, PendingFiles, FeedbackEntry, fileSize, SiteFilterPill, ItemRow, Icon, useSiteFilter, useCollapsed, GroupHead, FoldAll, useToast } from './ui.jsx';

const TABS = [
  ['all', 'All items'],
  ['awaiting', 'Awaiting client'],
  ['changes', 'Changes requested'],
  ['rejected', 'Rejected'],
  ['draft', 'Not submitted']
];

export default function Admin({ data }) {
  const [toastNode, toast] = useToast();
  const [now, setNow] = useState(Date.now());
  const [tab, setTab] = useState('all');
  const filter = useSiteFilter(data.sites);
  const collapsed = useCollapsed(data.sites);
  // Picking a site in the filter opens its group, so the selection never lands on a folded list.
  useEffect(() => { if (!filter.all) collapsed.expand(filter.sel); }, [filter.label]); // eslint-disable-line react-hooks/exhaustive-deps
  const [sel, setSel] = useState(() => (data.items.find((i) => i.status === 'changes' || i.status === 'rejected') || data.items[0])?.no);
  const [panel, setPanel] = useState(false);
  const [share, setShare] = useState(false);
  const [adding, setAdding] = useState(false);
  const act = useAction({ onError: (e) => toast(e.message) });
  useEffect(() => {
    if (!data.deletedItems?.length) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [data.deletedItems?.length]);

  const items = data.items;
  const count = (st) => items.filter((i) => i.status === st).length;
  const approved = count('approved');
  const changes = count('changes');
  const rejected = count('rejected');
  const visible = (i) => (tab === 'all' || i.status === tab) && filter.match(i.site);
  const groups = siteStats(items, data.sites)
    .map((g) => ({ ...g, shown: g.items.filter(visible) }))
    .filter((g) => g.shown.length > 0);
  const item = items.find((i) => i.no === sel) || items[0];
  const pick = (no) => { setSel(no); setPanel(true); };
  const removeItem = (removed) => act.mutate({ path: `/items/${removed.no}`, method: 'DELETE' }, {
    onSuccess: () => {
      setSel(items.find((i) => i.no !== removed.no)?.no);
      setPanel(false);
      toast(`Item ${removed.no} deleted`);
    }
  });
  const restoreItem = (restored) => act.mutate({ path: `/items/${restored.no}/restore` }, {
    onSuccess: () => toast(`Item ${restored.no} restored`)
  });

  return (
    <div className="page">
      <Header role="Admin" crumb={`Today · ${dateLong(new Date())}`} />
      <main className="wrap">
        <section className="hero hero-decide">
          <div className="decide-head">
            <div className="mono">{data.project.updateLabel.replace(/^.*·\s*/, 'Update · ')}</div>
            <h1 className="decide-title" style={{ marginTop: 6 }}>{data.project.title}</h1>
            <p className="decide-sub">
              {plural(items.length, 'item')} across {plural(data.sites.length, 'site')}.{' '}
              {changes > 0
                ? <>The client asked for changes on <span className="num" style={{ color: 'var(--ink)', fontWeight: 600 }}>{plural(changes, 'item')}</span>.</>
                : 'Keep each one current and answer the client’s feedback.'}
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn btn-s" onClick={() => setShare(true)} aria-haspopup="dialog" style={{ padding: '0 14px' }}>{Icon.link()}Client access</button>
            <button className="btn btn-p" onClick={() => setAdding(true)} style={{ padding: '0 14px' }}>{Icon.plus()}New item</button>
          </div>
        </section>

        {share && <ClientLinks links={data.links} act={act} onClose={() => setShare(false)} />}

        <Overview
          items={items}
          sites={data.sites}
          labels={{}}
          awaitNote={`${approved} approved · ${plural(changes, 'change')} requested${rejected ? ` · ${rejected} rejected` : ''}`}
          filter={filter}
        />

        {data.deletedItems?.some((it) => Date.parse(it.undoUntil) > now) && (
          <section className="deleted-items" aria-label="Deleted items">
            <p>Deleted items disappear permanently after 30 seconds.</p>
            <ul>
              {data.deletedItems.filter((it) => Date.parse(it.undoUntil) > now).map((deleted) => (
                <li key={deleted.no}>
                  <span>Item {deleted.no}: {deleted.title} · {deleted.site}</span>
                  <span className="deleted-item-undo">
                    <span className="muted small">{Math.ceil((Date.parse(deleted.undoUntil) - now) / 1000)}s</span>
                    <button type="button" className="btn-link" disabled={act.isPending} onClick={() => restoreItem(deleted)}>Undo</button>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <div className="tabbar">
          <div className="tabs" role="tablist" aria-label="Filter by review status">
            {TABS.map(([k, label]) => (
              <button key={k} className="tab" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>
                {label} <span className="count num">{k === 'all' ? items.length : count(k)}</span>
              </button>
            ))}
          </div>
          <div className="tabbar-tools">
            <FoldAll sites={groups.map((g) => g.site)} collapsed={collapsed} />
            <SiteFilterPill filter={filter} />
          </div>
        </div>

        <div className="split">
          <section aria-label="Items" className="list">
            <div className="head" aria-hidden="true"><span>No.</span><span>Item</span><span className="h-work">Work estimate</span><span>Review</span></div>
            {groups.map((g) => {
              const open = collapsed.isOpen(g.site);
              const id = `grp-${g.site.replace(/\W+/g, '-')}`;
              return (
                <div key={g.site}>
                  <GroupHead site={g.site} open={open} onToggle={collapsed.toggle} controls={id}>
                    <span className="group-title">{g.site} <span className="muted" style={{ fontWeight: 400, fontSize: 13 }}>{plural(g.shown.length, 'item')}</span></span>
                    <span className="num ink2 small">{g.done} of {g.total} complete · {g.pct}% work estimate</span>
                  </GroupHead>
                  <div id={id} hidden={!open}>
                    {g.shown.map((it) => <ItemRow key={it.no} it={it} current={it.no === item?.no} onPick={pick} chips={CHIP_ADMIN} />)}
                  </div>
                </div>
              );
            })}
            {groups.length === 0 && (
              <div className="empty">
                <p style={{ fontWeight: 500 }}>No items in this view</p>
                <p className="ink2" style={{ marginTop: 4, fontSize: 13 }}>Try another status or site.</p>
              </div>
            )}
          </section>

          {/* Re-keyed on status and version so a client decision arriving mid-edit resets the form to what is now true. */}
          {item && <Editor links={data.links} key={`${item.no}:${item.status}:${item.version}`} item={item} act={act} toast={toast} stages={data.stages} open={panel} onDelete={removeItem} onClose={() => setPanel(false)} />}
        </div>
      </main>
      <Footer />
      {adding && <NewItem sites={data.sites} stages={data.stages} act={act} toast={toast} onDone={(no) => { setAdding(false); if (no) pick(no); }} />}
      <ChatDock data={data} perspective="admin" toast={toast} />
      {toastNode}
    </div>
  );
}

const HINTS = {
  draft: () => 'The client can see this item but can only decide after you submit it.',
  awaiting: () => 'The client is reviewing this version. Saved edits appear on their dashboard right away.',
  approved: (v) => `Saving a change creates version ${v + 1} and sends it back to the client. The earlier approval stays in history.`,
  changes: () => 'Address the client’s request, then resubmit. Their earlier decision stays in history.',
  rejected: (v) => `The client rejected version ${v}. Rework it and resubmit as version ${v + 1}; the rejection stays in history.`
};

function Editor({ item, links, act, toast, stages, open, onDelete, onClose }) {
  const [info, setInfo] = useState(item.info);
  const [stage, setStage] = useState(item.stage);
  const [pct, setPct] = useState(item.pct);
  const [note, setNote] = useState('');
  const path = `/items/${item.no}`;
  const body = { info, stage, pct: Number(pct) };
  // A toast, not inline text: submitting re-keys this form, so inline text would vanish with it.
  const run = (req, msg) => act.mutate(req, { onSuccess: () => toast(msg) });
  const decided = item.status === 'approved' || item.status === 'changes' || item.status === 'rejected';
  const request = latestChangeRequest(item);
  // The chat opens on the client the team last heard from, or on all clients.
  // Opening an item reads what came in on it: client decisions and feedback.
  useMarkRead(item);
  const edit = (set) => (e) => set(e.target.value);
  const files = useItemFiles(item, toast);

  return (
    // Same frame as the client card: head and save dock stay put, the middle scrolls.
    <aside aria-label="Edit item" className={open ? 'detail review open' : 'detail review'} style={{ flexBasis: 380 }}>
      <div className="close-sm">
        <span style={{ fontWeight: 600 }}>Edit item</span>
        <button className="icon-btn" onClick={onClose} aria-label="Close editor">{Icon.close()}</button>
      </div>
      <header className="review-head">
        <div className="mono review-meta">
          <span>Item {item.no} · {item.site}</span><span>{item.status === 'draft' ? 'Draft' : `Version ${item.version}`}</span>
        </div>
        <h2>{item.title}</h2>
        <div className="review-head-status">
          <Chip status={item.status} map={CHIP_ADMIN} />
          <button type="button" className="ch-delete review-delete" onClick={() => onDelete(item)} disabled={act.isPending}
            aria-label={`Delete item ${item.no}`} title="Delete item">
            {Icon.trash(16)}
          </button>
        </div>
        <div className="review-head-dates">
          <span>Created {dateTimeLong(item.createdAt)}</span>
          <span>Updated {dateTimeLong(item.updatedAt)}</span>
        </div>
      </header>

      <div className="review-scroll">
        {request && (
          <div className="detail-sec">
            <div className="note note-chg" style={{ marginTop: 0 }}>
              <div className="note-title">{request.threadLabel || 'Client'}{request.decision === 'rejected' ? ' rejected this version' : '’s reason'}</div>
              <p className="msg-text" style={{ color: 'inherit' }}>{request.text}</p>
            </div>
          </div>
        )}

        <div className="detail-sec">
          <label className="label" htmlFor="f-info">Update for the client</label>
          <textarea id="f-info" className="field" rows={3} value={info} onChange={edit(setInfo)} />
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12, marginTop: 14 }}>
            <div>
              <label className="label" htmlFor="f-stage">Work stage</label>
              <select id="f-stage" className="field" value={stage} onChange={edit(setStage)} style={{ padding: '0 10px' }}>
                {stages.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="f-pct">Work estimate</label>
              <div style={{ position: 'relative' }}>
                <input id="f-pct" className="field num" type="number" min="0" max="100" step="5" value={pct} onChange={edit(setPct)} style={{ paddingRight: 32 }} />
                <span aria-hidden="true" className="muted" style={{ position: 'absolute', right: 12, top: 15 }}>%</span>
              </div>
            </div>
          </div>
          {decided && (
            <>
              <label className="label" htmlFor="f-note" style={{ marginTop: 14 }}>What changed since version {item.version}</label>
              <textarea id="f-note" className="field" rows={2} value={note} onChange={edit(setNote)} placeholder="Shown to the client beside the new version" />
            </>
          )}
        </div>

        <section className="detail-sec" aria-labelledby="files-title">
          <div className="review-sec-head">
            <h3 id="files-title">Files</h3><span className="num small muted">{plural(item.files.length, 'file')}</span>
          </div>
          <FileList files={item.files} onOpen={files.setViewing} onRemove={files.remove} removing={files.removing} />
          <FilePicker onPick={files.add} progress={files.progress} errors={files.errors} />
          {files.viewing && <FileViewer file={files.viewing} files={item.files.filter((f) => f.viewable)} onClose={() => files.setViewing(null)} />}
        </section>

        {/* What clients sent as feedback: notes, links and files, newest first, apart from messages. */}
        <section className="detail-sec fb" aria-labelledby="fb-admin-title">
          <div className="review-sec-head">
            <h3 id="fb-admin-title">Client feedback</h3><span className="num small muted">{plural(item.feedback.length, 'entry', 'entries')}</span>
          </div>
          {item.feedback.length
            ? <ul className="fb-list">{[...item.feedback].reverse().map((fb) => <FeedbackEntry key={fb.id} fb={fb} perspective="admin" />)}</ul>
            : <p className="fb-intro">No feedback yet. Clients can send notes, recommendations, links and files from their view of this item.</p>}
        </section>

        <History item={item} className="detail-sec" />
      </div>

      <footer className="review-dock" aria-label="Save and submit">
        <p className={decided ? 'review-dock-note hint-warn' : 'review-dock-note'}>{HINTS[item.status](item.version)}</p>
        <div className="review-dock-actions">
          {item.status === 'draft' && (
            <>
              <button className="btn btn-s" disabled={act.isPending} onClick={() => run({ path, method: 'PATCH', body }, 'Saved')}>Save draft</button>
              <button className="btn btn-p" disabled={act.isPending} aria-busy={act.isPending} onClick={() => run({ path: path + '/submit', body }, 'Submitted to client')}>Submit for client review</button>
            </>
          )}
          {item.status === 'awaiting' && (
            <button className="btn btn-p" disabled={act.isPending} onClick={() => run({ path, method: 'PATCH', body }, 'Saved')}>Save changes</button>
          )}
          {decided && (
            <button className="btn btn-p" disabled={act.isPending} onClick={() => run({ path: path + '/resubmit', body: { ...body, changeNote: note } }, `Resubmitted as version ${item.version + 1}`)}>
              {item.status === 'approved' ? 'Save and resubmit' : `Resubmit as version ${item.version + 1}`}
            </button>
          )}
        </div>
      </footer>
    </aside>
  );
}

// Attach and remove files on an existing item. Uploads start as soon as files are picked.
function useItemFiles(item, toast) {
  const upload = useUpload();
  const act = useAction({ onError: (e) => toast(e.message) });
  const [progress, setProgress] = useState(null);
  const [errors, setErrors] = useState([]);
  const [viewing, setViewing] = useState(null);
  const [removing, setRemoving] = useState(null);
  const add = async (picked) => {
    setErrors([]);
    try {
      const failed = await upload(item.no, picked, setProgress);
      setErrors(failed);
      const ok = picked.length - failed.length;
      if (ok) toast(ok === 1 ? 'File attached' : `${ok} files attached`);
    } finally {
      setProgress(null);
    }
  };
  const remove = (f) => {
    setRemoving(f.id);
    act.mutate({ path: `/items/${item.no}/files/${f.id}`, method: 'DELETE' }, {
      onSuccess: () => toast(`${f.name} removed`),
      onSettled: () => setRemoving(null)
    });
  };
  return { add, remove, removing, progress, errors, viewing, setViewing };
}

const OTHER = '__other__';

function NewItem({ sites, stages, act, toast, onDone }) {
  const ref = useRef();
  const [f, setF] = useState({ site: sites[0] || OTHER, newSite: '', title: '', info: '', stage: 'In progress', pct: 0 });
  const [tried, setTried] = useState(false);
  // Files wait here until the item exists, then upload one by one.
  const [pending, setPending] = useState([]);
  const [progress, setProgress] = useState(null);
  const upload = useUpload();
  const tooBig = pending.filter((p) => p.size > MAX_FILE);
  const pick = (list) => setPending((cur) => [...cur, ...list.filter((n) => !cur.some((c) => c.name === n.name && c.size === n.size))]);
  useEffect(() => { ref.current?.showModal(); }, []);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const site = (f.site === OTHER ? f.newSite : f.site).trim();
  const pct = Math.min(100, Math.max(0, Math.round(Number(f.pct) || 0)));
  const missing = { site: !site, title: !f.title.trim() };
  const save = (e) => {
    e.preventDefault();
    setTried(true);
    if (missing.site || missing.title) return;
    if (tooBig.length) return;
    act.mutate({ path: '/items', body: { site, title: f.title.trim(), info: f.info, stage: f.stage, pct } }, {
      onSuccess: async (snap) => {
        const no = Math.max(...snap.items.map((i) => i.no));
        if (pending.length) {
          let failed = [];
          try {
            failed = await upload(no, pending, setProgress);
          } catch {
            return;
          }
          setProgress(null);
          if (failed.length) toast(`Item added, but ${failed.length === 1 ? `${failed[0].name} was` : `${failed.length} files were`} not attached. Open the item to try again.`);
          else toast(pending.length === 1 ? 'Item added with 1 file' : `Item added with ${pending.length} files`);
        }
        onDone(no);
      }
    });
  };
  const busy = act.isPending || !!progress;
  const close = () => ref.current.close();
  return (
    <dialog ref={ref} className="dialog sheet ni-sheet" onClose={() => onDone(null)} aria-labelledby="new-title" aria-describedby="new-sub">
      <form onSubmit={save} noValidate className="sheet-form">
        <header className="sheet-head">
          <div style={{ minWidth: 0 }}>
            <h2 id="new-title" className="sheet-title">New item</h2>
            <p id="new-sub" className="sheet-sub">Starts as a draft. The client can see it, and can decide once you submit it.</p>
          </div>
          <button type="button" className="icon-btn" onClick={close} aria-label="Close">{Icon.close(18)}</button>
        </header>

        <div className="ni-body">
        <div className="sheet-body ni-main">
          <fieldset className="site-pick" aria-invalid={tried && missing.site}>
            <legend className="label">Site</legend>
            <div className="site-options">
              {[...sites, OTHER].map((s) => {
                const logo = s === OTHER ? null : siteLogo(s);
                return (
                  <label key={s} className="site-option">
                    <input type="radio" name="n-site" value={s} checked={f.site === s} onChange={set('site')} />
                    {logo ? <img src={logo} alt="" aria-hidden="true" /> : s === OTHER && <span className="site-option-plus" aria-hidden="true">+</span>}
                    <span>{s === OTHER ? 'Other site' : s}</span>
                  </label>
                );
              })}
            </div>
            {f.site === OTHER && (
              <input className="field" aria-label="New site name" placeholder="Site name" value={f.newSite} onChange={set('newSite')} aria-invalid={tried && missing.site} autoFocus />
            )}
            {tried && missing.site && <p role="alert" className="field-err">Name the site.</p>}
          </fieldset>

          <div>
            <label className="label" htmlFor="n-title">Title</label>
            <input id="n-title" className="field" value={f.title} onChange={set('title')} aria-invalid={tried && missing.title} aria-describedby={tried && missing.title ? 'n-title-err' : undefined} autoFocus={f.site !== OTHER} />
            {tried && missing.title && <p id="n-title-err" role="alert" className="field-err">Add a title.</p>}
          </div>

          <div>
            <label className="label" htmlFor="n-info">Update for the client <span className="label-opt">Optional</span></label>
            <textarea id="n-info" className="field" rows={3} value={f.info} onChange={set('info')} placeholder="What has happened and what comes next" />
          </div>

          <div className="sheet-pair">
            <div>
              <label className="label" htmlFor="n-stage">Work stage</label>
              <select id="n-stage" className="field" value={f.stage} onChange={set('stage')}>
                {stages.filter((s) => s !== 'Submitted').map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="n-pct">Work estimate</label>
              <div className="pct-field">
                <input id="n-pct" className="field num" type="number" inputMode="numeric" min="0" max="100" step="5" value={f.pct} onChange={set('pct')} />
                <span aria-hidden="true">%</span>
              </div>
            </div>
          </div>
          <Bar pct={pct} className="bar sheet-bar" />
        </div>

        {/* The second column is the files: a full-height drop zone until something is
            picked, then a compact picker above the list. */}
        <section className={`ni-files${pending.length ? ' has-files' : ''}`} aria-labelledby="ni-files-title">
          <div className="ni-files-head">
            <h3 id="ni-files-title" className="ni-files-title">Files for review <span className="label-opt">Optional</span></h3>
            {pending.length > 0 && (
              <span className="ni-files-count num">{pending.length} {pending.length === 1 ? 'file' : 'files'} · {fileSize(pending.reduce((n, p) => n + p.size, 0))}</span>
            )}
          </div>
          <p className="ni-files-sub">The client can open, read and download these once the item is added.</p>
          <FilePicker onPick={pick} progress={progress} disabled={busy} />
          <PendingFiles files={pending} disabled={busy}
            onRemove={(i) => setPending(pending.filter((_, j) => j !== i))}
            error={(p) => (p.size > MAX_FILE ? 'over 25 MB, remove it to continue' : null)} />
        </section>
        </div>

        <footer className="sheet-foot">
          <button type="button" className="btn btn-s" onClick={close} disabled={!!progress}>Cancel</button>
          <button type="submit" className="btn btn-p" disabled={busy || tooBig.length > 0} aria-busy={busy}>{progress ? 'Uploading…' : act.isPending ? 'Adding…' : 'Add item'}</button>
        </footer>
      </form>
    </dialog>
  );
}
