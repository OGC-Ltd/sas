import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { convert, setCurrency, useCurrency, useShownCurrency } from './currency';
import { useAction, useUpload, useSession, MAX_FILE } from './api';
import type { ChangeEvent, ChangeEventHandler, FormEvent, MouseEvent, ReactNode } from 'react';
import type { Action, UploadFailure, UploadProgress } from './api';
import type { ChargeKind, DeletedItem, DocKind, FileInfo, Item, Snapshot } from '../../shared/api';
import type { PhaseKey } from './model';
import type { Toast } from './ui';
import { DetachableHistory, HistoryDock, useHistoryOut, usePanelOut, whoLabel } from './Activity';
import type { HistoryMark } from './Activity';
import { ClientLinks } from './ClientLinks';
import { Team } from './Team';
import { ShippingLines } from './ShippingLines';
import { ChatDock } from './Chat';
import { useOpenShipment } from './Notifications';
import { TrackIdLine } from './Track';
import { VoyageView } from './Voyage';
import { plural, lineStats, dateLong, dateTimeLong, PHASES, phaseOf, isOverdue, moneyList, money, chargeTotals, stepLabel, CHARGE_KINDS, DOC_KINDS, docKindOf } from './model';
import { Header, Footer, Overview, FileList, FilePicker, FileViewer, PendingFiles, fileSize, SiteFilterPill, ShipmentRow, Icon, useSiteFilter, useCollapsed, GroupHead, FoldAll, useToast, PhaseTag, StageTimeline, Empty, useStageFilter, useCostFilter, useShipmentSearch, ShipmentSearch } from './ui';
import { ImportSheet } from './ImportSheet';
import { darToday, fees } from '../../shared/fees';
import { whereNow } from '../../shared/where';

const HISTORY_EMPTY = 'No changes recorded yet. Changes are recorded from now on, with who made them.';

// The SAS team's view: every shipment, grouped by shipping line, editable in place.
// A phase tab: every shipment, one phase, or the overdue ones.
type Tab = 'all' | PhaseKey | 'overdue';

