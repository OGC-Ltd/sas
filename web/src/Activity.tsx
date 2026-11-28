import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Icon } from './icons';
import { dateTimeLong } from './model';
import { shownText, useShownCurrency } from './currency';
import type { ActivityEntry } from '../../shared/api';

// Who a change is shown against: "You" for the viewer's own changes.
export const whoLabel = (by: string | null | undefined, me: string | null) => (by && by === me ? 'You' : by === 'backup code' ? 'Backup code' : by || 'Unknown');

// A changed field as it reads. The log keeps a dash for an empty value: a field filled in
// reads "Field: after", one emptied "Field: before → removed".
const lineOf = (line: string) => line.replace(/^([^:]+): — → /, '$1: ').replace(/ → —$/, ' → removed').replace(/(^|: )—$/, '$1');

// The activity log, newest first: who, when, what, and each changed field on its own line.
// showItem names the shipment too (the project-wide log); a shipment's own history leaves it out.
interface ActivityListProps {
  entries: ActivityEntry[];
  // The viewer's email, so their own changes read "You".
  me: string | null;
  showItem?: boolean;
  initial?: number;
  empty?: string;
  // Opened from a notice: the change it is about is marked and scrolled to.
  mark?: HistoryMark | null;
}

// The history entry holding the change a notice is about. The server folds one person's
// edits made within five minutes into a single entry and moves its time to the latest, so
// the change lives in the first entry at or after the notice (a little slack for the two
// writes), not the nearest. Notices the clock raises (due soon, free days, charges) have
// no change behind them and mark nothing.
const MARK_SLACK = 5_000;
const MARK_REACH = 6 * 60 * 60 * 1000;
const markedId = (entries: ActivityEntry[], mark?: HistoryMark | null) => {
  const t = mark?.at ? Date.parse(mark.at) : NaN;
  if (Number.isNaN(t) || (mark?.kind && !['created', 'stage', 'finalized', 'change'].includes(mark.kind))) return null;
  let best: ActivityEntry | null = null;
  for (const e of entries) {
    const at = Date.parse(e.at);
    if (at >= t - MARK_SLACK && at - t <= MARK_REACH && (!best || at < Date.parse(best.at))) best = e;
  }
  return best?.id ?? null;
};

