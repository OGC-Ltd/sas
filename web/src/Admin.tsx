import { useEffect, useRef, useState } from 'react';
import { useAction, useUpload, useSession, MAX_FILE } from './api';
import type { ChangeEvent, ChangeEventHandler, FormEvent, MouseEvent } from 'react';
import type { Action, UploadFailure, UploadProgress } from './api';
import type { ChargeKind, DeletedItem, DocKind, FileInfo, Item, Snapshot } from '../../shared/api';
import type { PhaseKey } from './model';
import type { Toast } from './ui';
import { ActivityList, whoLabel } from './Activity';
import { ClientLinks } from './ClientLinks';
import { Team } from './Team';
import { ShippingLines } from './ShippingLines';
import { ChatDock } from './Chat';
import { useOpenShipment } from './Notifications';
import { plural, lineStats, dateLong, dateTimeLong, PHASES, phaseOf, isOverdue, moneyList, money, chargeTotals, stepLabel, dayShort, CHARGE_KINDS, DOC_KINDS, docKindOf } from './model';
import { Header, Footer, Overview, FileList, FilePicker, FileViewer, PendingFiles, fileSize, SiteFilterPill, ShipmentRow, Icon, useSiteFilter, useCollapsed, GroupHead, FoldAll, useToast, PhaseTag, StageTimeline, Empty, useStageFilter, useCostFilter } from './ui';
import { ImportSheet } from './ImportSheet';
import { darToday, fees } from '../../shared/fees';

// The SAS team's view: every shipment, grouped by shipping line, editable in place.
// A phase tab: every shipment, one phase, or the overdue ones.
type Tab = 'all' | PhaseKey | 'overdue';

