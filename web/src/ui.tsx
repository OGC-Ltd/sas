import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { useLogout, fileUrl } from './api';
import { Icon, svg } from './icons';
import { NoticeBell } from './Notifications';
import { appNav } from './nav';
import { DISPLAY_CURRENCIES, setCurrency, shownTotals, useCurrency } from './currency';
import type { UploadFailure, UploadProgress } from './api';
import { plural, overview, lineStats, when, phaseOf, stageIndex, stepLabel, isOverdue, chargeTotals, money, moneyList, dateRange, day, dayShort, etaLabel, CHARGE_KINDS, COSTS, costOf, costTotals } from './model';
import type { CostKey } from './model';
import { darToday, fees } from '../../shared/fees';
import type { Fees, StageClock } from '../../shared/fees';
import type { Charge, FileInfo, Fx, Item, PresenceState } from '../../shared/api';

export { Icon } from './icons';

// The SAS mascot, a hairline, then the company name over what this page is.
export function Brand({ context }: { context: ReactNode }) {
  return (
    <div className="brand">
      <img src="/up.webp" alt="" aria-hidden="true" />
      <span className="brand-rule" aria-hidden="true" />
      <div className="brand-text">
        <span className="brand-name">SAS <b>Logistics</b></span>
        <span className="brand-context">{context}</span>
      </div>
    </div>
  );
}

// Which view this session opened.
export function Access({ role }: { role: string }) {
  return (
    <span className="access" aria-label={`${role} view, signed in`}>
      <span className="access-role">
        <span className="access-icon" aria-hidden="true">{Icon.lock(12)}</span>
        <span aria-hidden="true">{role}</span>
      </span>
      <span className="access-scope" aria-hidden="true">Signed in</span>
    </span>
  );
}

export function Header({ role, crumb, fx }: { role: string; crumb?: string; fx?: Fx | null }) {
  return (
    <header className="topbar">
      <div className="wrap topbar-inner">
        <Brand context={<>Shipment tracker for RAI{crumb && <span className="hide-sm"> · {crumb}</span>}</>} />
        <div className="topbar-actions"><TrackButton /><CurrencyPicker fx={fx} /><NoticeBell /><Access role={role} /><LogoutButton /></div>
      </div>
    </header>
  );
}

