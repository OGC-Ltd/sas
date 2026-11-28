/* Hallmark · component: notices (bell + slide-in feed) · genre: modern-minimal · theme: project tokens
 * reference: new-ui's live-feed panel — same anatomy (head with Live pill and Mark all read, sticky
 * "New" / "Earlier" groups, icon + title + time + sentence rows, unread tint with an edge bar and dot,
 * arrivals dropping in at the top), in the SAS palette.
 * states: bell — default · hover · focus · active · unread (red dot) · ringing (a notice just came);
 *         row — default · hover · focus · active · unread · arriving; panel — loading (skeleton) · empty · error
 */
// The bell in the header and the feed it opens. Notices are saved on the server and
// pushed on the live stream as they happen (see useLiveUpdates). Opening a notice reads
// that one and opens its shipment; "Mark all read" reads the lot.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNotices, useReadNotices } from './api';
import { Icon } from './icons';
import { when } from './model';
import { shownText, useShownCurrency } from './currency';
import type { Notice, NoticeKind } from '../../shared/api';

// Anything can open a shipment by its number; the page showing shipments listens. A notice
// also passes its time, so the page can mark the change in the history it came from.
const OPEN_SHIPMENT = 'sas:open-shipment';
type OpenTarget = { no: number; at?: string; kind?: NoticeKind; text?: string };
export const openShipment = (no: number, at?: string, kind?: NoticeKind, text?: string) => window.dispatchEvent(new CustomEvent<OpenTarget>(OPEN_SHIPMENT, { detail: { no, at, kind, text } }));
// A page that answers a notice with a pop-up over the feed (the client's update letter)
// keeps the feed open behind it, so the next notice is one click away.
let keepFeed = 0;
export function useOpenShipment(open: (no: number, at?: string, kind?: NoticeKind, text?: string) => void, opts: { keepFeed?: boolean } = {}) {
  const latest = useRef(open);
  latest.current = open;
  useEffect(() => {
    if (!opts.keepFeed) return undefined;
    keepFeed++;
    return () => { keepFeed--; };
  }, [opts.keepFeed]);
  useEffect(() => {
    const go = (e: Event) => { const d = (e as CustomEvent<OpenTarget>).detail; latest.current(d.no, d.at, d.kind, d.text); };
    window.addEventListener(OPEN_SHIPMENT, go);
    return () => window.removeEventListener(OPEN_SHIPMENT, go);
  }, []);
}

const KIND: Record<NoticeKind, { icon: () => JSX.Element; label: string }> = {
  created: { icon: () => Icon.box(16), label: 'New shipment' },
  due_soon: { icon: () => Icon.clock(16), label: 'Due soon' },
  finalized: { icon: () => Icon.flag(16), label: 'Finalised' },
  stage: { icon: () => Icon.chevronRight(16), label: 'New stage' },
  free_days: { icon: () => Icon.clock(16), label: 'Free days' },
  change: { icon: () => Icon.swap(16), label: 'Updated' },
  charges: { icon: () => Icon.clock(16), label: 'Demurrage and storage' }
};
// Rows of a first opening that fade in one after another; the rest arrive at once.
const STAGGER_MAX = 8;

// The bell, in a page header. The feed opens just below that header.
export function NoticeBell() {
  const [open, setOpen] = useState(false);
  const [top, setTop] = useState(64);
  const q = useNotices();
  const unread = q.data?.unread ?? 0;
  const bell = useRef<HTMLButtonElement>(null);
  // A notice that arrives while the page is open rings the bell once.
  const [ring, setRing] = useState(false);
  const newest = q.data?.items[0]?.id ?? 0;
  const lastNewest = useRef(newest);
  useEffect(() => {
    if (lastNewest.current && newest > lastNewest.current) {
      setRing(true);
      const t = setTimeout(() => setRing(false), 900);
      lastNewest.current = newest;
      return () => clearTimeout(t);
    }
    lastNewest.current = newest;
    return undefined;
  }, [newest]);

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) requestAnimationFrame(() => bell.current?.focus());
  };
  return (
    <>
      <button ref={bell} type="button" className={`nb-bell${ring ? ' is-ringing' : ''}`} onClick={() => {
          const header = bell.current?.closest('header');
          if (header) setTop(Math.max(0, Math.round(header.getBoundingClientRect().bottom)));
          setOpen((v) => !v);
        }}
        aria-expanded={open} aria-controls="nb-feed" aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
        title="Notifications">
        {Icon.bell(18)}
        {unread > 0 && <span className="nb-dot" aria-hidden="true" />}
      </button>
      {createPortal(<NoticeFeed open={open} top={top} anchor={bell} onClose={close} />, document.body)}
    </>
  );
}

function SkeletonRows({ n }: { n: number }) {
  return (
    <>
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className="nb-skeleton" aria-hidden="true">
          <span className="nb-sk-icon" />
          <span className="nb-sk-lines"><span /><span /></span>
        </div>
      ))}
    </>
  );
}

interface FeedProps {
  open: boolean;
  top: number;
  anchor: React.RefObject<HTMLButtonElement>;
  onClose: (refocus: boolean) => void;
}