export function ActivityList({ entries, me, showItem = false, initial = 5, empty = 'No changes recorded yet.', mark }: ActivityListProps) {
  const [all, setAll] = useState(false);
  const list = useRef<HTMLOListElement>(null);
  const marked = markedId(entries, mark);
  useShownCurrency();
  const markIndex = marked == null ? -1 : entries.findIndex((e) => e.id === marked);
  // Bring the marked change into view inside whatever scrolls the history.
  useEffect(() => {
    if (markIndex < 0) return undefined;
    if (markIndex >= initial) setAll(true);
    const t = setTimeout(() => {
      const el = list.current?.querySelector<HTMLElement>('.act-row.is-marked');
      const box = el?.closest<HTMLElement>('.hw-body, .review-scroll');
      if (!el || !box) return;
      const top = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - 16;
      box.scrollTo({ top, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }, 120);
    return () => clearTimeout(t);
  }, [mark?.seq, markIndex]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!entries.length) return <p className="small muted act-empty">{empty}</p>;
  const shown = all ? entries : entries.slice(0, initial);
  return (
    <>
      <ol className="act-list" ref={list}>
        {shown.map((e) => {
          const target = showItem && e.item ? e.item.title || null : null;
          return (
            <li key={e.id} className={e.id === marked ? 'act-row is-marked' : 'act-row'} aria-current={e.id === marked ? 'true' : undefined}>
              {e.id === marked && <span className="act-from">From the notification</span>}
              <p className="act-head">
                <b className="act-who" title={e.by}>{whoLabel(e.by, me)}</b>{' '}
                <span className="act-what">{e.action.toLowerCase()}{target ? <> <span className="act-item">{target}</span></> : null}</span>
              </p>
              {e.detail && (
                <ul className="act-detail">
                  {e.detail.split('\n').map((line, i) => <li key={i}>{lineOf(shownText(line))}</li>)}
                </ul>
              )}
              <time className="act-time" dateTime={e.at}>{dateTimeLong(e.at)}</time>
            </li>
          );
        })}
      </ol>
      {entries.length > initial && (
        <button type="button" className="gate-link act-more" onClick={() => setAll((v) => !v)}>
          {all ? 'Show fewer' : `Show all ${entries.length}`}
        </button>
      )}
    </>
  );
}

// A shipment's history that can be popped out of the editor into a panel docked on the
// left of the consignments table, so it stays in view while the fields are edited. Whether
// it is out is remembered in this browser, and the panel follows whichever shipment the
// editor has open.
// Panels that can pop out of the editor into the column on the left of the table: the
// history and the free days. Whether each is out is remembered in this browser.
export type PanelKey = 'history' | 'free';
const OUT_KEYS: Record<PanelKey, string> = { history: 'sas.historyOut', free: 'sas.freeOut' };
// The free days start docked on the left; the history starts in the editor. Either stays
// where the viewer last put it.
const DOCKED_FIRST: Record<PanelKey, boolean> = { history: false, free: true };
const loadOut = (k: PanelKey) => {
  try {
    const v = localStorage.getItem(OUT_KEYS[k]);
    return v === null ? DOCKED_FIRST[k] : v === '1';
  } catch { return DOCKED_FIRST[k]; }
};
const outState: Record<PanelKey, boolean> = { history: loadOut('history'), free: loadOut('free') };
const outSubs = new Set<() => void>();
const setPanelOut = (k: PanelKey) => (v: boolean) => {
  outState[k] = v;
  try { localStorage.setItem(OUT_KEYS[k], v ? '1' : '0'); } catch { /* private window: this visit only */ }
  for (const f of outSubs) f();
};
const setters: Record<PanelKey, (v: boolean) => void> = { history: setPanelOut('history'), free: setPanelOut('free') };
export function usePanelOut(k: PanelKey): [boolean, (v: boolean) => void] {
  const out = useSyncExternalStore((f) => { outSubs.add(f); return () => outSubs.delete(f); }, () => outState[k]);
  return [out, setters[k]];
}
export const useHistoryOut = () => usePanelOut('history');

export type HistoryMark = { at?: string; kind?: string; seq: number };

interface DetachableHistoryProps {
  entries: ActivityEntry[];
  me: string | null;
  empty: string;
  mark?: HistoryMark | null;
}

// The history section in the editor: the list itself, or a note while it is docked.
export function DetachableHistory({ entries, me, empty, mark }: DetachableHistoryProps) {
  const [out, setOut] = useHistoryOut();
  return (
    <section className="detail-sec" aria-labelledby="hist-title">
      <div className="review-sec-head">
        <h3 id="hist-title">History</h3>
        <button type="button" className="gate-link hist-toggle" onClick={() => setOut(!out)}
          title={out ? 'Put the history back in the editor' : 'Show the history beside the consignments table'}>
          {out ? 'Put back' : <>{Icon.external(13)} Pop out</>}
        </button>
      </div>
      {out
        ? <p className="small muted act-empty">The history is open beside the consignments table.</p>
        : <ActivityList entries={entries} me={me} empty={empty} mark={mark} />}
    </section>
  );
}

interface HistoryDockProps {
  title: string;
  entries: ActivityEntry[];
  me: string | null;
  empty: string;
  mark?: HistoryMark | null;
}

// The popped-out history, on the left of the consignments table.
export function HistoryDock({ title, entries, me, empty, mark }: HistoryDockProps) {
  const [, setOut] = useHistoryOut();
  return (
    <aside className="hist-dock" aria-label={`History of ${title}`}>
      <div className="hw-bar">
        <span className="hw-title"><b>History</b> <span className="hw-item">{title}</span></span>
        <button type="button" className="icon-btn" onClick={() => setOut(false)} aria-label="Put the history back in the editor" title="Put back in the editor">{Icon.close(16)}</button>
      </div>
      <div className="hw-body">
        <ActivityList entries={entries} me={me} initial={50} empty={empty} mark={mark} />
      </div>
    </aside>
  );
}