export default function Admin({ data }: { data: Snapshot }) {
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
  const visible = (i: Item) => stageF.match(i) && costF.match(i) && inTab(i) && filter.match(i.site);
  const groups = lineStats(items, data.sites)
    .map((g) => ({ ...g, shown: g.items.filter(visible) }))
    .filter((g) => g.shown.length > 0);
  const item = items.find((i) => i.no === sel) || items[0];
  const pick = (no: number) => { setSel(no); setPanel(true); };
  // A notice opens its shipment in the editor.
  useOpenShipment(pick);
  const removeItem = (removed: Item) => act.mutate({ path: `/items/${removed.no}`, method: 'DELETE' }, {
    onSuccess: () => {
      setSel(items.find((i) => i.no !== removed.no)?.no);
      setPanel(false);
      toast(`${removed.title} deleted`);
    }
  });
  const restoreItem = (restored: DeletedItem) => act.mutate({ path: `/items/${restored.no}/restore` }, {
    onSuccess: () => toast(`${restored.title} restored`)
  });

  return (
    <div className="page">
      <Header role="SAS team" crumb={`Today · ${dateLong(new Date())}`} />
      <main className="wrap">
        <section className="hero hero-decide">
          <div className="decide-head">
            <div className="eyebrow">SAS Logistics · Shipment tracker</div>
            <h1 className="decide-title">RAI shipments</h1>
            <p className="decide-sub">
              {plural(items.length, 'shipment')} on {plural(data.sites.length, 'shipping line')}. Keep each stage, status and charge current; RAI sees every save at once.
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

        <Overview items={items} stages={stages} sites={data.sites} filter={filter} stageFilter={stageF} costFilter={costF} onManageLines={() => setManaging(true)} />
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

        <div className="split">
          <section aria-label="Shipments" className="list">
            <div className="head" aria-hidden="true"><span>Consignment</span><span className="h-work">Stage</span><span>Phase · dates</span></div>
            {groups.map((g) => {
              const open = collapsed.isOpen(g.site);
              const id = `grp-${g.site.replace(/\W+/g, '-')}`;
              return (
                <div key={g.site}>
                  <GroupHead site={g.site} open={open} onToggle={collapsed.toggle} controls={id}>
                    <span className="group-title">{g.site} <span className="muted" style={{ fontWeight: 400, fontSize: 13 }}>{plural(g.shown.length, 'shipment')}</span></span>
                    <span className="num ink2 small">Due {moneyList(g.charges)}</span>
                  </GroupHead>
                  <div id={id} hidden={!open}>
                    {g.shown.map((it) => <ShipmentRow key={it.no} it={it} stages={stages} current={it.no === item?.no} onPick={pick} />)}
                  </div>
                </div>
              );
            })}
            {groups.length === 0 && (
              <Empty title={items.length ? 'No shipments in this view' : 'No shipments yet'}>
                {items.length ? (costF.label ? `No shipment here has ${costF.label.toLowerCase()}. Pick the tile again to show them all.` : 'Try another phase or shipping line.') : 'Add the first one with New shipment, or Upload Excel.'}
              </Empty>
            )}
          </section>

          {/* Re-keyed on updatedAt so a save from another SAS page resets the form to what is now true. */}
          {item && <Editor key={item.no} item={item} data={data} act={act} toast={toast} open={panel} onDelete={removeItem} onClose={() => setPanel(false)} />}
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
type Problems = Partial<Record<'title' | 'site' | 'finishDate' | 'eta' | 'exitContainer' | 'free' | 'rates' | ChargeKind, string>>;

const blankCharge = (currencies: string[], kind: ChargeKind): FormCharge => ({ name: '', amount: '', currency: currencies[0], kind });
const blankShipment = (data: Snapshot): ShipmentForm => ({
  site: data.sites[0] || '', title: '', info: '', stage: data.stages[0], startDate: '', finishDate: '', eta: '', charges: [],
  exitPlate: '', exitContainer: '', exitTag: '',
  stageLog: [{ stage: data.stages[0], enteredOn: darToday(), freeDays: '' }],
  demurrageAmount: '', demurrageCurrency: data.currencies[1] || data.currencies[0], storageAmount: '', storageCurrency: data.currencies[0]
});
const fromItem = (it: Item): ShipmentForm => ({
  site: it.site, title: it.title, info: it.info, stage: it.stage,
  startDate: it.startDate || '', finishDate: it.finishDate || '', eta: it.eta || '',
  charges: it.charges.map((c) => ({ ...c, amount: String(c.amount) })),
  exitPlate: it.exitPlate || '', exitContainer: it.exitContainer || '', exitTag: it.exitTag || '',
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
const rateBody = (amount: string, currency: string) => (amount.trim() ? { amount: amountOf(amount), currency } : null);
// A container number as the server keeps it: capitals, no spaces or dashes.
const containerOf = (v: string) => v.toUpperCase().replace(/[\s-]/g, '');
// What the server gets: blank charge rows are dropped, amounts become numbers.
const toBody = ({ demurrageAmount, demurrageCurrency, storageAmount, storageCurrency, ...f }: ShipmentForm) => ({
  ...f,
  site: f.site.trim(), title: f.title.trim(),
  stageLog: f.stageLog.map((e) => ({ stage: e.stage, enteredOn: e.enteredOn || null, freeDays: e.freeDays.trim() === '' ? null : Number(e.freeDays) })),
  demurrageRate: rateBody(demurrageAmount, demurrageCurrency),
  storageRate: rateBody(storageAmount, storageCurrency),
  charges: f.charges.filter((c) => c.name.trim() || String(c.amount).trim())
    .map((c) => ({ name: c.name.trim(), amount: Number(String(c.amount).replace(/,/g, '')), currency: c.currency, kind: c.kind })),
  exitPlate: f.exitPlate.trim().toUpperCase().replace(/\s+/g, ' '), exitContainer: containerOf(f.exitContainer.trim()), exitTag: f.exitTag.trim()
});
function problems(f: ShipmentForm) {
  const out: Problems = {};
  if (!f.title.trim()) out.title = 'Enter the consignment number.';
  if (!f.site.trim()) out.site = 'Pick the shipping line. Add it under By shipping line if it is missing.';
  if (f.startDate && f.finishDate && f.finishDate < f.startDate) out.finishDate = 'The finish date is before the start date.';
  if (f.startDate && f.eta && f.eta < f.startDate) out.eta = 'The ETA is before the start date.';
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
}

function ShipmentFields({ f, set, data, tried, idp, reached = -1 }: ShipmentFieldsProps) {
  const [confirmReset, setConfirmReset] = useState(false);
  const err: Problems = tried ? problems(f) : {};
  const field = (k: TextField) => (e: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => set({ ...f, [k]: e.target.value });
  const setCharge = (i: number, k: keyof FormCharge) => (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => set({ ...f, charges: f.charges.map((c, j) => (j === i ? { ...c, [k]: e.target.value } : c)) });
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
          {data.stages.map((s, i) => (
            <option key={s} value={s} disabled={i > reached + 1}>{i + 1}. {s}{i > reached + 1 ? ' · locked' : ''}</option>
          ))}
        </select>
        <p className="small muted" style={{ marginTop: 6 }}>
          {reached > 0 && f.stage === data.stages[0] ? 'Back at stage 1: the shipment restarts from the beginning.' : reached < 0 ? 'A new shipment starts at stage 1.' : reached >= data.stages.length - 1 ? 'This shipment has reached the last stage.' : `Stages open one at a time: next is ${reached + 2}. ${data.stages[reached + 1]}.`}
        </p>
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
        <label className="label" htmlFor={`${idp}-eta`}>ETA · expected arrival <span className="label-opt">Pick on the calendar</span></label>
        <div className="eta-row">
          <DateField id={`${idp}-eta`} value={f.eta} min={f.startDate || undefined} onChange={field('eta')} invalid={!!err.eta} />
          {f.eta && <button type="button" className="btn-link" onClick={() => set({ ...f, eta: '' })}>Clear</button>}
        </div>
        {err.eta && <p role="alert" className="field-err">{err.eta}</p>}
      </div>

      <FreeDays f={f} set={set} data={data} idp={idp} err={err} />

      {atExit && (
        <fieldset className="exit-edit">
          <legend className="label">Port Exit <span className="label-opt">Optional</span></legend>
          <p className="small muted exit-sub">The truck that loaded the cargo, and the container it carries.</p>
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
            <legend className="label">{label} <span className="label-opt">For information · nothing is paid here</span></legend>
            {rows.map(({ c, i }, n) => (
              <div key={i} className="charge-row">
                <input className="field" aria-label={`${label} ${n + 1} name`} placeholder={example} value={c.name} onChange={setCharge(i, 'name')} />
                <input className="field num" aria-label={`${label} ${n + 1} amount`} inputMode="decimal" placeholder="0" value={c.amount} onChange={setCharge(i, 'amount')} />
                <select className="field" aria-label={`${label} ${n + 1} currency`} value={c.currency} onChange={setCharge(i, 'currency')}>
                  {data.currencies.map((cur) => <option key={cur}>{cur}</option>)}
                </select>
                <button type="button" className="file-act" onClick={() => set({ ...f, charges: f.charges.filter((_, j) => j !== i) })} aria-label={`Remove ${label.toLowerCase()} ${n + 1}`} title="Remove">{Icon.close(16)}</button>
              </div>
            ))}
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
function FreeDays({ f, set, data, idp, err }: { f: ShipmentForm; set: (f: ShipmentForm) => void; data: Snapshot; idp: string; err: Problems }) {
  const body = toBody(f);
  const now = darToday();
  const calc = fees({ stageLog: body.stageLog, demurrageRate: body.demurrageRate, storageRate: body.storageRate }, now);
  const setStage = (i: number, k: 'enteredOn' | 'freeDays') => (e: ChangeEvent<HTMLInputElement>) =>
    set({ ...f, stageLog: f.stageLog.map((x, j) => (j === i ? { ...x, [k]: e.target.value } : x)) });
  const field = (k: 'demurrageAmount' | 'demurrageCurrency' | 'storageAmount' | 'storageCurrency') =>
    (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => set({ ...f, [k]: e.target.value });
  return (
    <fieldset className="free-edit">
      <legend className="label">Free days, demurrage and storage <span className="label-opt">Typed by SAS · worked out daily</span></legend>
      <p className="small muted free-sub">The day each stage began, and the free days it allows. Leave free days empty where no charge runs.</p>
      <ol className="free-rows" aria-label="Stages reached">
        {f.stageLog.map((e, i) => {
          const c = calc.clocks[i];
          const n = data.stages.indexOf(e.stage) + 1;
          const here = i === f.stageLog.length - 1;
          return (
            <li key={e.stage} className={`free-row${here ? ' is-now' : ''}`}>
              <span className="free-stage"><span className="num">{n}.</span> {e.stage}{here && <span className="free-here">Now</span>}</span>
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
      {err.free && <p role="alert" className="field-err">{err.free}</p>}
      <div className="rate-grid">
        {([['demurrage', 'Demurrage a day', f.demurrageAmount, f.demurrageCurrency], ['storage', 'Storage a day', f.storageAmount, f.storageCurrency]] as const).map(([k, label, amount, cur]) => (
          <div key={k}>
            <label className="label" htmlFor={`${idp}-${k}`}>{label}</label>
            <div className="rate-row">
              <input id={`${idp}-${k}`} className="field num" inputMode="decimal" placeholder="0" value={amount} onChange={field(k === 'demurrage' ? 'demurrageAmount' : 'storageAmount')} />
              <select className="field" aria-label={`${label} currency`} value={cur} onChange={field(k === 'demurrage' ? 'demurrageCurrency' : 'storageCurrency')}>
                {data.currencies.map((x) => <option key={x}>{x}</option>)}
              </select>
            </div>
          </div>
        ))}
      </div>
      {err.rates && <p role="alert" className="field-err">{err.rates}</p>}
      <p className="free-total small" role="status">
        <b className="num">{plural(calc.daysOver, 'day')}</b> past free days
        {calc.demurrage && <> · Demurrage <b className="num">{money(calc.demurrage.amount, calc.demurrage.currency)}</b></>}
        {calc.storage && <> · Storage <b className="num">{money(calc.storage.amount, calc.storage.currency)}</b></>}
        {calc.daysOver > 0 && !calc.demurrage && !calc.storage && <> · add a daily rate to see the cost</>}
        <span className="muted"> · as of {dayShort(now)}</span>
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
}

function Editor({ item, data, act, toast, open, onDelete, onClose }: EditorProps) {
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
    : bad && tried ? { tone: 'err', text: 'Fix the highlighted field and it saves by itself.' }
    : saving || dirty ? { tone: 'busy', text: 'Saving…' }
    : { tone: 'ok', text: 'All changes saved. RAI sees them straight away.' };

  return (
    <aside aria-label="Edit shipment" className={open ? 'detail review open' : 'detail review'} style={{ flexBasis: 400 }}>
      <div className="close-sm">
        <span style={{ fontWeight: 600 }}>Edit shipment</span>
        <button className="icon-btn" onClick={onClose} aria-label="Close editor">{Icon.close()}</button>
      </div>
      <header className="review-head">
        <div className="review-meta"><span className="eyebrow">{item.site}</span><PhaseTag stages={data.stages} it={item} /></div>
        <h2 className="consignment-h">{item.title}</h2>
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

        <div className="detail-sec form-stack">
          <ShipmentFields f={f} set={setF} data={data} tried={tried} idp="e" reached={data.stages.indexOf(item.stage)} />
        </div>

        <section className="detail-sec" aria-labelledby="files-title">
          <div className="review-sec-head">
            <h3 id="files-title">Documents</h3><span className="num small muted">{plural(item.files.length, 'file')}</span>
          </div>
          {DOC_KINDS.map(({ kind, label, hint }) => {
            const other = DOC_KINDS.find((d) => d.kind !== kind)!;
            const list = item.files.filter((x) => docKindOf(x) === kind);
            return (
              <div key={kind} className="doc-group">
                <h4 className="doc-group-title">{label}<span className="num label-opt">{plural(list.length, 'file')}</span></h4>
                <FileList files={list} onOpen={files.setViewing} onRemove={files.remove} removing={files.removing}
                  onMove={(x) => files.move(x, other.kind)} moveLabel={`Move to ${other.label}`} />
                <FilePicker onPick={(picked) => files.add(picked, kind)} progress={files.progress?.kind === kind ? files.progress : null}
                  disabled={!!files.progress && files.progress.kind !== kind}
                  errors={files.errors.kind === kind ? files.errors.list : []} hint={`${hint} · up to 25 MB each`} />
              </div>
            );
          })}
          {files.viewing && <FileViewer file={files.viewing} files={item.files.filter((x) => x.viewable)} onClose={() => files.setViewing(null)} />}
        </section>

        <section className="detail-sec" aria-labelledby="hist-title">
          <div className="review-sec-head">
            <h3 id="hist-title">History</h3><span className="small muted">Only the SAS team sees this</span>
          </div>
          <ActivityList entries={item.history || []} me={me} empty="No changes recorded yet. Changes are recorded from now on, with who made them." />
        </section>
      </div>

      <footer className="review-dock autosave-dock" aria-label="Save status">
        <p role="status" className={`autosave autosave-${state.tone}`}>
          {state.tone === 'ok' && Icon.check(14)}{state.text}
        </p>
      </footer>
    </aside>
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
    <dialog ref={ref} className="dialog sheet ni-sheet" onClose={() => onDone(null)} aria-labelledby="new-title" aria-describedby="new-sub">
      <form onSubmit={save} noValidate className="sheet-form">
        <header className="sheet-head">
          <div style={{ minWidth: 0 }}>
            <h2 id="new-title" className="sheet-title">New shipment</h2>
            <p id="new-sub" className="sheet-sub">RAI sees it on their tracker as soon as it is added.</p>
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
            <p className="ni-files-sub">RAI can open and download these once the shipment is added.</p>
            {progress && <FilePicker onPick={() => {}} progress={progress} disabled />}
            {DOC_KINDS.map(({ kind, label, hint }) => (
              <div key={kind} className="doc-group">
                <h4 className="doc-group-title">{label}</h4>
                {!progress && <FilePicker onPick={pick(kind)} disabled={busy} hint={`${hint} · up to 25 MB each`} />}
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