export default function Admin({ data }: { data: Snapshot }) {
  useCurrency(data.fx);
  const [toastNode, toast] = useToast();
  const [now, setNow] = useState(Date.now());
  const [tab, setTab] = useState<Tab>('all');
  const stageF = useStageFilter(() => setTab('all'));
  const costF = useCostFilter();
  const [importing, setImporting] = useState(false);
  const stages = data.stages;
  const filter = useSiteFilter(data.sites);
  const collapsed = useCollapsed(data.sites);
  // Picking a line in the filter opens its group, so the selection never lands on a folded list.
  useEffect(() => { if (!filter.all) collapsed.expand(filter.sel); }, [filter.label]); // eslint-disable-line react-hooks/exhaustive-deps
  const [sel, setSel] = useState<number | undefined>(() => data.items[0]?.no);
  const [panel, setPanel] = useState(false);
  const [share, setShare] = useState(false);
  const [teamOpen, setTeamOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [managing, setManaging] = useState(false);
  const act = useAction({ onError: (e) => toast(e.message) });
  useEffect(() => {
    if (!data.deletedItems?.length) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [data.deletedItems?.length]);

  const items = data.items;
  const inTab = (i: Item) => tab === 'all' || (tab === 'overdue' ? isOverdue(stages, i) : phaseOf(stages, i).key === tab);
  const tabs: [Tab, string][] = [['all', 'All shipments'], ...PHASES.map((p): [Tab, string] => [p.key, p.label]), ['overdue', 'Overdue']];
  const search = useShipmentSearch(stages);
  const inView = (i: Item) => stageF.match(i) && costF.match(i) && inTab(i) && filter.match(i.site);
  const visible = (i: Item) => search.match(i) && inView(i);
  // Search matches the tab, stage, cost or line filter hides, offered with one click.
  const elsewhere = search.active ? items.filter((i) => search.match(i) && !inView(i)).length : 0;
  const showAllMatches = () => { setTab('all'); stageF.clear(); costF.clear(); filter.clear(); };
  const groups = lineStats(items, data.sites)
    .map((g) => ({ ...g, shown: g.items.filter(visible) }))
    .filter((g) => g.shown.length > 0);
  const item = items.find((i) => i.no === sel) || items[0];
  // Picked from the list or a notice: the editor opens it and the stage strip shows only it.
  const [picked, setPicked] = useState(false);
  const [histOut, setHistOut] = useHistoryOut();
  const [freeOut] = usePanelOut('free');
  // Where the editor puts its free days when they are popped out (an element in the left column).
  const [freeDock, setFreeDock] = useState<HTMLElement | null>(null);
  const docked = !!item && (histOut || freeOut);
  const me = useSession().data?.email || null;
  const pick = (no: number) => { setSel(no); setPanel(true); setPicked(true); };
  // A notice opened from the bell: the time of the change it is about, so its history entry
  // is marked. seq tells two openings of the same notice apart.
  const [mark, setMark] = useState<(HistoryMark & { no: number }) | null>(null);
  const pickRow = (no: number) => { pick(no); setMark(null); };
  // A notice takes you to its shipment: whatever hides it in the table (a tab, a stage, a
  // cost, a line) is cleared, every other shipping line folds so its group stands alone,
  // the history pops out beside the table, the editor opens it, and the row is brought
  // into view and flashed once the table has redrawn.
  useOpenShipment((no, at, kind) => {
    const it = items.find((i) => i.no === no);
    if (it) {
      if (!visible(it)) {
        setTab('all');
        stageF.clear();
        costF.clear();
        if (!filter.match(it.site)) filter.clear();
        if (!search.match(it)) search.clear();
      }
      collapsed.collapse(data.sites.filter((s) => s !== it.site));
      collapsed.expand([it.site]);
    }
    setHistOut(true);
    pick(no);
    setMark({ no, at, kind, seq: Date.now() });
  });
  useEffect(() => {
    if (!mark) return undefined;
    const t = setTimeout(() => {
      const row = document.querySelector<HTMLElement>(`.list .row[data-no="${mark.no}"]`);
      if (!row) return;
      const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      row.scrollIntoView({ block: 'center', behavior: still ? 'auto' : 'smooth' });
      row.focus({ preventScroll: true });
      if (!still) {
        const ring = getComputedStyle(row).getPropertyValue('--accent').trim() || 'currentColor';
        row.animate([{ boxShadow: `inset 0 0 0 2px ${ring}` }, { boxShadow: 'inset 0 0 0 2px transparent' }], { duration: 1600, delay: 250, easing: 'ease-out' });
      }
    }, 80);
    return () => clearTimeout(t);
  }, [mark?.seq]); // eslint-disable-line react-hooks/exhaustive-deps
  const removeItem = (removed: Item) => act.mutate({ path: `/items/${removed.no}`, method: 'DELETE' }, {
    onSuccess: () => {
      setSel(items.find((i) => i.no !== removed.no)?.no);
      setPanel(false);
      setPicked(false);
      toast(`${removed.title} deleted`);
    }
  });
  const restoreItem = (restored: DeletedItem) => act.mutate({ path: `/items/${restored.no}/restore` }, {
    onSuccess: () => toast(`${restored.title} restored`)
  });

  return (
    <div className="page">
      <Header role="SAS team" crumb={`Today · ${dateLong(new Date())}`} fx={data.fx} />
      <main className="wrap">
        <section className="hero hero-decide">
          <div className="decide-head">
            <div className="eyebrow">SAS Logistics · Shipment tracker</div>
            <h1 className="decide-title">RAI shipments</h1>
            <p className="decide-sub">
              {plural(items.length, 'shipment')} on {plural(data.sites.length, 'shipping line')}
            </p>
          </div>
          <div className="hero-actions">
            <button className="btn btn-s" onClick={() => setShare(true)} aria-haspopup="dialog" style={{ padding: '0 14px' }}>{Icon.link()}Client access</button>
            <button className="btn btn-s" onClick={() => setTeamOpen(true)} aria-haspopup="dialog" style={{ padding: '0 14px' }}>{Icon.lock(14)}Team</button>
            <button className="btn btn-s" onClick={() => setImporting(true)} aria-haspopup="dialog" style={{ padding: '0 14px' }}>{Icon.attach(14)}Upload Excel</button>
            <button className="btn btn-p" onClick={() => setAdding(true)} style={{ padding: '0 14px' }}>{Icon.plus()}New shipment</button>
          </div>
        </section>

        {managing && <ShippingLines lines={data.lines || []} act={act} onClose={() => setManaging(false)} />}
        {teamOpen && <Team team={data.team || []} activity={data.activity || []} canSend={!!data.mail} act={act} onClose={() => setTeamOpen(false)} />}
        {share && <ClientLinks links={data.links || []} mail={!!data.mail} act={act} onClose={() => setShare(false)} />}

        <Overview items={items} stages={stages} sites={data.sites} filter={filter} stageFilter={stageF} costFilter={costF} onManageLines={() => setManaging(true)}
          picked={picked ? item : null} onUnpick={() => setPicked(false)} />
        {importing && <ImportSheet stages={stages} act={act} toast={toast} onClose={() => setImporting(false)} />}

        {data.deletedItems?.some((it) => Date.parse(it.undoUntil) > now) && (
          <section className="deleted-items" aria-label="Deleted shipments">
            <p>Deleted shipments disappear permanently after 30 seconds.</p>
            <ul>
              {data.deletedItems.filter((it) => Date.parse(it.undoUntil) > now).map((deleted) => (
                <li key={deleted.no}>
                  <span>{deleted.title} · {deleted.site}</span>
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
          <div className="tabs" role="tablist" aria-label="Filter by phase">
            {tabs.map(([k, label]) => (
              <button key={k} className="tab" role="tab" aria-selected={!stageF.stage && tab === k} onClick={() => { setTab(k); stageF.clear(); }}>
                {label} <span className="count num">{items.filter((i) => k === 'all' || (k === 'overdue' ? isOverdue(stages, i) : phaseOf(stages, i).key === k)).length}</span>
              </button>
            ))}
          </div>
          <div className="tabbar-tools">
            {costF.label && (
              <button type="button" className="filter-pill btn-s" onClick={costF.clear} aria-label={`Showing ${costF.label} only. Show every shipment`}>
                <span className="filter-pill-label">{costF.label} only</span>{Icon.close(14)}
              </button>
            )}
            <FoldAll sites={groups.map((g) => g.site)} collapsed={collapsed} />
            <SiteFilterPill filter={filter} />
          </div>
        </div>

        <ShipmentSearch search={search} shown={groups.reduce((n, g) => n + g.shown.length, 0)} elsewhere={elsewhere} onShowAll={showAllMatches} />

        <div className={docked ? 'split has-dock' : 'split'}>
          {docked && (
            <div className={`side-dock${histOut && freeOut ? ' has-two' : ''}`}>
              {freeOut && <div className="free-dock-slot" ref={setFreeDock} />}
              {histOut && <HistoryDock title={item.title} entries={item.history || []} me={me} empty={HISTORY_EMPTY} mark={mark?.no === item.no ? mark : null} />}
            </div>
          )}
          <section aria-label="Shipments" className="list">
            <div className="head" aria-hidden="true"><span>Consignment</span><span className="h-work">Stage</span><span>Phase · dates</span></div>
            {groups.map((g) => {
              // While searching, every line with a match is open.
              const open = search.active || collapsed.isOpen(g.site);
              const id = `grp-${g.site.replace(/\W+/g, '-')}`;
              return (
                <div key={g.site}>
                  <GroupHead site={g.site} open={open} onToggle={collapsed.toggle} controls={id}>
                    <span className="group-title">{g.site} <span className="muted" style={{ fontWeight: 400, fontSize: 13 }}>{plural(g.shown.length, 'shipment')}</span></span>
                    <span className="num ink2 small">Due {moneyList(g.charges)}</span>
                  </GroupHead>
                  <div id={id} hidden={!open}>
                    {g.shown.map((it) => <ShipmentRow key={it.no} it={it} stages={stages} current={it.no === item?.no} onPick={pickRow} hit={search.active ? search.hit(it) : null} />)}
                  </div>
                </div>
              );
            })}
            {groups.length === 0 && (
              <Empty title={!items.length ? 'No shipments yet' : search.active ? `Nothing matches "${search.q.trim()}"` : 'No shipments in this view'}>
                {items.length && search.active ? (elsewhere ? 'It matches shipments outside this view. Use the link above the table to show them.' : 'Try part of the number, a container, a truck plate or a place.') : items.length ? (costF.label ? `No shipment here has ${costF.label.toLowerCase()}. Pick the tile again to show them all.` : 'Try another phase or shipping line.') : 'Add the first one with New shipment, or Upload Excel.'}
              </Empty>
            )}
          </section>

          {/* Re-keyed on updatedAt so a save from another SAS page resets the form to what is now true. */}
          {item && <Editor key={item.no} item={item} data={data} act={act} toast={toast} open={panel} onDelete={removeItem} onClose={() => setPanel(false)}
            mark={mark?.no === item.no ? mark : null} freeDock={freeOut ? freeDock : null} />}
        </div>
      </main>
      <Footer />
      {adding && <NewShipment data={data} act={act} toast={toast} onDone={(no) => { setAdding(false); if (no) pick(no); }} />}
      <ChatDock data={data} perspective="admin" toast={toast} />
      {toastNode}
    </div>
  );
}

// The shipment form, shared by the editor and the New shipment sheet. Amounts stay as typed
// until they are sent.
interface FormCharge {
  name: string;
  amount: string;
  currency: string;
  kind: ChargeKind;
}
interface ShipmentForm {
  site: string;
  title: string;
  info: string;
  stage: string;
  startDate: string;
  finishDate: string;
  eta: string;
  charges: FormCharge[];
  // Port Exit: the truck's plate, the container number and its tag.
  exitPlate: string;
  exitContainer: string;
  exitTag: string;
  location: string;
  // The carrier's bill of lading number, what live tracking follows.
  blNumber: string;
  // One row per stage reached: the day it entered and the free days it allows, as typed.
  stageLog: FormStage[];
  demurrageAmount: string;
  demurrageCurrency: string;
  storageAmount: string;
  storageCurrency: string;
}
interface FormStage {
  stage: string;
  enteredOn: string;
  freeDays: string;
}
type TextField = Exclude<keyof ShipmentForm, 'charges' | 'stageLog'>;
type Problems = Partial<Record<'title' | 'site' | 'finishDate' | 'eta' | 'exitContainer' | 'blNumber' | 'free' | 'rates' | ChargeKind, string>>;

const PLAIN = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const blankCharge = (currencies: string[], kind: ChargeKind): FormCharge => ({ name: '', amount: '', currency: currencies[0], kind });
const blankShipment = (data: Snapshot): ShipmentForm => ({
  site: data.sites[0] || '', title: '', info: '', stage: data.stages[0], startDate: '', finishDate: '', eta: '', charges: [],
  exitPlate: '', exitContainer: '', exitTag: '', location: '', blNumber: '',
  stageLog: [{ stage: data.stages[0], enteredOn: darToday(), freeDays: '' }],
  demurrageAmount: '', demurrageCurrency: data.currencies[1] || data.currencies[0], storageAmount: '', storageCurrency: data.currencies[0]
});
const fromItem = (it: Item): ShipmentForm => ({
  site: it.site, title: it.title, info: it.info, stage: it.stage,
  startDate: it.startDate || '', finishDate: it.finishDate || '', eta: it.eta || '',
  charges: it.charges.map((c) => ({ ...c, amount: String(c.amount) })),
  exitPlate: it.exitPlate || '', exitContainer: it.exitContainer || '', exitTag: it.exitTag || '', location: it.location || '', blNumber: it.blNumber || '',
  stageLog: it.stageLog.map((e) => ({ stage: e.stage, enteredOn: e.enteredOn || '', freeDays: e.freeDays === null ? '' : String(e.freeDays) })),
  demurrageAmount: it.demurrageRate ? String(it.demurrageRate.amount) : '', demurrageCurrency: it.demurrageRate?.currency || 'USD',
  storageAmount: it.storageRate ? String(it.storageRate.amount) : '', storageCurrency: it.storageRate?.currency || 'TZS'
});
// A new stage picked: the stages up to it, keeping what was typed; the one just reached
// starts today.
const withStage = (f: ShipmentForm, stage: string, stages: string[]): ShipmentForm => {
  const to = stages.indexOf(stage);
  const had = new Map(f.stageLog.map((e) => [e.stage, e]));
  const reached = f.stageLog.length - 1;
  return {
    ...f, stage,
    stageLog: stages.slice(0, to + 1).map((s, i) => had.get(s) ?? { stage: s, enteredOn: i === to && i > reached ? darToday() : '', freeDays: '' })
  };
};
const amountOf = (v: string) => Number(v.replace(/,/g, '').trim());
// An amount as the editor shows it: in the currency picked in the header when the rates
// allow, else as typed. What is saved changes only when a new amount is typed, which is
// then kept in the currency it was typed in.
const asPicked = (amount: string, cur: string, pick: string, list: string[]): [string, string] => {
  if (cur === pick || !list.includes(pick)) return [amount, cur];
  if (!amount.trim()) return ['', pick];
  const v = amountOf(amount);
  const x = Number.isFinite(v) ? convert(v, cur, pick) : null;
  return x === null ? [amount, cur] : [String(x), pick];
};
// The currency beside an amount picked: it is the header's pick, so every amount follows.
// Without rates the amount cannot follow, so it keeps the new currency itself.
const pickFor = (cur: string, keep: (to: string) => void) => (e: ChangeEvent<HTMLSelectElement>) => {
  const to = e.target.value;
  setCurrency(to);
  if (convert(1, cur, to) === null) keep(to);
};
const rateBody = (amount: string, currency: string) => (amount.trim() ? { amount: amountOf(amount), currency } : null);
// A container number as the server keeps it: capitals, no spaces or dashes.
const containerOf = (v: string) => v.toUpperCase().replace(/[\s-]/g, '');
// A B/L number as the server keeps it: capitals, no spaces.
const blOf = (v: string) => v.toUpperCase().replace(/\s+/g, '');
// What the server gets: blank charge rows are dropped, amounts become numbers.
const toBody = ({ demurrageAmount, demurrageCurrency, storageAmount, storageCurrency, ...f }: ShipmentForm) => ({
  ...f,
  site: f.site.trim(), title: f.title.trim(),
  stageLog: f.stageLog.map((e) => ({ stage: e.stage, enteredOn: e.enteredOn || null, freeDays: e.freeDays.trim() === '' ? null : Number(e.freeDays) })),
  demurrageRate: rateBody(demurrageAmount, demurrageCurrency),
  storageRate: rateBody(storageAmount, storageCurrency),
  charges: f.charges.filter((c) => c.name.trim() || String(c.amount).trim())
    .map((c) => ({ name: c.name.trim(), amount: Number(String(c.amount).replace(/,/g, '')), currency: c.currency, kind: c.kind })),
  exitPlate: f.exitPlate.trim().toUpperCase().replace(/\s+/g, ' '), exitContainer: containerOf(f.exitContainer.trim()), exitTag: f.exitTag.trim(), location: f.location.trim(),
  blNumber: blOf(f.blNumber)
});
function problems(f: ShipmentForm) {
  const out: Problems = {};
  if (!f.title.trim()) out.title = 'Enter the consignment number.';
  if (!f.site.trim()) out.site = 'Pick the shipping line. Add it under Shipping line if it is missing.';
  if (f.startDate && f.finishDate && f.finishDate < f.startDate) out.finishDate = 'The finish date is before the start date.';
  for (const { kind } of CHARGE_KINDS) {
    const bad = f.charges.find((c) => c.kind === kind && (c.name.trim() || String(c.amount).trim())
      && (!c.name.trim() || !Number.isFinite(Number(String(c.amount).replace(/,/g, ''))) || String(c.amount).trim() === ''));
    if (bad) out[kind] = 'Each charge needs a name and an amount.';
  }
  const badDays = f.stageLog.find((e) => e.freeDays.trim() !== '' && !/^\d{1,3}$/.test(e.freeDays.trim()));
  if (badDays) out.free = `Free days at ${badDays.stage} must be a whole number of days.`;
  const late = f.stageLog.find((e) => e.enteredOn && e.enteredOn > darToday());
  if (late) out.free = `${late.stage} cannot start after today.`;
  for (const [what, v] of [['demurrage', f.demurrageAmount], ['storage', f.storageAmount]]) {
    if (v.trim() && !(Number.isFinite(amountOf(v)) && amountOf(v) >= 0)) out.rates = `Enter the ${what} rate a day as a number.`;
  }
  const box = containerOf(f.exitContainer.trim());
  if (box && !/^[A-Z]{4}\d{7}$/.test(box)) out.exitContainer = 'A container number is 4 letters and 7 digits, like MSKU1234567.';
  const bl = blOf(f.blNumber);
  if (bl && !/^[A-Z0-9][A-Z0-9/-]*$/.test(bl)) out.blNumber = 'A B/L number has only letters and digits, like MEDUAB123456.';
  return out;
}

// A date picked on the calendar: a click anywhere on the field opens it.
interface DateFieldProps {
  id: string;
  value: string;
  onChange: ChangeEventHandler<HTMLInputElement>;
  min?: string;
  invalid?: boolean;
}

function DateField({ id, value, onChange, min, invalid }: DateFieldProps) {
  const open = (e: MouseEvent<HTMLInputElement>) => { try { e.currentTarget.showPicker?.(); } catch { /* not allowed here; typing still works */ } };
  return <input id={id} type="date" className="field date-field" value={value} min={min} onChange={onChange} onClick={open} aria-invalid={invalid} />;
}

// `reached` is the stage saved on the server: the form offers it, any earlier one, and the next.
interface ShipmentFieldsProps {
  f: ShipmentForm;
  set: (f: ShipmentForm) => void;
  data: Snapshot;
  // Whether to show what is wrong yet.
  tried: boolean;
  // Prefix for field ids, so two forms can be on one page.
  idp: string;
  reached?: number;
  // The editor's free days can pop out to the left column; the New shipment sheet's cannot.
  canPop?: boolean;
  freeDock?: HTMLElement | null;
  title?: string;
}

function ShipmentFields({ f, set, data, tried, idp, reached = -1, canPop = false, freeDock = null, title = '' }: ShipmentFieldsProps) {
  const [confirmReset, setConfirmReset] = useState(false);
  const err: Problems = tried ? problems(f) : {};
  const field = (k: TextField) => (e: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => set({ ...f, [k]: e.target.value });
  const setCharge = (i: number, k: keyof FormCharge) => (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => set({ ...f, charges: f.charges.map((c, j) => (j === i ? { ...c, [k]: e.target.value } : c)) });
  const shown = useShownCurrency();
  const chargeAmount = (i: number, cur: string) => (e: ChangeEvent<HTMLInputElement>) =>
    set({ ...f, charges: f.charges.map((c, j) => (j === i ? { ...c, amount: e.target.value, currency: cur } : c)) });
  const chargeCurrency = (i: number) => (to: string) => set({ ...f, charges: f.charges.map((c, j) => (j === i ? { ...c, currency: to } : c)) });
  const atExit = f.stage === data.stages[data.stages.length - 1];
  return (
    <>
      <div className="sheet-pair pair-stack-sm">
        <div>
          <label className="label" htmlFor={`${idp}-title`}>Consignment number</label>
          <input id={`${idp}-title`} className="field mono-field" value={f.title} onChange={field('title')} autoComplete="off" spellCheck={false}
            placeholder="e.g. MSKU1234567" aria-invalid={!!err.title} />
          {err.title && <p role="alert" className="field-err">{err.title}</p>}
        </div>
        <div>
          <label className="label" htmlFor={`${idp}-site`}>Shipping line</label>
          <select id={`${idp}-site`} className="field" value={f.site} onChange={field('site')} aria-invalid={!!err.site}>
            {!f.site && <option value="">Pick a line</option>}
            {data.sites.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
          {err.site && <p role="alert" className="field-err">{err.site}</p>}
        </div>
      </div>

      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12 }}>
          <label className="label" htmlFor={`${idp}-stage`}>Stage</label>
          {reached > 0 && f.stage !== data.stages[0] && (confirmReset ? (
            <span className="reset-confirm small">
              Restart at stage 1?
              <button type="button" className="btn-link" onClick={() => { setConfirmReset(false); set(withStage(f, data.stages[0], data.stages)); }}>Yes, reset</button>
              <button type="button" className="btn-link" onClick={() => setConfirmReset(false)}>No</button>
            </span>
          ) : (
            <button type="button" className="btn-link" onClick={() => setConfirmReset(true)}>Reset to stage 1</button>
          ))}
        </div>
        <select id={`${idp}-stage`} className="field" value={f.stage} onChange={(e) => set(withStage(f, e.target.value, data.stages))}>
          {PHASES.map((p) => (
            <optgroup key={p.key} label={p.label}>
              {data.stages.slice(p.from, p.to + 1).map((s, k) => {
                const i = p.from + k;
                return <option key={s} value={s} disabled={i > reached + 1}>{i + 1}. {s}{i > reached + 1 ? ' · locked' : ''}</option>;
              })}
            </optgroup>
          ))}
        </select>
      </div>

      <div>
        <label className="label" htmlFor={`${idp}-location`}>Cargo location</label>
        <input id={`${idp}-location`} className="field" value={f.location} onChange={field('location')} autoComplete="off" maxLength={120}
          placeholder="e.g. port Dar-Es-Salaam" aria-describedby={`${idp}-where`} />
        <p id={`${idp}-where`} className="small muted where-preview">{whereNow(f.title.trim() || 'This consignment', data.stages, f.stage, f.location)}</p>
      </div>

      <div>
        <label className="label" htmlFor={`${idp}-bl`}>B/L number <span className="label-opt">Optional</span></label>
        <input id={`${idp}-bl`} className="field mono-field" value={f.blNumber} onChange={field('blNumber')} autoComplete="off" spellCheck={false} maxLength={40}
          placeholder="e.g. MEDUAB123456" aria-invalid={!!err.blNumber} aria-describedby={`${idp}-bl-hint`} />
        <p id={`${idp}-bl-hint`} className="small muted where-preview">From the bill of lading. Live tracking follows the ship by it.</p>
        {err.blNumber && <p role="alert" className="field-err">{err.blNumber}</p>}
      </div>

      <div>
        <label className="label" htmlFor={`${idp}-info`}>Status update for RAI <span className="label-opt">Optional</span></label>
        <textarea id={`${idp}-info`} className="field" rows={3} value={f.info} onChange={field('info')} placeholder="Where the shipment is and what happens next" />
      </div>

      <div className="sheet-pair">
        <div>
          <label className="label" htmlFor={`${idp}-start`}>Start date <span className="label-opt">Optional</span></label>
          <DateField id={`${idp}-start`} value={f.startDate} onChange={field('startDate')} />
        </div>
        <div>
          <label className="label" htmlFor={`${idp}-finish`}>Finish date <span className="label-opt">Optional</span></label>
          <DateField id={`${idp}-finish`} value={f.finishDate} min={f.startDate || undefined} onChange={field('finishDate')} invalid={!!err.finishDate} />
          {err.finishDate && <p role="alert" className="field-err">{err.finishDate}</p>}
        </div>
      </div>

      <div>
        <label className="label" htmlFor={`${idp}-eta`}>ETA · expected arrival</label>
        <div className="eta-row">
          <DateField id={`${idp}-eta`} value={f.eta} onChange={field('eta')} invalid={!!err.eta} />
          {f.eta && <button type="button" className="btn-link" onClick={() => set({ ...f, eta: '' })}>Clear</button>}
        </div>
        {err.eta && <p role="alert" className="field-err">{err.eta}</p>}
      </div>

      <FreeDays f={f} set={set} data={data} idp={idp} err={err} canPop={canPop} dock={freeDock} title={title} />

      {atExit && (
        <fieldset className="exit-edit">
          <legend className="label">Port Exit <span className="label-opt">Optional</span></legend>
          <div className="exit-grid">
            <div>
              <label className="label" htmlFor={`${idp}-plate`}>Truck plate number</label>
              <input id={`${idp}-plate`} className="field mono-field" value={f.exitPlate} onChange={field('exitPlate')} autoComplete="off" spellCheck={false} placeholder="e.g. T 123 ABC" />
            </div>
            <div>
              <label className="label" htmlFor={`${idp}-container`}>Container number</label>
              <input id={`${idp}-container`} className="field mono-field" value={f.exitContainer} onChange={field('exitContainer')} autoComplete="off" spellCheck={false}
                placeholder="e.g. MSKU1234567" aria-invalid={!!err.exitContainer} />
            </div>
            <div>
              <label className="label" htmlFor={`${idp}-tag`}>Container tag</label>
              <input id={`${idp}-tag`} className="field mono-field" value={f.exitTag} onChange={field('exitTag')} autoComplete="off" spellCheck={false} placeholder="Tag or seal number" />
            </div>
          </div>
          {err.exitContainer && <p role="alert" className="field-err">{err.exitContainer}</p>}
        </fieldset>
      )}

      {CHARGE_KINDS.map(({ kind, label, example }) => {
        const rows = f.charges.map((c, i) => ({ c, i })).filter(({ c }) => c.kind === kind);
        return (
          <fieldset key={kind} className="charges-edit">
            <legend className="label">{label}</legend>
            {rows.map(({ c, i }, n) => {
              const [amount, cur] = asPicked(String(c.amount), c.currency, shown, data.currencies);
              return (
                <div key={i} className="charge-row">
                  <input className="field" aria-label={`${label} ${n + 1} name`} placeholder={example} value={c.name} onChange={setCharge(i, 'name')} />
                  <input className="field num" aria-label={`${label} ${n + 1} amount`} inputMode="decimal" placeholder="0" value={amount} onChange={chargeAmount(i, cur)}
                    title={cur !== c.currency ? `Saved as ${c.currency} ${c.amount}` : undefined} />
                  <select className="field" aria-label={`${label} ${n + 1} currency`} value={cur} onChange={pickFor(cur, chargeCurrency(i))}>
                    {data.currencies.map((x) => <option key={x}>{x}</option>)}
                  </select>
                  <button type="button" className="file-act" onClick={() => set({ ...f, charges: f.charges.filter((_, j) => j !== i) })} aria-label={`Remove ${label.toLowerCase()} ${n + 1}`} title="Remove">{Icon.close(16)}</button>
                </div>
              );
            })}
            {err[kind] && <p role="alert" className="field-err">{err[kind]}</p>}
            <div className="charges-foot">
              <button type="button" className="btn-link" onClick={() => set({ ...f, charges: [...f.charges, blankCharge(data.currencies, kind)] })}>
                {Icon.plus(14)} Add {kind === 'tax' ? 'a tax or duty' : 'a shipping line charge'}
              </button>
              {rows.length > 0 && <span className="small muted num">Total {moneyList(chargeTotals([toBody(f)], kind))}</span>}
            </div>
          </fieldset>
        );
      })}
    </>
  );
}

// Free days at each stage reached and the two daily rates; demurrage and storage are
// worked out from them as they are typed.
interface FreeDaysProps {
  f: ShipmentForm;
  set: (f: ShipmentForm) => void;
  data: Snapshot;
  idp: string;
  err: Problems;
  canPop?: boolean;
  dock?: HTMLElement | null;
  title?: string;
}

// The free days block where it belongs: in the form, or, popped out, in its own panel in the
// left column with a note left in the form. It is the same form either way, so edits there
// save with the rest of the shipment.
function FreeDays(props: FreeDaysProps) {
  const [out, setOut] = usePanelOut('free');
  const { canPop, dock, title } = props;
  if (!canPop) return <FreeDaysBody {...props} />;
  const toggle = (
    <button type="button" className="gate-link hist-toggle" onClick={() => setOut(!out)}
      title={out ? 'Put the free days back in the editor' : 'Show the free days beside the consignments table'}>
      {out ? 'Put back' : <>{Icon.external(13)} Pop out</>}
    </button>
  );
  if (!out) return <FreeDaysBody {...props} tool={toggle} />;
  return (
    <>
      <div className="free-edit free-away">
        <span className="label">Free days, demurrage and storage</span>
        <p className="small muted act-empty">Open beside the consignments table. {toggle}</p>
      </div>
      {dock && createPortal(
        <aside className="free-dock" aria-label={`Free days, demurrage and storage of ${title}`}>
          <div className="hw-bar">
            <span className="hw-title"><b>Free days</b> <span className="hw-item">{title}</span></span>
            <button type="button" className="icon-btn" onClick={() => setOut(false)} aria-label="Put the free days back in the editor" title="Put back in the editor">{Icon.close(16)}</button>
          </div>
          <div className="hw-body"><FreeDaysBody {...props} idp={`${props.idp}-dock`} bare /></div>
        </aside>,
        dock
      )}
    </>
  );
}

function FreeDaysBody({ f, set, data, idp, err, tool, bare }: FreeDaysProps & { tool?: ReactNode; bare?: boolean }) {
  const body = toBody(f);
  const now = darToday();
  const calc = fees({ stageLog: body.stageLog, demurrageRate: body.demurrageRate, storageRate: body.storageRate }, now);
  // A rate shows in the currency picked in the header; it is saved in the currency it was
  // typed in, named under it when that differs.
  const shown = useShownCurrency();
  const savedAs = (amount: string, cur: string) => `${cur} ${PLAIN.format(amountOf(amount))}`;
  const setStage = (i: number, k: 'enteredOn' | 'freeDays') => (e: ChangeEvent<HTMLInputElement>) =>
    set({ ...f, stageLog: f.stageLog.map((x, j) => (j === i ? { ...x, [k]: e.target.value } : x)) });
  const rateAmount = (k: 'demurrage' | 'storage', cur: string) => (e: ChangeEvent<HTMLInputElement>) =>
    set({ ...f, [`${k}Amount`]: e.target.value, [`${k}Currency`]: cur });
  const rateCurrency = (k: 'demurrage' | 'storage') => (to: string) => set({ ...f, [`${k}Currency`]: to });
  // Phases opened or folded by hand; the rest follow where the shipment is.
  const [folds, setFolds] = useState<Partial<Record<PhaseKey, boolean>>>({});
  return (
    <fieldset className="free-edit">
      {bare
        ? <legend className="sr-only">Free days, demurrage and storage</legend>
        : <legend className="label free-legend">Free days, demurrage and storage{tool}</legend>}
      {/* The stages reached, folded by phase: the phase the shipment is in stays open, earlier
          ones fold to a line with how their free days went. A phase with a problem opens. */}
      <div className="free-phases">
        {PHASES.map((p) => {
          const rows = f.stageLog.map((e, i) => ({ e, i, n: data.stages.indexOf(e.stage) }))
            .filter(({ n }) => n >= p.from && n <= p.to);
          if (!rows.length) return null;
          const current = rows.some(({ i }) => i === f.stageLog.length - 1);
          const problem = rows.some(({ e }) => (e.freeDays.trim() !== '' && !/^\d{1,3}$/.test(e.freeDays.trim())) || (e.enteredOn && e.enteredOn > now));
          const over = rows.reduce((t, { i }) => t + (calc.clocks[i]?.daysOver || 0), 0);
          const unset = rows.filter(({ i }) => calc.clocks[i]?.daysUsed == null).length;
          const isOpen = problem || (folds[p.key] ?? current);
          const first = rows[0].n + 1, last = rows[rows.length - 1].n + 1;
          return (
            <details key={p.key} className={`free-phase${current ? ' is-current' : ''}`} open={isOpen}
              onToggle={(ev) => { const o = (ev.currentTarget as HTMLDetailsElement).open; if (o !== isOpen) setFolds({ ...folds, [p.key]: o }); }}>
              <summary>
                <span className="free-phase-chev" aria-hidden="true">{Icon.chevronDown(14)}</span>
                <span className="dot" aria-hidden="true" style={{ background: p.color }} />
                <span className="free-phase-name">{p.label}</span>
                <span className="free-phase-range num">{first === last ? `Stage ${first}` : `Stages ${first}–${last}`}</span>
                <span className={`free-phase-state num${over ? ' is-over' : ''}`}>
                  {current ? <span className="free-here">Now</span>
                    : over ? `${plural(over, 'day')} over`
                    : unset === rows.length ? 'No start days' : 'Within free days'}
                </span>
              </summary>
              <ol className="free-rows" aria-label={`${p.label}: stages reached`}>
                {rows.map(({ e, i, n }) => {
                  const c = calc.clocks[i];
                  const here = i === f.stageLog.length - 1;
                  return (
                    <li key={e.stage} className={`free-row${here ? ' is-now' : ''}`}>
                      <span className="free-stage"><span className="num">{n + 1}.</span> {e.stage}{here && <span className="free-here">Now</span>}</span>
                      <span className={`num free-used${c?.daysOver ? ' is-over' : ''}`}>
                        {c?.daysUsed == null ? 'No start day' : c.freeDays === null ? plural(c.daysUsed, 'day') : c.daysOver ? `${plural(c.daysOver, 'day')} over` : `Day ${c.daysUsed} of ${c.freeDays}`}
                      </span>
                      <label className="free-cap">Began
                        <input type="date" className="field" value={e.enteredOn} max={now} onChange={setStage(i, 'enteredOn')} />
                      </label>
                      <label className="free-cap">Free days
                        <input className="field num" inputMode="numeric" placeholder="None" value={e.freeDays} onChange={setStage(i, 'freeDays')} />
                      </label>
                    </li>
                  );
                })}
              </ol>
            </details>
          );
        })}
      </div>
      {err.free && <p role="alert" className="field-err">{err.free}</p>}
      <div className="rate-grid">
        {([['demurrage', 'Cost of Demurrage Per Day', f.demurrageAmount, f.demurrageCurrency], ['storage', 'Cost of Storage Per Day', f.storageAmount, f.storageCurrency]] as const).map(([k, label, typed, typedIn]) => {
          const [amount, cur] = asPicked(typed, typedIn, shown, data.currencies);
          return (
            <div key={k}>
              <label className="label" htmlFor={`${idp}-${k}`}>{label}</label>
              <div className="rate-row">
                <input id={`${idp}-${k}`} className="field num" inputMode="decimal" placeholder="0" value={amount} onChange={rateAmount(k, cur)} />
                <select className="field" aria-label={`${label} currency`} value={cur} onChange={pickFor(cur, rateCurrency(k))}>
                  {data.currencies.map((x) => <option key={x}>{x}</option>)}
                </select>
              </div>
              {cur !== typedIn && <p className="rate-shown small muted num">Saved as {savedAs(typed, typedIn)} a day</p>}
            </div>
          );
        })}
      </div>
      {err.rates && <p role="alert" className="field-err">{err.rates}</p>}
      <p className="free-total small" role="status">
        <b className="num">{plural(calc.daysOver, 'day')}</b> past free days
        {calc.demurrage && <> · Demurrage <b className="num">{money(calc.demurrage.amount, calc.demurrage.currency)}</b></>}
        {calc.storage && <> · Storage <b className="num">{money(calc.storage.amount, calc.storage.currency)}</b></>}
      </p>
    </fieldset>
  );
}

interface EditorProps {
  item: Item;
  data: Snapshot;
  act: Action;
  toast: Toast;
  // Shown on a phone, where the editor slides over the list.
  open: boolean;
  onDelete: (item: Item) => void;
  onClose: () => void;
  // Opened from a notice: the change to mark in the history.
  mark?: HistoryMark | null;
  // The left-column slot the free days render into while popped out.
  freeDock?: HTMLElement | null;
}

function Editor({ item, data, act, toast, open, onDelete, onClose, mark, freeDock }: EditorProps) {
  const [f, setF] = useState(() => fromItem(item));
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const files = useItemFiles(item, toast);
  const me = useSession().data?.email || null;
  const preview = { ...item, ...toBody(f) };

  // Autosave: a valid change is saved after a short pause, with no Save button.
  // `known` is the shipment as the server has it; `failed` is a version the server refused,
  // so it is not sent again until it changes.
  const body = JSON.stringify(toBody(f));
  const known = useRef(JSON.stringify(toBody(fromItem(item))));
  const inFlight = useRef<string | null>(null);
  const failed = useRef<string | null>(null);
  const bad = Object.keys(problems(f)).length > 0;
  const dirty = body !== known.current;
  const send = (b: string) => {
    inFlight.current = b;
    setSaving(true);
    act.mutate({ path: `/items/${item.no}`, method: 'PATCH', body: JSON.parse(b) }, {
      onSuccess: () => { failed.current = null; setError(null); },
      onError: (e) => { failed.current = b; setError(e.message); },
      onSettled: () => { inFlight.current = null; setSaving(false); }
    });
  };
  // A newer version arrives (this save, or another SAS user): take it unless typing is under way.
  useEffect(() => {
    const fresh = JSON.stringify(toBody(fromItem(item)));
    if (body === known.current || body === fresh) setF(fromItem(item));
    known.current = fresh;
  }, [item.updatedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    // known.current is read here, not `dirty`: a save that just landed has already moved it.
    if (body === known.current || saving || body === failed.current) return undefined;
    const t = setTimeout(() => {
      if (body === known.current) return;
      if (bad) setTried(true);
      else send(body);
    }, 700);
    return () => clearTimeout(t);
  }, [body, saving]); // eslint-disable-line react-hooks/exhaustive-deps
  // Leaving this shipment with a change still waiting: save it now.
  const latest = useRef({ body, dirty, bad });
  latest.current = { body, dirty, bad };
  useEffect(() => () => {
    const l = latest.current;
    if (l.dirty && !l.bad && l.body !== inFlight.current && l.body !== failed.current) send(l.body);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const state = error && body === failed.current ? { tone: 'err', text: `Not saved: ${error}` }
    : bad && tried ? { tone: 'err', text: 'Fix the highlighted field' }
    : saving || dirty ? { tone: 'busy', text: 'Saving…' }
    : { tone: 'ok', text: 'All changes saved' };

  return (
    <aside aria-label="Edit shipment" className={open ? 'detail review open' : 'detail review'} style={{ flexBasis: 400 }}>
      <div className="close-sm">
        <span style={{ fontWeight: 600 }}>Edit shipment</span>
        <button className="icon-btn" onClick={onClose} aria-label="Close editor">{Icon.close()}</button>
      </div>
      <header className="review-head">
        <div className="review-meta"><span className="eyebrow">{item.site}</span><PhaseTag stages={data.stages} it={item} /></div>
        <h2 className="consignment-h">{item.title}</h2>
        <TrackIdLine code={item.trackCode} />
        <div className="review-head-status">
          <span className="small ink2">Stage {data.stages.indexOf(item.stage) + 1} of {data.stages.length} · {item.stage}</span>
          <button type="button" className="ch-delete review-delete" onClick={() => onDelete(item)} disabled={act.isPending}
            aria-label={`Delete shipment ${item.title}`} title="Delete shipment">
            {Icon.trash(16)}
          </button>
        </div>
        <div className="review-head-dates">
          <span>Created {dateTimeLong(item.createdAt)}</span>
          <span>Updated {dateTimeLong(item.updatedAt)}{item.history?.[0] ? ` by ${whoLabel(item.history[0].by, me)}` : ''}</span>
        </div>
      </header>

      <div className="review-scroll">
        <section className="detail-sec" aria-labelledby="tl-title">
          <div className="review-sec-head"><h3 id="tl-title">Progress RAI sees</h3><span className="small muted">{stepLabel(data.stages, preview)}</span></div>
          <StageTimeline stages={data.stages} it={preview} />
        </section>

        <LiveTracking item={item} act={act} />

        <div className="detail-sec form-stack">
          <ShipmentFields f={f} set={setF} data={data} tried={tried} idp="e" reached={data.stages.indexOf(item.stage)} freeDock={freeDock} canPop title={item.title} />
        </div>

        <section className="detail-sec" aria-labelledby="files-title">
          <div className="review-sec-head">
            <h3 id="files-title">Documents</h3><span className="num small muted">{plural(item.files.length, 'file')}</span>
          </div>
          {DOC_KINDS.map(({ kind, label }) => {
            const other = DOC_KINDS.find((d) => d.kind !== kind)!;
            const list = item.files.filter((x) => docKindOf(x) === kind);
            return (
              <div key={kind} className="doc-group">
                <h4 className="doc-group-title">{label}<span className="num label-opt">{plural(list.length, 'file')}</span></h4>
                <FileList files={list} onOpen={files.setViewing} onRemove={files.remove} removing={files.removing}
                  onMove={(x) => files.move(x, other.kind)} moveLabel={`Move to ${other.label}`} />
                <FilePicker onPick={(picked) => files.add(picked, kind)} progress={files.progress?.kind === kind ? files.progress : null}
                  disabled={!!files.progress && files.progress.kind !== kind}
                  errors={files.errors.kind === kind ? files.errors.list : []} />
              </div>
            );
          })}
          {files.viewing && <FileViewer file={files.viewing} files={item.files.filter((x) => x.viewable)} onClose={() => files.setViewing(null)} />}
        </section>

        <DetachableHistory entries={item.history || []} me={me} empty={HISTORY_EMPTY} mark={mark} />
      </div>

      <footer className="review-dock autosave-dock" aria-label="Save status">
        <p role="status" className={`autosave autosave-${state.tone}`}>
          {state.tone === 'ok' && Icon.check(14)}{state.text}
        </p>
      </footer>
    </aside>
  );
}

// Live tracking with Ship24: the team looks the shipment up by hand, as each lookup is one
// call from the Ship24 per-call plan. The results stay on the shipment until the next lookup.
function LiveTracking({ item, act }: { item: Item; act: Action }) {
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const lt = item.liveTrack;
  if (!lt) return null;
  // Ship24 follows one number: the container, else the B/L.
  const by = lt.by.container ? `container ${lt.by.container}` : lt.by.bl ? `B/L ${lt.by.bl}` : '';
  const run = () => {
    setErr(null);
    setBusy(true);
    act.mutate({ path: `/items/${item.no}/live`, method: 'POST', body: {} }, { onError: (e) => setErr(e.message), onSettled: () => setBusy(false) });
  };
  return (
    <section className="detail-sec" aria-labelledby="live-title">
      <div className="review-sec-head">
        <h3 id="live-title">Live tracking</h3>
        {by && item.voyage && <button type="button" className="btn-link" onClick={run} disabled={busy}>{busy ? 'Looking up…' : 'Look up again'}</button>}
      </div>
      {!by ? <p className="small muted">Add the B/L number below, or a container number, to look it up.</p>
        : item.voyage ? <VoyageView v={item.voyage} /> : (
        <div className="live-start">
          <p className="small ink2">Get the carrier's latest on {by} from Ship24. Each lookup uses one call from the Ship24 plan; the results stay here until you look again.</p>
          {!lt.courier && <p className="small muted">Ship24 does not list {item.site}, so it will try to recognise the number itself and may not find it.</p>}
          <button type="button" className="btn btn-s" onClick={run} disabled={busy}>{busy ? 'Looking up…' : 'Get results from Ship24'}</button>
        </div>
      )}
      {(err || lt.error) && <p role="alert" className="field-err">{err || lt.error}</p>}
    </section>
  );
}

// Attach and remove documents on an existing shipment. Uploads start as soon as files are picked.
function useItemFiles(item: Item, toast: Toast) {
  const upload = useUpload();
  const act = useAction({ onError: (e) => toast(e.message) });
  // Which group an upload or its failures belong to, so each shows under its own picker.
  const [progress, setProgress] = useState<(UploadProgress & { kind: DocKind }) | null>(null);
  const [errors, setErrors] = useState<{ kind: DocKind | null; list: UploadFailure[] }>({ kind: null, list: [] });
  const [viewing, setViewing] = useState<FileInfo | null>(null);
  const [removing, setRemoving] = useState<number | null>(null);
  const add = async (picked: File[], kind: DocKind) => {
    setErrors({ kind: null, list: [] });
    try {
      const failed = await upload(item.no, picked, (p) => setProgress({ ...p, kind }), undefined, kind);
      setErrors({ kind, list: failed });
      const ok = picked.length - failed.length;
      const label = DOC_KINDS.find((d) => d.kind === kind)!.label;
      if (ok) toast(ok === 1 ? `Added to ${label}` : `${ok} documents added to ${label}`);
    } finally {
      setProgress(null);
    }
  };
  const move = (file: FileInfo, kind: DocKind) => {
    setRemoving(file.id);
    act.mutate({ path: `/items/${item.no}/files/${file.id}`, method: 'PATCH', body: { kind } }, {
      onSuccess: () => toast(`${file.name} moved to ${DOC_KINDS.find((d) => d.kind === kind)!.label}`),
      onSettled: () => setRemoving(null)
    });
  };
  const remove = (file: FileInfo) => {
    setRemoving(file.id);
    act.mutate({ path: `/items/${item.no}/files/${file.id}`, method: 'DELETE' }, {
      onSuccess: () => toast(`${file.name} removed`),
      onSettled: () => setRemoving(null)
    });
  };
  return { add, move, remove, removing, progress, errors, viewing, setViewing };
}

interface NewShipmentProps {
  data: Snapshot;
  act: Action;
  toast: Toast;
  // The new shipment's number, or null when the sheet closed without adding one.
  onDone: (no: number | null) => void;
}

function NewShipment({ data, act, toast, onDone }: NewShipmentProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const [f, setF] = useState<ShipmentForm>(() => blankShipment(data));
  const [tried, setTried] = useState(false);
  // Documents wait here, by kind, until the shipment exists, then upload one by one.
  const [waiting, setWaiting] = useState<Record<DocKind, File[]>>({ bl: [], shipping: [] });
  const pending = [...waiting.bl, ...waiting.shipping];
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const upload = useUpload();
  const tooBig = pending.filter((p) => p.size > MAX_FILE);
  const pick = (kind: DocKind) => (list: File[]) => setWaiting((w) => ({
    ...w, [kind]: [...w[kind], ...list.filter((n) => !pending.some((c) => c.name === n.name && c.size === n.size))]
  }));
  useEffect(() => { ref.current?.showModal(); }, []);
  const save = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (Object.keys(problems(f)).length || tooBig.length) return;
    act.mutate({ path: '/items', body: toBody(f) }, {
      onSuccess: async (snap) => {
        const no = Math.max(...snap.items.map((i) => i.no));
        if (pending.length) {
          let failed: UploadFailure[] = [];
          try {
            // One progress run across both kinds.
            for (const { kind } of DOC_KINDS) {
              const before = pending.indexOf(waiting[kind][0]);
              failed = failed.concat(await upload(no, waiting[kind], (p) => setProgress({ ...p, index: before + p.index, total: pending.length }), undefined, kind));
            }
          } catch {
            return;
          }
          setProgress(null);
          if (failed.length) toast(`Shipment added, but ${failed.length === 1 ? `${failed[0].name} was` : `${failed.length} files were`} not attached. Open it to try again.`);
          else toast(pending.length === 1 ? 'Shipment added with 1 document' : `Shipment added with ${pending.length} documents`);
        } else toast('Shipment added');
        onDone(no);
      }
    });
  };
  const busy = act.isPending || !!progress;
  const close = () => ref.current?.close();
  return (
    <dialog ref={ref} className="dialog sheet ni-sheet" onClose={() => onDone(null)} aria-labelledby="new-title">
      <form onSubmit={save} noValidate className="sheet-form">
        <header className="sheet-head">
          <div style={{ minWidth: 0 }}>
            <h2 id="new-title" className="sheet-title">New shipment</h2>
          </div>
          <button type="button" className="icon-btn" onClick={close} aria-label="Close">{Icon.close(18)}</button>
        </header>

        <div className="ni-body">
          <div className="sheet-body ni-main">
            <ShipmentFields f={f} set={setF} data={data} tried={tried} idp="n" />
          </div>

          <section className={`ni-files${pending.length ? ' has-files' : ''}`} aria-labelledby="ni-files-title">
            <div className="ni-files-head">
              <h3 id="ni-files-title" className="ni-files-title">Documents <span className="label-opt">Optional</span></h3>
              {pending.length > 0 && (
                <span className="ni-files-count num">{pending.length} {pending.length === 1 ? 'file' : 'files'} · {fileSize(pending.reduce((n, p) => n + p.size, 0))}</span>
              )}
            </div>
            {progress && <FilePicker onPick={() => {}} progress={progress} disabled />}
            {DOC_KINDS.map(({ kind, label }) => (
              <div key={kind} className="doc-group">
                <h4 className="doc-group-title">{label}</h4>
                {!progress && <FilePicker onPick={pick(kind)} disabled={busy} />}
                <PendingFiles files={waiting[kind]} disabled={busy}
                  onRemove={(i) => setWaiting((w) => ({ ...w, [kind]: w[kind].filter((_, j) => j !== i) }))}
                  error={(p) => (p.size > MAX_FILE ? 'over 25 MB, remove it to continue' : null)} />
              </div>
            ))}
          </section>
        </div>

        <footer className="sheet-foot">
          <button type="button" className="btn btn-s" onClick={close} disabled={!!progress}>Cancel</button>
          <button type="submit" className="btn btn-p" disabled={busy || tooBig.length > 0} aria-busy={busy}>{progress ? 'Uploading…' : act.isPending ? 'Adding…' : 'Add shipment'}</button>
        </footer>
      </form>
    </dialog>
  );
}
