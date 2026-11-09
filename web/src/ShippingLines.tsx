import { useEffect, useRef, useState } from 'react';
import { plural } from './model';
import { Icon } from './ui';
import type { FormEvent } from 'react';
import type { Action, ActionRequest } from './api';
import type { LineInfo } from '../../shared/api';

// The shipping line list: SAS adds lines, renames them (every shipment follows), and
// removes a line once no shipment is on it. Opened from "By shipping line".
export function ShippingLines({ lines, act, onClose }: { lines: LineInfo[]; act: Action; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState('');
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState('');
  // The page toast sits under the modal, so the dialog reports in its own footer.
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => { ref.current?.showModal(); }, []);

  const run = (req: ActionRequest, done: string) => act.mutate(req, {
    onSuccess: () => { setNotice({ ok: true, text: done }); },
    onError: (e) => setNotice({ ok: false, text: e.message })
  });
  const add = (e: FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (!n) return setNotice({ ok: false, text: 'Type the shipping line’s name.' });
    run({ path: '/lines', body: { name: n } }, `${n} added`);
    setName('');
    return undefined;
  };
  const rename = (l: LineInfo) => {
    const n = draft.trim();
    if (!n || n === l.name) return setEditing(null);
    run({ path: `/lines/${l.id}`, method: 'PATCH', body: { name: n } }, `Renamed to ${n}`);
    setEditing(null);
    return undefined;
  };

  return (
    <dialog ref={ref} className="dialog sheet lines-sheet" onClose={onClose} aria-labelledby="lines-title">
      <header className="sheet-head">
        <div style={{ minWidth: 0 }}>
          <h2 id="lines-title" className="sheet-title">Shipping lines</h2>
          <p className="sheet-sub">{plural(lines.length, 'line')}. RAI sees every line on the list.</p>
        </div>
        <button type="button" className="icon-btn" onClick={() => ref.current?.close()} aria-label="Close">{Icon.close(18)}</button>
      </header>

      <form className="lines-add" onSubmit={add}>
        <label className="label" htmlFor="line-new">Add a shipping line</label>
        <div className="lines-add-row">
          <input id="line-new" className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Hapag-Lloyd" autoComplete="off" maxLength={120} />
          <button className="btn btn-p" type="submit" disabled={act.isPending}>{Icon.plus()}Add</button>
        </div>
      </form>

      <ul className="lines-list">
        {lines.map((l) => (
          <li key={l.id}>
            <span className="linecard-icon" aria-hidden="true">{Icon.ship(16)}</span>
            {editing === l.id ? (
              <input className="field" aria-label={`New name for ${l.name}`} value={draft} autoFocus maxLength={120}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); rename(l); } if (e.key === 'Escape') { e.preventDefault(); setEditing(null); } }} />
            ) : (
              <span className="lines-name">{l.name}<span className="small muted num"> · {plural(l.count, 'shipment')}</span></span>
            )}
            <span className="lines-actions">
              {editing === l.id ? (
                <>
                  <button type="button" className="btn-link" onClick={() => rename(l)}>Save</button>
                  <button type="button" className="btn-link" onClick={() => setEditing(null)}>Cancel</button>
                </>
              ) : (
                <>
                  <button type="button" className="btn-link" onClick={() => { setEditing(l.id); setDraft(l.name); }}>Rename</button>
                  <button type="button" className="btn-link" disabled={l.count > 0 || act.isPending}
                    title={l.count ? 'Move or delete its shipments first' : undefined}
                    onClick={() => run({ path: `/lines/${l.id}`, method: 'DELETE' }, `${l.name} removed`)}>Remove</button>
                </>
              )}
            </span>
          </li>
        ))}
      </ul>

      <footer className="sheet-foot">
        {notice && <p role="status" className={notice.ok ? 'small ok-note' : 'small field-err'} style={{ marginRight: 'auto' }}>{notice.text}</p>}
        <button type="button" className="btn btn-s" onClick={() => ref.current?.close()}>Done</button>
      </footer>
    </dialog>
  );
}