function NoticeFeed({ open, top, anchor, onClose }: FeedProps) {
  const q = useNotices();
  const read = useReadNotices();
  const panel = useRef<HTMLElement>(null);
  useShownCurrency();
  const items = q.data?.items ?? [];
  const through = q.data?.through ?? 0;
  const unread = q.data?.unread ?? 0;
  const isNew = (n: Notice) => n.id > through;
  const firstOld = items.findIndex((n) => !isNew(n));

  // While closed the feed is out of the tab order and the accessibility tree.
  useEffect(() => { if (panel.current) panel.current.inert = !open; }, [open]);
  // Escape or a press outside closes it.
  useEffect(() => {
    if (!open) return undefined;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('dialog[open]')) onClose(true); };
    const away = (e: PointerEvent) => {
      const t = e.target as Node;
      // A press inside a dialog over the feed (the update letter) is not a press outside it.
      if ((t as Element).closest?.('dialog[open]')) return;
      if (!panel.current?.contains(t) && !anchor.current?.contains(t)) onClose(false);
    };
    window.addEventListener('keydown', key);
    document.addEventListener('pointerdown', away);
    return () => { window.removeEventListener('keydown', key); document.removeEventListener('pointerdown', away); };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  /* How each row entered. `seen` holds every id already drawn: an id newer than all of
     them arrived live and drops in at the top; on a fresh opening the rows fade up in a
     short stagger. Committed after paint, so a row animates once. */
  const seen = useRef(new Set<number>());
  const newestDrawn = useRef(0);
  const entry = useMemo(() => {
    const out = new Map<number, { kind: 'arrive' } | { kind: 'append'; i: number }>();
    if (!open) return out;
    const first = seen.current.size === 0;
    let appended = 0;
    for (const n of items) {
      if (seen.current.has(n.id)) continue;
      if (!first && n.id > newestDrawn.current) out.set(n.id, { kind: 'arrive' });
      else out.set(n.id, { kind: 'append', i: Math.min(appended++, STAGGER_MAX) });
    }
    return out;
  }, [items, open]);
  useLayoutEffect(() => {
    if (!open) return;
    for (const id of entry.keys()) seen.current.add(id);
    for (const n of items) if (n.id > newestDrawn.current) newestDrawn.current = n.id;
  }, [entry, items, open]);
  // A closed feed starts over: the next opening replays the stagger.
  useEffect(() => {
    if (open) return;
    seen.current = new Set();
    newestDrawn.current = 0;
  }, [open]);

  const activate = (n: Notice) => {
    if (!n.read) read.mutate(n.id);
    if (!keepFeed) onClose(false);
    openShipment(n.no, n.at, n.kind, n.text);
  };
  const now = Date.now();
  const sub = unread > 0 ? `${unread} new` : items.length ? 'All caught up' : 'Shipment updates as they happen';

  return (
    <aside ref={panel} id="nb-feed" className={`nb-feed${open ? ' is-open' : ''}`} style={{ top }} aria-label="Notifications" aria-hidden={!open}>
      <div className="nb-top">
        <div className="nb-heading">
          <h2 className="nb-title">
            Notifications
            {open && <span className="nb-live" title="Updates as they happen"><span />Live</span>}
          </h2>
          <p className="nb-sub">{sub}</p>
        </div>
        <div className="nb-top-actions">
          {unread > 0 && (
            <button type="button" className="nb-mark-read" onClick={() => read.mutate(undefined)} disabled={read.isPending}>Mark all read</button>
          )}
          <button type="button" className="nb-close" onClick={() => onClose(true)} aria-label="Close notifications" title="Close">{Icon.close(18)}</button>
        </div>
      </div>

      <div className="nb-list" role="feed" aria-busy={q.isPending}>
        {q.isPending && <SkeletonRows n={5} />}
        {q.isError && !q.data && (
          <div className="nb-empty" role="alert">
            <p className="nb-empty-title">Couldn&apos;t load notifications</p>
            <p>{q.error.message}</p>
            <button type="button" className="nb-more" onClick={() => q.refetch()}>Try again</button>
          </div>
        )}
        {q.data && items.length === 0 && (
          <div className="nb-empty">
            <span className="nb-empty-icon" aria-hidden="true">{Icon.bellCheck(24)}</span>
            <p className="nb-empty-title">No notifications yet</p>
            <p>New shipments, shipments due within 3 days and finished shipments show here as they happen.</p>
          </div>
        )}
        {items.map((n, i) => {
          const fresh = !n.read;
          const e = entry.get(n.id);
          const heading = i === 0 && isNew(n) ? `New · ${items.filter(isNew).length}` : i === firstOld && firstOld > 0 ? 'Earlier' : null;
          const kind = KIND[n.kind];
          return (
            <div key={n.id} role="article" aria-label={`${kind.label}: ${n.title}, ${when(n.at, now)}`}>
              {heading && <div className={`nb-group${i === 0 && isNew(n) ? ' is-new' : ''}`}>{heading}</div>}
              <button type="button"
                className={[
                  'nb-item', `nb-item--${n.kind}`, fresh ? 'is-unread' : '',
                  e?.kind === 'arrive' ? 'is-arriving' : '', e?.kind === 'append' ? 'is-appending' : ''
                ].filter(Boolean).join(' ')}
                style={e?.kind === 'append' ? { '--i': e.i } : undefined}
                onClick={() => activate(n)}>
                <span className="nb-icon" aria-hidden="true">{kind.icon()}</span>
                <span className="nb-body">
                  <span className="nb-row1">
                    <span className="nb-name">{n.title}</span>
                    <time className="nb-time" dateTime={n.at}>{when(n.at, now)}</time>
                  </span>
                  <span className="nb-msg">{shownText(n.text)}</span>
                  <span className="nb-meta">{kind.label} · {n.site}</span>
                </span>
                {fresh && <span className="nb-unread-dot" aria-label="Unread" />}
              </button>
            </div>
          );
        })}
        {items.length > 0 && (
          <div className="nb-end">{Icon.check(14)} That is everything · {items.length === 1 ? '1 notification' : `${items.length} notifications`}</div>
        )}
      </div>
    </aside>
  );
}