// The currency every amount is shown in. Hidden until the server has rates.
export function CurrencyPicker({ fx }: { fx?: Fx | null }) {
  const code = useCurrency(fx);
  if (!fx) return null;
  const n = (v: number) => v.toLocaleString('en-US', { maximumFractionDigits: 2 });
  const rates = `1 USD = ${n(fx.rates.KES)} KES = ${n(fx.rates.TZS)} TZS`;
  return (
    <label className="fx-pick" title={`${rates} · updated ${day(fx.fetchedAt.slice(0, 10))}`}>
      <span className="sr-only">Show amounts in</span>
      <select value={code} onChange={(e) => setCurrency(e.target.value)}>
        {DISPLAY_CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
      </select>
    </label>
  );
}

// Opens public tracking (/t) for anyone signed in: the tracking box, Back returns here.
export function TrackButton() {
  return (
    <a href="/t" className="btn top-btn" onClick={(e) => { e.preventDefault(); appNav('/t'); }} title="Track a shipment">
      {Icon.search(14)}<span>Track</span>
    </a>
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

// Page foot: the view's guidance note first, then the ownership line.
export function Footer({ note, lock = false }: { note?: ReactNode; lock?: boolean }) {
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
          <p><span aria-label={`Copyright ${year}`}>© {year}</span> SAS Logistics Ltd · Serving through safety</p>
        </div>
      </div>
    </footer>
  );
}

// Which shipping-line groups are folded. Each visit opens on the first line, the rest folded.
export function useCollapsed(sites: string[]) {
  const [closed, setClosed] = useState(() => sites.slice(1));
  return {
    isOpen: (site: string) => !closed.includes(site),
    toggle: (site: string) => setClosed((c) => (c.includes(site) ? c.filter((x) => x !== site) : [...c, site])),
    expand: (list: string[]) => setClosed((c) => c.filter((x) => !list.includes(x))),
    collapse: (list: string[]) => setClosed((c) => [...new Set([...c, ...list])])
  };
}
export type Collapsed = ReturnType<typeof useCollapsed>;

interface GroupHeadProps {
  site: string;
  open: boolean;
  onToggle: (site: string) => void;
  // The id of the list this header folds.
  controls: string;
  className?: string;
  children: ReactNode;
}

// Folding header for a shipping-line group. The whole bar is the control.
export function GroupHead({ site, open, onToggle, controls, className = 'group-head', children }: GroupHeadProps) {
  return (
    <button type="button" className={className} aria-expanded={open} aria-controls={controls} onClick={() => onToggle(site)}>
      <span className="group-chevron" aria-hidden="true">{Icon.chevronDown(16)}</span>
      {children}
    </button>
  );
}

// "Collapse all" while any shown group is open, otherwise "Expand all". Hidden for a single group.
export function FoldAll({ sites, collapsed }: { sites: string[]; collapsed: Collapsed }) {
  if (sites.length < 2) return null;
  const anyOpen = sites.some(collapsed.isOpen);
  return (
    <button type="button" className="btn-link fold-all" onClick={() => (anyOpen ? collapsed.collapse(sites) : collapsed.expand(sites))}>
      {anyOpen ? 'Collapse all' : 'Expand all'}
    </button>
  );
}

// The phase a shipment is in, as a small coloured tag; overdue wins.
export function PhaseTag({ stages, it }: { stages: string[]; it: Item }) {
  if (isOverdue(stages, it)) return <span className="chip chip-overdue">Overdue</span>;
  const p = phaseOf(stages, it);
  return <span className={`chip chip-${p.key}`}>{p.label}</span>;
}

interface ShipmentRowProps {
  it: Item;
  stages: string[];
  showLine?: boolean;
  current?: boolean;
  onPick: (no: number) => void;
  // A search matched a field the row does not show (the exit truck, container or tag).
  hit?: string | null;
}

// One shipment in a list: consignment number and status, its stage with progress, then phase and dates.
export function ShipmentRow({ it, stages, showLine, current, onPick, hit }: ShipmentRowProps) {
  return (
    <button className="row" data-no={it.no} onClick={() => onPick(it.no)} aria-current={current}>
      <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <span className="row-title"><span className="consignment">{it.title}</span>{showLine && <span className="row-line">{it.site}</span>}</span>
        <span className="row-meta">{it.location && <b className="ink2">{it.location} · </b>}{it.info || 'No status update yet'}</span>
        {hit && <span className="row-hit">{hit}</span>}
      </span>
      <span className="c-work">
        <span className="c-work-top"><span className="c-stage">{it.stage}</span><span className="num">{stageIndex(stages, it) + 1}/{stages.length}</span></span>
        <Bar pct={it.pct} />
      </span>
      <span className="c-rev">
        <PhaseTag stages={stages} it={it} />
        <span className="row-dates num">{dateRange(it)}</span>
        <span className="row-eta num">{etaLabel(it)}</span>
      </span>
    </button>
  );
}

// Searching the shipments. Every word typed must be found in one of a shipment's fields;
// a word is also tried with spaces, dashes and slashes taken out of both sides, so
// "mscu 179", "MSCU-179" and "mscu179" all find MSCU1790481, and "kda123" finds KDA 123X.
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
type SearchField = { label: string; shown: boolean; get: (i: Item, stages: string[]) => string | null };
const SEARCH_FIELDS: SearchField[] = [
  { label: 'Consignment', shown: true, get: (i) => i.title },
  { label: 'Shipping line', shown: true, get: (i) => i.site },
  { label: 'Status', shown: true, get: (i) => i.info },
  { label: 'Location', shown: true, get: (i) => i.location },
  { label: 'Stage', shown: true, get: (i, st) => `stage ${stageIndex(st, i) + 1} ${i.stage}` },
  { label: 'Phase', shown: true, get: (i, st) => phaseOf(st, i).label },
  { label: 'Overdue', shown: true, get: (i, st) => (isOverdue(st, i) ? 'overdue late' : null) },
  { label: 'Truck', shown: false, get: (i) => i.exitPlate },
  { label: 'Container', shown: false, get: (i) => i.exitContainer },
  { label: 'Tag', shown: false, get: (i) => i.exitTag }
];
const fieldHas = (value: string, word: string) => {
  const v = value.toLowerCase();
  if (v.includes(word)) return true;
  const w = squash(word);
  return w.length > 0 && squash(value).includes(w);
};

export function useShipmentSearch(stages: string[]) {
  const [q, setQ] = useState('');
  // "stage 9" (or "stage9") is one term: the shipment at stage 9, not any 9 anywhere.
  const stageNos: number[] = [];
  const rest = q.toLowerCase().replace(/\bstage\s*(\d{1,2})\b/g, (_, n: string) => { stageNos.push(Number(n)); return ' '; });
  const words = rest.trim().split(/\s+/).filter(Boolean);
  const atStage = (i: Item) => stageNos.every((n) => stageIndex(stages, i) + 1 === n);
  const fieldsFor = (i: Item, word: string) => SEARCH_FIELDS.filter((f) => { const v = f.get(i, stages); return !!v && fieldHas(v, word); });
  return {
    q,
    setQ,
    clear: () => setQ(''),
    active: words.length > 0 || stageNos.length > 0,
    match: (i: Item) => atStage(i) && words.every((w) => fieldsFor(i, w).length > 0),
    // The first field the row does not show that a word matched, and nothing the row shows
    // matched that word: "Container MSKU 554210 3".
    hit: (i: Item) => {
      for (const w of words) {
        const fs = fieldsFor(i, w);
        if (fs.length && fs.every((f) => !f.shown)) return `${fs[0].label} ${fs[0].get(i, stages)}`;
      }
      return null;
    }
  };
}
export type ShipmentSearchState = ReturnType<typeof useShipmentSearch>;

interface ShipmentSearchProps {
  search: ShipmentSearchState;
  // Matches in the table as it is filtered, and matches the tab, stage, cost or line hides.
  shown: number;
  elsewhere: number;
  onShowAll: () => void;
}

// The search box over the shipments table. "/" jumps to it from anywhere outside a field;
// Escape empties it.
export function ShipmentSearch({ search, shown, elsewhere, onShowAll }: ShipmentSearchProps) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      if ((e.target as HTMLElement | null)?.closest('input, textarea, select, [contenteditable="true"], dialog[open]')) return;
      e.preventDefault();
      input.current?.focus();
      input.current?.select();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  return (
    <div className="ship-search" role="search">
      <label className="ship-search-box">
        <span className="ship-search-icon" aria-hidden="true">{Icon.search(16)}</span>
        <span className="sr-only">Search shipments</span>
        <input ref={input} type="search" className="field" value={search.q} autoComplete="off" spellCheck={false}
          placeholder="Search consignment, container, truck, location or status"
          onChange={(e) => search.setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Escape' && search.q) { e.preventDefault(); e.stopPropagation(); search.clear(); } }} />
        {!search.q && <kbd className="ship-search-key" aria-hidden="true">/</kbd>}
      </label>
      {search.active && (
        <p className="ship-search-sum" aria-live="polite">
          <span className="num">{shown === 0 ? 'No matches' : shown === 1 ? '1 match' : `${shown} matches`}</span>
          {elsewhere > 0 && (
            <button type="button" className="gate-link" onClick={onShowAll}>
              Show {elsewhere === 1 ? '1 more' : `${elsewhere} more`} outside this view
            </button>
          )}
        </p>
      )}
    </div>
  );
}

// Stage progress bar.
export function Bar({ pct, className = 'bar', style }: { pct: number; className?: string; style?: CSSProperties }) {
  return <span className={className} style={style}><span style={{ width: `${pct}%` }} /></span>;
}

// Where every shipment stands: a tile per phase, the phase bar with charges due, then one card per shipping line.
// One stage picked on the stage strip (or none). Picking a stage clears the phase tab.
export function useStageFilter(onPick?: () => void) {
  const [stage, setStage] = useState<string | null>(null);
  return {
    stage,
    toggle: (s: string) => { setStage((cur) => (cur === s ? null : s)); onPick?.(); },
    clear: () => setStage(null),
    match: (i: Item) => !stage || i.stage === stage
  };
}
export type StageFilter = ReturnType<typeof useStageFilter>;

// One cost picked on the cost tiles (or none): only shipments with that cost show.
export function useCostFilter() {
  const [cost, setCost] = useState<CostKey | null>(null);
  return {
    cost,
    toggle: (k: CostKey) => setCost((cur) => (cur === k ? null : k)),
    clear: () => setCost(null),
    match: (i: Item) => !cost || costOf(i, cost).length > 0,
    label: COSTS.find((c) => c.key === cost)?.label ?? null
  };
}
export type CostFilter = ReturnType<typeof useCostFilter>;

// The four totals across every shipment. Picking one shows only the shipments that carry it.
function CostTiles({ items, costFilter }: { items: Item[]; costFilter?: CostFilter }) {
  const today = darToday();
  return (
    <div className="cost-tiles" role={costFilter ? 'group' : undefined} aria-label="Totals due">
      {COSTS.map((c) => {
        const totals = costTotals(items, c.key, today);
        const n = items.filter((i) => costOf(i, c.key, today).length > 0).length;
        const on = costFilter?.cost === c.key;
        const body = (
          <>
            <span className="cost-tile-label">{c.label}{on && <span className="cost-tile-on">{Icon.check(12)} Showing</span>}</span>
            <span className="cost-tile-value num">{totals.length ? shownTotals(totals).map(([cur, v]) => <span key={cur}>{money(v, cur)}</span>) : null}</span>
            <span className="small muted">{n ? `On ${plural(n, 'shipment')}` : 'None yet'}</span>
          </>
        );
        return costFilter
          ? <button key={c.key} type="button" className="card cost-tile" aria-pressed={on} disabled={!n && !on} onClick={() => costFilter.toggle(c.key)}
              title={on ? 'Show every shipment again' : `Show only shipments with ${c.label.toLowerCase()}`}>{body}</button>
          : <div key={c.key} className="card cost-tile">{body}</div>;
      })}
    </div>
  );
}

interface StageStripProps {
  stages: string[];
  items: Item[];
  filter: SiteFilter;
  stageFilter: StageFilter;
  // The shipment picked in the list: the strip then shows only where it stands.
  picked?: Item | null;
  onUnpick?: () => void;
  phone?: boolean;
}

// The stages left to right with how many shipments sit at each: those on the selected
// lines, or only the picked shipment when one is picked (and its line is in view).
export function StageStrip({ stages, items, filter, stageFilter, picked, onUnpick, phone }: StageStripProps) {
  const one = picked && filter.match(picked.site) ? picked : null;
  const onLines = one ? [one] : items.filter((i) => filter.match(i.site));
  // How far the picked shipment has come: the line up to its stage is drawn in amber.
  const reached = one ? stageIndex(stages, one) : -1;
  return (
    <section className="stagestrip-wrap" aria-labelledby="ss-title">
      <div className="sites-head">
        <h3 id="ss-title" className="section-title" style={{ margin: 0 }}>Stage</h3>
        <span className="sites-head-tools">
          {one && (
            <button type="button" className="ss-picked btn-s" onClick={onUnpick} aria-label={`Showing ${one.title} only. Show every shipment`} title="Show every shipment">
              <span className="ss-picked-name">{one.title}</span>{Icon.close(14)}
            </button>
          )}
          <button className="filter-all btn-s" aria-pressed={!stageFilter.stage} onClick={stageFilter.clear}>All stages</button>
        </span>
      </div>
      <div className="stagestrip-scroll">
        {/* Keyed by the picked shipment, so each pick draws its amber line again from stage 1. */}
        <ol className="stagestrip" key={one ? one.no : 'all'}>
          {stages.map((s, i) => {
            const n = onLines.filter((it) => it.stage === s).length;
            const on = stageFilter.stage === s;
            const ph = phaseOf(stages, { stage: s });
            return (
              <li key={s} className={[n ? 'ss-has' : '', i <= reached ? 'ss-reached' : '', i === reached ? 'ss-now' : '', ph.key === 'transit' ? 'is-ocean' : '', i === stages.length - 1 ? 'is-final' : ''].filter(Boolean).join(' ') || undefined} style={{ '--i': i }}>
                <button type="button" aria-pressed={on} onClick={() => stageFilter.toggle(s)} title={`${i + 1}. ${s}: ${plural(n, 'shipment')}`}
                  aria-label={`Stage ${i + 1}, ${s}: ${plural(n, 'shipment')}${on ? '. Selected' : ''}`}>
                  <span className="ss-dot num" aria-hidden="true" style={{ '--ph': ph.color }}>{i + 1}</span>
                  <span className="ss-name">{s}</span>
                  <span className="ss-count num">{n ? plural(n, 'shipment') : ''}</span>
                </button>
              </li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}

// Shipping line cards as a carousel: four in view, arrows (or a swipe) for the rest.
// Cards glide in from the side being scrolled toward, one after another, with their bars
// filling; a slim track under the row follows where in the list you are.
function LineCarousel({ children, count }: { children: ReactNode; count: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const lastLeft = useRef(0);
  const dir = useRef(1);
  const [edge, setEdge] = useState({ start: true, end: true });
  const [track, setTrack] = useState({ share: 1, along: 0 });
  const measure = () => {
    const el = ref.current;
    if (!el) return;
    if (el.scrollLeft !== lastLeft.current) dir.current = el.scrollLeft > lastLeft.current ? 1 : -1;
    lastLeft.current = el.scrollLeft;
    setEdge({ start: el.scrollLeft <= 2, end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 2 });
    // The track: the thumb is the share of lines in view, moved by how far along the row is.
    const share = el.scrollWidth ? el.clientWidth / el.scrollWidth : 1;
    const along = el.scrollWidth > el.clientWidth ? el.scrollLeft / (el.scrollWidth - el.clientWidth) : 0;
    setTrack({ share, along });
  };
  useEffect(() => {
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [count]);
  // A card animates as it comes into view: on load, and each time a scroll brings it in.
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return undefined;
    let batch = 0;
    let reset = 0;
    const io = new IntersectionObserver((seen) => {
      if (still()) return;
      const ease = 'cubic-bezier(0.2, 0, 0, 1)';
      for (const e of seen) {
        const card = e.target as HTMLElement;
        if (!e.isIntersecting) { card.dataset.out = '1'; continue; }
        if (card.dataset.in && !card.dataset.out) continue;
        card.dataset.in = '1';
        delete card.dataset.out;
        const delay = Math.min(batch++, 5) * 70;
        card.animate([{ transform: `translateX(${dir.current * 28}px)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 420, delay, easing: ease, fill: 'backwards' });
        card.querySelector('.bar > span')?.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: 560, delay: delay + 140, easing: ease, fill: 'backwards' });
      }
      clearTimeout(reset);
      reset = window.setTimeout(() => { batch = 0; }, 120);
    }, { root: el, threshold: 0.5 });
    for (const card of el.children) io.observe(card);
    return () => { io.disconnect(); clearTimeout(reset); };
  }, [count]);
  const slide = (d: number) => ref.current?.scrollBy({ left: d * ref.current.clientWidth, behavior: still() ? 'auto' : 'smooth' });
  return (
    <div className="lines-carousel">
      {!edge.start && <button type="button" className="lines-arrow lines-prev" onClick={() => slide(-1)} aria-label="Previous shipping lines">{Icon.chevronLeft(18)}</button>}
      <div className="lines" ref={ref} onScroll={measure} role="group" aria-label="Shipping lines">{children}</div>
      {!edge.end && <button type="button" className="lines-arrow lines-next" onClick={() => slide(1)} aria-label="More shipping lines">{svg(18, <path d="M9 6l6 6-6 6" />, { strokeWidth: 2 })}</button>}
      {!(edge.start && edge.end) && <span className="lines-track" aria-hidden="true"><span style={{ width: `${track.share * 100}%`, transform: `translateX(${track.along * (1 / track.share - 1) * 100}%)` }} /></span>}
    </div>
  );
}

interface OverviewProps {
  items: Item[];
  stages: string[];
  sites: string[];
  filter: SiteFilter;
  stageFilter?: StageFilter;
  costFilter?: CostFilter;
  // The team's "Add or edit lines"; RAI has none.
  onManageLines?: () => void;
  // The shipment picked in the list, so the stage strip shows only it.
  picked?: Item | null;
  onUnpick?: () => void;
  phone?: boolean;
}

// Motion is skipped for anyone who asked for less, and while the tab is hidden (the browser
// pauses animation frames there, so a count would stall short of the real number).
const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches || document.hidden;

// A phase count that runs up to its value when the page loads and from the old value to the
// new one when a shipment moves. The real number is always set at the end, frames or not.
function CountUp({ value, ms = 700 }: { value: number; ms?: number }) {
  const [shown, setShown] = useState(() => (still() ? value : 0));
  const at = useRef(shown);
  const el = useRef<HTMLSpanElement>(null);
  const loaded = useRef(false);
  useEffect(() => {
    const from = at.current;
    const changed = loaded.current && from !== value;
    loaded.current = true;
    if (from === value) return undefined;
    const set = (v: number) => { at.current = v; setShown(v); };
    if (still()) { set(value); return undefined; }
    // A change after load also lifts the number once, so the eye finds the tile that moved.
    if (changed) el.current?.animate([{ transform: 'translateY(-4px)', opacity: 0.4 }, { transform: 'none', opacity: 1 }], { duration: 320, easing: 'cubic-bezier(0.2, 0, 0, 1)' });
    const start = performance.now();
    let raf = 0;
    const tick = (t: number) => {
      const k = Math.min(1, (t - start) / ms);
      set(Math.round(from + (value - from) * (1 - (1 - k) ** 3)));
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    const end = setTimeout(() => { cancelAnimationFrame(raf); set(value); }, ms + 120);
    return () => { cancelAnimationFrame(raf); clearTimeout(end); };
  }, [value, ms]);
  return <span ref={el} className="count-up">{shown}</span>;
}

type Seg = { key: string; label: string; count: number; color: string };

// The phase bar. On load each phase grows in from the left, one after another; when a
// shipment moves, every segment slides and stretches from where it was to where it now is.
// Positions are layout boxes as shares of the bar (offsetLeft and offsetWidth ignore any
// animation still playing, and shares survive the bar changing width), then played back
// with transforms only. A segment's change is capped, so a bad reading cannot fling it.
type Box = { x: number; w: number };
function PhaseStack({ segs, total }: { segs: Seg[]; total: number }) {
  const box = useRef<HTMLDivElement>(null);
  const last = useRef<Map<string, Box> | null>(null);
  const sig = segs.map((s) => `${s.key}:${s.count}`).join(',');
  useLayoutEffect(() => {
    const bar = box.current;
    if (!bar || !bar.offsetWidth) return;
    const spans = [...bar.children] as HTMLElement[];
    const W = bar.offsetWidth;
    const now = new Map<string, Box>(spans.map((el) => [el.dataset.key!, { x: el.offsetLeft / W, w: el.offsetWidth / W }]));
    const before = last.current;
    last.current = now;
    if (still()) return;
    const ease = 'cubic-bezier(0.2, 0, 0, 1)';
    spans.forEach((el, i) => {
      const was = before?.get(el.dataset.key!);
      const to = now.get(el.dataset.key!)!;
      if (!before) {
        el.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: 520, delay: 120 + i * 110, easing: ease, fill: 'backwards' });
        return;
      }
      if (was && Math.abs(was.x - to.x) < 0.002 && Math.abs(was.w - to.w) < 0.002) return;
      // A redraw while the first grow-in is still playing leaves it to finish.
      if (el.getAnimations().some((a) => a.playState === 'running')) return;
      if (!was || !to.w) {
        el.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: 420, easing: ease });
        return;
      }
      const scale = Math.min(4, Math.max(0.25, was.w / to.w));
      const dx = (was.x - to.x) * W;
      el.animate([{ transform: `translateX(${dx}px) scaleX(${scale})` }, { transform: 'none' }], { duration: 480, easing: ease });
    });
  }, [sig]);
  return (
    <div ref={box} className="stack" role="img" aria-label={'Shipments by phase: ' + segs.map((s) => `${s.label} ${s.count}`).join(', ')}>
      {segs.map((s) => <span key={s.key} data-key={s.key} title={`${s.label}: ${s.count} of ${total}`} style={{ flex: `${s.count} 1 0`, background: s.color }} />)}
    </div>
  );
}

export function Overview({ items, stages, sites, filter, stageFilter, costFilter, onManageLines, picked, onUnpick, phone = false }: OverviewProps) {
  const ov = overview(stages, items);
  const cards = lineStats(items, sites);
  return (
    <section aria-labelledby="ov-title" className="ov-wrap">
      <h2 id="ov-title" className="section-title">Where every shipment stands</h2>
      <CostTiles items={items} costFilter={costFilter} />
      <div className="ov">
        <div className="card tile tile-total">
          <div className="tile-label"><span>Shipments tracked</span></div>
          <div className="tile-value num"><CountUp value={ov.total} /></div>
          <div className="small">On {plural(sites.length, 'shipping line')}{ov.overdue ? ` · ${ov.overdue} overdue` : ''}</div>
        </div>
        {ov.phases.map((p) => (
          <div key={p.key} className="card tile">
            <div className="tile-label"><span className="dot" aria-hidden="true" style={{ background: p.color }} /><span>{p.label}</span></div>
            <div className="tile-value num"><CountUp value={p.count} /></div>
          </div>
        ))}
      </div>
      {/* Only with shipments to show: an empty bar says nothing. Phases with none are left out of it. */}
      {ov.segs.length > 0 && (
        <div className="card status-card">
          <div className="status-card-head">
            <span style={{ fontWeight: 600 }}>Shipments by phase</span>
            {ov.overdue > 0 && <span className="muted">{plural(ov.overdue, 'shipment')} past the finish date</span>}
          </div>
          <PhaseStack segs={ov.segs} total={ov.total} />
        </div>
      )}
      {sites.length > 0 && (
        <>
          <div className="sites-head">
            <h3 className="section-title" style={{ margin: 0 }}>Shipping line</h3>
            <span className="sites-head-tools">
              {onManageLines && <button className="btn btn-s lines-manage" onClick={onManageLines} aria-haspopup="dialog">{Icon.plus()}Add or edit lines</button>}
              <button className="filter-all btn-s" aria-pressed={filter.all} onClick={filter.clear}>All lines</button>
            </span>
          </div>
          <LineCarousel count={cards.length}>
            {cards.map((c) => {
              const on = filter.has(c.site);
              return (
                <button key={c.site} className="linecard" aria-pressed={on} onClick={() => filter.toggle(c.site)}
                  aria-label={`${c.site}, ${plural(c.total, 'shipment')}${on ? '. Selected' : ''}`}>
                  <span className="sitecard-check" aria-hidden="true">{on && Icon.check(12)}</span>
                  <span className="linecard-top"><span className="linecard-icon" aria-hidden="true">{Icon.ship(18)}</span><span className="linecard-name">{c.site}</span></span>
                  <span className="linecard-count num">{plural(c.total, 'shipment')}</span>
                  <Bar pct={c.pct} />
                  <span className="small muted num">Due: {moneyList(c.charges)}</span>
                </button>
              );
            })}
          </LineCarousel>
        </>
      )}
      {stageFilter && <StageStrip stages={stages} items={items} filter={filter} stageFilter={stageFilter} picked={picked} onUnpick={onUnpick} phone={phone} />}
    </section>
  );
}

// The 13 stages as a horizontal strip: done, current, still to come.
export function StageTimeline({ stages, it }: { stages: string[]; it: Pick<Item, 'stage'> }) {
  const at = stageIndex(stages, it);
  return (
    <div className="tl-strip">
      <ol className="timeline" aria-label={`${stepLabel(stages, it)}: ${it.stage}`}>
        {stages.map((s, i) => {
          const state = i < at ? 'done' : i === at ? 'now' : 'next';
          return (
            <li key={s} className={`tl-${state}${phaseOf(stages, { stage: s }).key === 'transit' ? ' is-ocean' : ''}${i === stages.length - 1 ? ' is-final' : ''}`} aria-current={state === 'now' ? 'step' : undefined} title={`${i + 1}. ${s}`} style={{ '--i': i }}>
              <span className="tl-dot" aria-hidden="true">{state === 'done' ? Icon.check(10) : i + 1}</span>
              <span className="sr-only">{s}{state === 'done' ? ' (done)' : state === 'now' ? ' (current)' : ''}</span>
            </li>
          );
        })}
      </ol>
      <div className="tl-caption">
        <span className="tl-now-name"><span className="tl-now">Now</span>{at + 1}. {stages[at]}</span>
        {at < stages.length - 1 && <span className="tl-next">Next: {stages[at + 1]}</span>}
      </div>
    </div>
  );
}

// Charges due on one shipment: taxes and duties, then the shipping line's charges, each
// with its own totals per currency. Information only.
export function ChargesTable({ charges }: { charges: Charge[] }) {
  if (!charges.length) return <p className="muted small">No taxes or charges recorded.</p>;
  return (
    <>
      {CHARGE_KINDS.map(({ kind, label }) => {
        const list = charges.filter((c) => c.kind === kind);
        if (!list.length) return null;
        return (
          <table key={kind} className="charges">
            <caption className="charges-cap">{label}</caption>
            <tbody>
              {list.map((c, i) => <tr key={i}><td>{c.name}</td><td className="num">{money(c.amount, c.currency)}</td></tr>)}
            </tbody>
            <tfoot>
              {shownTotals(chargeTotals([{ charges: list }])).map(([cur, n]) => <tr key={cur}><th scope="row">Total {cur}</th><td className="num">{money(n, cur)}</td></tr>)}
            </tfoot>
          </table>
        );
      })}
    </>
  );
}

// Free days at each stage and what running past them costs, worked out for today.
// Read-only: the team edits the same numbers in the shipment form.
// Free days, demurrage and storage, written for the client: what they owe and why first,
// then only the stages where free days ran out (with a bar of free days against days over),
// the stage the shipment is at now, and the rest folded into one line.
const dayWord = (n: number) => (n === 1 ? '1 day' : `${n} days`);
export function FeesTable({ it }: { it: Pick<Item, 'stageLog' | 'demurrageRate' | 'storageRate'> }) {
  const f = fees(it, darToday());
  const rows = f.clocks.filter((c) => c.freeDays !== null);
  if (!rows.length && !it.demurrageRate && !it.storageRate) return <p className="muted small">No free days or daily rates recorded.</p>;
  const nowStage = f.clocks.at(-1)?.stage;
  const over = rows.filter((c) => c.daysOver > 0).sort((a, b) => b.daysOver - a.daysOver);
  const current = rows.find((c) => c.stage === nowStage && !c.daysOver && c.daysUsed !== null);
  const fine = rows.filter((c) => !c.daysOver && c !== current && c.daysUsed !== null);
  const unknown = rows.filter((c) => c.daysUsed === null);
  const span = (c: StageClock) => (c.enteredOn ? (c.leftOn ? `${dayShort(c.enteredOn)} to ${dayShort(c.leftOn)}` : `Since ${dayShort(c.enteredOn)}`) : '');
  const cost = (label: string, rate: Item['demurrageRate'], total: Fees['demurrage']) => (
    <div>
      <dt>{label}{rate && <span className="fees-rate num">{money(rate.amount, rate.currency)} a day, for {dayWord(f.daysOver)}</span>}</dt>
      <dd className="num">{rate ? money(total ? total.amount : 0, rate.currency) : 'No rate set'}</dd>
    </div>
  );
  return (
    <div className="fees2">
      <div className={`fees2-lead${f.daysOver ? ' is-over' : ''}`}>
        <p className="fees2-big">{f.daysOver ? <><b className="num">{dayWord(f.daysOver)}</b> past free days</> : <b>Within free days</b>}</p>
        <p className="fees2-why">Each stage allows some free days. Every day past them is charged at the daily demurrage and storage rates.</p>
      </div>
      <dl className="fees2-cost">
        {cost('Demurrage', it.demurrageRate, f.demurrage)}
        {cost('Storage', it.storageRate, f.storage)}
      </dl>

      {over.length > 0 && (
        <>
          <h4 className="fees2-sub">Where free days ran out</h4>
          <ol className="fees2-list">
            {over.map((c) => (
              <li key={c.stage} className="fee-stage is-over">
                <span className="fee-top"><span className="fee-name">{c.stage}</span><b className="fee-over num">{dayWord(c.daysOver)} over</b></span>
                <span className="fee-meter" aria-hidden="true">
                  <span className="fee-free" style={{ flexGrow: c.freeDays || 0 }} /><span className="fee-past" style={{ flexGrow: c.daysOver }} />
                </span>
                <span className="fee-note num">{span(c)}{span(c) ? ': ' : ''}{dayWord(c.daysUsed || 0)} at this stage, {c.freeDays === 1 ? '1 of them free' : `${c.freeDays} of them free`}{c.leftOn ? '' : ', still counting'}</span>
              </li>
            ))}
          </ol>
        </>
      )}

      {current && (
        <>
          <h4 className="fees2-sub">Now</h4>
          <ol className="fees2-list">
            <li className="fee-stage is-now">
              <span className="fee-top"><span className="fee-name">{current.stage}</span>
                <b className="fee-left num">{current.left === 0 ? 'Last free day' : current.left === 1 ? '1 free day left' : `${current.left} free days left`}</b></span>
              <span className="fee-meter" aria-hidden="true">
                <span className="fee-used" style={{ flexGrow: current.daysUsed || 0 }} /><span className="fee-rest" style={{ flexGrow: Math.max(0, current.left || 0) }} />
              </span>
              <span className="fee-note num">{span(current)}: day {current.daysUsed} of {current.freeDays} free</span>
            </li>
          </ol>
        </>
      )}

      {fine.length > 0 && (
        <details className="fees2-fine">
          <summary>{fine.length === 1 ? '1 stage' : `${fine.length} stages`} within free days</summary>
          <ol className="fees2-list is-compact">
            {fine.map((c) => (
              <li key={c.stage} className="fee-stage">
                <span className="fee-top"><span className="fee-name">{c.stage}</span><span className="fee-used-of num">{c.daysUsed} of {c.freeDays === 1 ? '1 free day' : `${c.freeDays} free days`} used</span></span>
                <span className="fee-note num">{span(c)}</span>
              </li>
            ))}
          </ol>
        </details>
      )}
      {unknown.length > 0 && (
        <p className="fees2-unknown small muted">
          {unknown.length === 1 ? `${unknown[0].stage} has` : `${unknown.length} stages have`} free days but no start day yet, so they are not counted.
        </p>
      )}
    </div>
  );
}

// Shipping line and planned dates, as a fact grid.
export function ShipmentFacts({ stages, it }: { stages: string[]; it: Item }) {
  return (
    <dl className="review-facts">
      <div><dt>Shipping line</dt><dd>{it.site}</dd></div>
      <div><dt>Start date</dt><dd>{day(it.startDate)}</dd></div>
      <div><dt>Finish date</dt><dd>{day(it.finishDate)}{isOverdue(stages, it) && <span className="overdue-note"> · overdue</span>}</dd></div>
      <div><dt>ETA</dt><dd className="ink" style={{ fontWeight: 600 }}>{day(it.eta)}</dd></div>
      {(it.exitPlate || it.exitContainer || it.exitTag) && (
        <>
          <div><dt>Truck plate</dt><dd className="mono-field">{it.exitPlate}</dd></div>
          <div><dt>Container</dt><dd className="mono-field">{it.exitContainer}{it.exitTag ? ` · tag ${it.exitTag}` : ''}</dd></div>
        </>
      )}
    </dl>
  );
}

export const initialsOf = (label: string | null | undefined) => (label || 'C').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');

// iMessage-style "is typing" bubble, shown at the foot of the thread.
export function TypingRow({ who, initials, av }: { who: string; initials: string; av: string }) {
  return (
    <li className="typing-row" role="status" aria-label={`${who} is typing`}>
      <span className={`avatar ${av}`} aria-hidden="true">{initials}</span>
      <span className="typing-bubble" aria-hidden="true"><i /><i /><i /></span>
    </li>
  );
}

// Presence dot with a word: online, away (page open but hidden or idle), or offline
// with when they were last active, if known.
export function Presence({ state = 'offline', lastSeen, label }: { state?: PresenceState; lastSeen?: string | null; label?: string }) {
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

// A short message at the foot of the page for 4 seconds: [the node to render, show(message)].
export function useToast() {
  const [msg, setMsg] = useState<string | null>(null);
  const t = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(t.current), []);
  const show = (m: string) => {
    setMsg(m);
    clearTimeout(t.current);
    t.current = setTimeout(() => setMsg(null), 4000);
  };
  const node = msg ? <div className="toast" role="status">{msg}</div> : null;
  return [node, show] as const;
}
export type Toast = (message: string) => void;

// Shipping-line filter: none selected means all lines. Picking every line collapses back to "All lines".
export function useSiteFilter(sites: string[]) {
  const [sel, setSel] = useState<string[]>([]);
  const ordered = sites.filter((s) => sel.includes(s));
  const all = ordered.length === 0 || ordered.length === sites.length;
  const label = all ? 'All lines' : ordered.length <= 2 ? ordered.join(', ') : `${ordered.length} lines`;
  return {
    sel: all ? [] : ordered,
    all,
    label,
    has: (site: string) => !all && ordered.includes(site),
    match: (site: string) => all || ordered.includes(site),
    toggle: (site: string) => setSel((prev) => {
      const cur = sites.filter((s) => prev.includes(s));
      if (cur.length === sites.length) return [site];
      return cur.includes(site) ? cur.filter((s) => s !== site) : [...cur, site];
    }),
    clear: () => setSel([])
  };
}
export type SiteFilter = ReturnType<typeof useSiteFilter>;

export function SiteFilterPill({ filter }: { filter: SiteFilter }) {
  if (filter.all) return null;
  return (
    <button className="filter-pill btn-s" onClick={filter.clear} title={filter.label} aria-label={`Clear shipping line filter: ${filter.sel.join(', ')}`}>
      <span className="filter-pill-label">{filter.label}</span>{Icon.close(14)}
    </button>
  );
}

export function useMedia(query: string) {
  const [on, setOn] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const f = () => setOn(m.matches);
    m.addEventListener('change', f);
    return () => m.removeEventListener('change', f);
  }, [query]);
  return on;
}

// An empty list, with the praying mascot.
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <img src="/pray.webp" alt="" aria-hidden="true" className="empty-mascot" />
      <p style={{ fontWeight: 600 }}>{title}</p>
      {children && <p className="ink2" style={{ marginTop: 4, fontSize: 13 }}>{children}</p>}
    </div>
  );
}

// Shown before the app knows whether the sign-in page or the tracker comes next.
// CSS holds it back for a moment so a fast load never flashes it.
const SLOW_MS = 8000;
export function Loading() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(t);
  }, []);
  return (
    <div className="loader" data-state={slow ? 'slow' : undefined} role="status" aria-live="polite">
      <img className="loader-mark" src="/up.webp" alt="" />
      <span className="loader-track" aria-hidden="true"><span /></span>
      <p className="loader-text">{slow ? 'Still loading. Check your connection.' : 'Loading shipments…'}</p>
    </div>
  );
}

export function LoadFailed({ error, onRetry }: { error: Error; onRetry: () => void }) {
  return (
    <div className="inactive">
      <main>
        <h1 style={{ marginTop: 0 }}>Couldn&apos;t load the shipments</h1>
        <p>{error.message}</p>
        <button className="btn btn-s" style={{ marginTop: 20 }} onClick={onRetry}>Try again</button>
      </main>
    </div>
  );
}

// ---- files ----
// A file picked on this computer and shown before it is uploaded, through an object URL.
export interface LocalPreview {
  name: string;
  size: number;
  type: string;
  src: string;
  local: true;
}
// What the viewer can show: a file on the server, or a local preview.
export type ViewerFile = FileInfo | LocalPreview;
const isLocal = (f: ViewerFile): f is LocalPreview => 'local' in f && f.local === true;
const srcOf = (f: ViewerFile, download = false) => (isLocal(f) ? f.src : fileUrl(f, download));

type Kind = 'PDF' | 'IMG' | 'XLS' | 'DOC' | 'PPT' | 'ZIP' | 'TXT' | 'CAD' | 'FILE';
const KINDS: [RegExp, Kind][] = [
  [/pdf$/, 'PDF'],
  [/^image\//, 'IMG'],
  [/(sheet|excel|csv)/, 'XLS'],
  [/(word|document|rtf)/, 'DOC'],
  [/(presentation|powerpoint)/, 'PPT'],
  [/(zip|compressed|tar|rar|7z)/, 'ZIP'],
  [/^text\//, 'TXT']
];
const EXT: Record<string, Kind> = { pdf: 'PDF', png: 'IMG', jpg: 'IMG', jpeg: 'IMG', gif: 'IMG', webp: 'IMG', heic: 'IMG', xls: 'XLS', xlsx: 'XLS', csv: 'XLS', doc: 'DOC', docx: 'DOC', ppt: 'PPT', pptx: 'PPT', zip: 'ZIP', txt: 'TXT', md: 'TXT', dwg: 'CAD', dxf: 'CAD' };
export function fileKind(f: { name: string; type?: string }): Kind {
  const ext = /\.([a-z0-9]+)$/i.exec(f.name)?.[1]?.toLowerCase();
  if (ext && EXT[ext]) return EXT[ext];
  return KINDS.find(([re]) => re.test(f.type || ''))?.[1] || 'FILE';
}
export function fileSize(n: number) {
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
export const canPreviewLocal = (f: File) => LOCAL_VIEW.test(f.type) || (!f.type && LOCAL_EXT.test(f.name));
// An object URL for a picked file. Text goes in as plain text so the browser shows it
// rather than downloading a CSV. The caller revokes it when the viewer closes.
export function localPreview(f: File): LocalPreview {
  const text = /^text\//.test(f.type) || /\.(txt|csv|md)$/i.test(f.name);
  const blob = text ? new Blob([f], { type: 'text/plain;charset=utf-8' }) : f;
  const type = f.type || (text ? 'text/plain' : /\.pdf$/i.test(f.name) ? 'application/pdf' : 'image/' + (f.name.split('.').pop() || 'png'));
  return { name: f.name, size: f.size, type, src: URL.createObjectURL(blob), local: true };
}

// The type badge, or for an image a small thumbnail so it reads as a picture at a glance.
function FileThumb({ file, src }: { file: { name: string; type?: string }; src: string | null }) {
  const [broken, setBroken] = useState(false);
  const kind = fileKind(file);
  if (kind === 'IMG' && src && !broken) return <img className="file-thumb" src={src} alt="" onError={() => setBroken(true)} />;
  return <span className={`file-kind file-kind-${kind.toLowerCase()}`} aria-hidden="true">{kind}</span>;
}
function LocalThumb({ file }: { file: File }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    if (fileKind(file) !== 'IMG' || !canPreviewLocal(file)) return undefined;
    const u = URL.createObjectURL(file);
    setSrc(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);
  return <FileThumb file={file} src={src} />;
}

interface FileRowProps {
  file: { name: string };
  thumb: ReactNode;
  meta: string;
  canPreview: boolean;
  onPreview: () => void;
  downloadHref?: string;
  onRemove?: () => void;
  removeBusy?: boolean;
  removeDisabled?: boolean;
  // The team only: move it to the other kind of document ("Move to Bill of Lading").
  onMove?: () => void;
  moveLabel?: string;
}

// One row: thumbnail, name and meta, then Preview (when the browser can show it),
// Download, and for the team Remove. The name opens the same thing Preview does.
function FileRow({ file, thumb, meta, canPreview, onPreview, downloadHref, onRemove, removeBusy, removeDisabled, onMove, moveLabel }: FileRowProps) {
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
      {onMove && (
        <button type="button" className="file-act" onClick={onMove} disabled={removeDisabled || removeBusy} aria-label={`${moveLabel}: ${file.name}`} title={moveLabel}>{Icon.swap(16)}</button>
      )}
      {onRemove && (
        <button type="button" className="file-act file-remove" onClick={onRemove} disabled={removeDisabled || removeBusy} aria-busy={removeBusy} aria-label={`Remove ${file.name}`} title="Remove">{Icon.close(16)}</button>
      )}
    </li>
  );
}

interface FileListProps {
  files: FileInfo[];
  onOpen: (file: FileInfo) => void;
  // The team only.
  onRemove?: (file: FileInfo) => void;
  // The id of the file being removed (or moved).
  removing?: number | null;
  onMove?: (file: FileInfo) => void;
  moveLabel?: string;
}

// The files on an item. Viewable ones preview in the viewer; the rest download. The
// team also gets a remove control per row.
export function FileList({ files, onOpen, onRemove, removing, onMove, moveLabel }: FileListProps) {
  if (!files.length) return null;
  return (
    <ul className="files">
      {files.map((f) => (
        <FileRow key={f.id} file={f}
          thumb={<FileThumb file={f} src={f.viewable ? fileUrl(f) : null} />}
          meta={`${fileSize(f.size)} · ${dateShort(f.at)}`}
          canPreview={f.viewable} onPreview={() => onOpen(f)}
          downloadHref={fileUrl(f, true)}
          onRemove={onRemove && (() => onRemove(f))} removeBusy={removing === f.id}
          onMove={onMove && (() => onMove(f))} moveLabel={moveLabel} />
      ))}
    </ul>
  );
}

interface PendingFilesProps {
  files: File[];
  onRemove: (index: number) => void;
  disabled?: boolean;
  // A message for a file that cannot be sent, or null.
  error?: (file: File) => string | null;
}

// Files picked in a form but not uploaded yet: preview them from this computer, or drop them.
export function PendingFiles({ files, onRemove, disabled, error }: PendingFilesProps) {
  const [viewing, setViewing] = useState<LocalPreview | null>(null);
  const close = () => { if (viewing) URL.revokeObjectURL(viewing.src); setViewing(null); };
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
const dateShort = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

interface FilePickerProps {
  onPick: (files: File[]) => void;
  // Set while an upload runs.
  progress?: UploadProgress | null;
  // What failed in the last run.
  errors?: UploadFailure[];
  disabled?: boolean;
  hint?: string;
}

// Choose files or drop them on the box.
export function FilePicker({ onPick, progress, errors = [], disabled, hint }: FilePickerProps) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const take = (list: FileList | null) => { const files = [...(list || [])]; if (files.length) onPick(files); };
  const busy = !!progress;
  const pct = progress ? Math.round(((progress.index + progress.fraction) / progress.total) * 100) : 0;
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
          {progress
            ? <><b>Uploading {progress.total > 1 ? `${progress.index + 1} of ${progress.total}` : progress.name}</b><span className="num">{pct}%</span></>
            : <><b>Attach files</b><span>or drop them here</span></>}
        </span>
        {busy && <span className="file-pick-bar" aria-hidden="true"><span style={{ transform: `scaleX(${pct / 100})` }} /></span>}
      </label>
      {busy && <span className="sr-only" role="status">Uploading, {pct} percent</span>}
      {!busy && hint && <p className="file-pick-hint">{hint}</p>}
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
type ViewKind = 'image' | 'pdf' | 'csv' | 'text' | 'frame';
function viewKind(f: ViewerFile): ViewKind {
  if (f.type.startsWith('image/')) return 'image';
  if (f.type === 'application/pdf') return 'pdf';
  if (/csv/.test(f.type) || /\.csv$/i.test(f.name)) return f.size <= TEXT_LIMIT ? 'csv' : 'frame';
  if (f.type.startsWith('text/')) return f.size <= TEXT_LIMIT ? 'text' : 'frame';
  return 'frame';
}
// Quoted fields, doubled quotes and newlines inside quotes; enough for spreadsheet exports.
function parseCsv(text: string) {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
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

type BodyState = { status: 'loading' | 'ready' | 'error'; text?: string };

// Text and CSV are fetched and drawn here; PDFs and images load in their own elements.
function useFileBody(file: ViewerFile, kind: ViewKind) {
  const [state, setState] = useState<BodyState>({ status: 'loading' });
  const src = srcOf(file);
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
  return [state, setState] as const;
}

/* Hallmark · component: document viewer · genre: modern-minimal · theme: project tokens
 * states: loading (loader track) · ready · error (plain words + Download) · image fit/actual · pager disabled at ends
 * pre-emit critique: P4 H5 E4 S5 R4 V4 — the document is the hero; chrome is one bar and an optional strip
 */
// Reads files in place. files is every file on the item, so the viewer pages through
// them (arrows, ← →, or the strip) without closing. A picked-but-not-uploaded file
// comes with src, an object URL, and previews alone.
export function FileViewer({ file: start, files, onClose }: { file: ViewerFile; files?: ViewerFile[]; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const list = files?.length ? files : [start];
  const [at, setAt] = useState(() => Math.max(0, list.findIndex((f) => f === start || (!isLocal(f) && !isLocal(start) && f.id === start.id))));
  const file = list[at] || start;
  const kind = viewKind(file);
  const [body, setBody] = useFileBody(file, kind);
  const [actual, setActual] = useState(false);
  const src = srcOf(file);
  const download = srcOf(file, true);
  const many = list.length > 1;
  const go = (d: number) => { setAt((i) => Math.min(list.length - 1, Math.max(0, i + d))); setActual(false); };
  useEffect(() => { ref.current?.showModal(); }, []);
  useEffect(() => {
    if (!many) return undefined;
    const key = (e: KeyboardEvent) => {
      if ((e.target as Element | null)?.closest?.('input, textarea, select')) return;
      if (e.key === 'ArrowLeft') go(-1);
      if (e.key === 'ArrowRight') go(1);
    };
    const d = ref.current!;
    d.addEventListener('keydown', key);
    return () => d.removeEventListener('keydown', key);
  }, [many, list.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const loaded = () => setBody({ status: 'ready' });
  const failed = () => setBody({ status: 'error' });

  let stage: ReactNode;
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
            <p className="file-meta">{fileSize(file.size)} · {isLocal(file) ? 'preview before upload' : `added ${dateShort(file.at)}`}</p>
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
          <button type="button" className="viewer-close" onClick={() => ref.current?.close()} aria-label="Close">{Icon.close(18)}</button>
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
            <button key={isLocal(f) ? f.name : f.id} type="button" className="viewer-tab" aria-current={i === at ? 'true' : undefined} onClick={() => { setAt(i); setActual(false); }} title={f.name}>
              <FileThumb file={f} src={viewKind(f) === 'image' ? srcOf(f) : null} />
              <span>{f.name}</span>
            </button>
          ))}
        </nav>
      )}
    </dialog>
  );
}
