// Derivations shared by the RAI (client) and SAS (team) views. Both read the same snapshot.
// A shipment is an item: site = shipping line, title = consignment number, info = status.
import type { Charge, ChargeKind, DocKind, Item, Rate } from '../../shared/api';
import { shownTotals, toShown } from './currency';
import { darToday, fees } from '../../shared/fees';

export const pad2 = (n: number) => String(n).padStart(2, '0');
export const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;
export const avg = (items: Pick<Item, 'pct'>[]) => (items.length ? Math.round(items.reduce((a, i) => a + i.pct, 0) / items.length) : 0);

export type PhaseKey = 'origin' | 'transit' | 'clearance' | 'exit';
export interface Phase {
  key: PhaseKey;
  label: string;
  note: string;
  // First and last stage index in the phase.
  from: number;
  to: number;
  color: string;
}

// The 14 stages fall into four phases, used for the overview tiles, the status bar and the tabs.
export const PHASES: Phase[] = [
  { key: 'origin', label: 'At origin', note: 'Loading, export clearance, departure', from: 0, to: 2, color: 'var(--ph-origin)' },
  { key: 'transit', label: 'On the water', note: 'Ocean transit', from: 3, to: 3, color: 'var(--ph-transit)' },
  { key: 'clearance', label: 'Port & customs', note: 'Receiving to delivery order', from: 4, to: 12, color: 'var(--ph-clearance)' },
  { key: 'exit', label: 'Final exit', note: 'Leaving port for destination', from: 13, to: 13, color: 'var(--ph-exit)' }
];
export const stageIndex = (stages: string[], it: Pick<Item, 'stage'>) => Math.max(0, stages.indexOf(it.stage));
export const phaseOf = (stages: string[], it: Pick<Item, 'stage'>) => {
  const i = stageIndex(stages, it);
  return PHASES.find((p) => i >= p.from && i <= p.to) || PHASES[0];
};
export const stepLabel = (stages: string[], it: Pick<Item, 'stage'>) => `Stage ${stageIndex(stages, it) + 1} of ${stages.length}`;

// Past its finish date and not yet at the last stage.
export function isOverdue(stages: string[], it: Pick<Item, 'stage' | 'finishDate'>, now = new Date()) {
  if (!it.finishDate || stageIndex(stages, it) >= stages.length - 1) return false;
  return it.finishDate < isoDay(now);
}
export const isoDay = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

export function overview(stages: string[], items: Item[]) {
  const counts = Object.fromEntries(PHASES.map((p) => [p.key, 0])) as Record<PhaseKey, number>;
  for (const it of items) counts[phaseOf(stages, it).key] += 1;
  return {
    total: items.length,
    pct: avg(items),
    overdue: items.filter((it) => isOverdue(stages, it)).length,
    phases: PHASES.map((p) => ({ ...p, count: counts[p.key] })),
    segs: PHASES.filter((p) => counts[p.key]).map((p) => ({ key: p.key, label: p.label, count: counts[p.key], color: p.color }))
  };
}

// Charges due, summed per currency: [['TZS', 123], ['USD', 45]].
export type Totals = [currency: string, amount: number][];

// One group per shipping line, in the order lines first appear.
export function lineStats(items: Item[], lines: string[]) {
  return lines.map((line) => {
    const its = items.filter((i) => i.site === line);
    return { site: line, items: its, pct: avg(its), total: its.length, charges: allCosts(its) };
  });
}

// The two kinds of charge, and of document, in the order they are shown.
export const CHARGE_KINDS: { kind: ChargeKind; label: string; example: string }[] = [
  { kind: 'tax', label: 'Taxes and duties', example: 'e.g. Import duty' },
  { kind: 'line', label: 'Shipping line charges', example: 'e.g. D/O fee' }
];
export const DOC_KINDS: { kind: DocKind; label: string }[] = [
  { kind: 'bl', label: 'Bill of Lading' },
  { kind: 'shipping', label: 'Shipping Documents' }
];
export const docKindOf = (f: { kind?: DocKind }): DocKind => f.kind || 'shipping';

// Charges due, summed per currency; of one kind only when `kind` is given.
export function chargeTotals(items: { charges?: Charge[] }[], kind?: ChargeKind): Totals {
  const sum: Record<string, number> = {};
  for (const it of items) for (const c of it.charges || []) if (!kind || c.kind === kind) sum[c.currency] = (sum[c.currency] || 0) + c.amount;
  return Object.entries(sum).filter(([, n]) => n > 0).sort(([a], [b]) => a.localeCompare(b));
}
// The four costs on a shipment: the two kinds of charge SAS types, and the demurrage and
// storage worked out from free days and daily rates.
export type CostKey = ChargeKind | 'demurrage' | 'storage';
export const COSTS: { key: CostKey; label: string }[] = [
  { key: 'tax', label: 'Taxes and duties' },
  { key: 'line', label: 'Shipping line charges' },
  { key: 'demurrage', label: 'Demurrage' },
  { key: 'storage', label: 'Storage' }
];
type Costed = Pick<Item, 'charges' | 'stageLog' | 'demurrageRate' | 'storageRate'>;
const rateTotals = (r: Rate | null): Totals => (r && r.amount > 0 ? [[r.currency, r.amount]] : []);
const addTotals = (lists: Totals[]): Totals => {
  const sum: Record<string, number> = {};
  for (const list of lists) for (const [c, n] of list) sum[c] = Math.round(((sum[c] || 0) + n) * 100) / 100;
  return Object.entries(sum).filter(([, n]) => n > 0).sort(([a], [b]) => a.localeCompare(b));
};
// One cost on one shipment, as of today.
export function costOf(it: Costed, key: CostKey, today = darToday()): Totals {
  if (key === 'tax' || key === 'line') return chargeTotals([it], key);
  const f = fees(it, today);
  return rateTotals(key === 'demurrage' ? f.demurrage : f.storage);
}
export const costTotals = (items: Costed[], key: CostKey, today = darToday()) => addTotals(items.map((it) => costOf(it, key, today)));
// Everything due on these shipments, all four costs together.
export const allCosts = (items: Costed[], today = darToday()) => addTotals(COSTS.flatMap(({ key }) => items.map((it) => costOf(it, key, today))));

const NUM = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
// Amounts are shown in the currency picked in the header (see currency.ts).
export const money = (amount: number, currency: string) => { const [c, n] = toShown(amount, currency); return `${c} ${NUM.format(n)}`; };
export const moneyList = (totals: Totals) => { const t = shownTotals(totals); return t.length ? t.map(([c, n]) => money(n, c)).join(' · ') : ''; };

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// A moment (ISO string, or a Date) for display; nothing shows as blank.
type Moment = string | Date | null | undefined;
export function when(iso: Moment, now = Date.now()) {
  if (!iso) return '';
  const d = new Date(iso);
  const mins = Math.floor((now - d.getTime()) / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins} min ago`;
  const today = new Date(now);
  if (d.toDateString() === today.toDateString()) return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return `${d.getDate()} ${MONTHS[d.getMonth()]}${d.getFullYear() === today.getFullYear() ? '' : ' ' + d.getFullYear()}`;
}
export function dateLong(iso: Moment) {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}
export function dateTimeLong(iso: Moment) {
  if (!iso) return '';
  const d = new Date(iso);
  return `${dateLong(iso)} · ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
// A calendar day (YYYY-MM-DD) as written, with no time-zone shift.
export function day(ymd: string | null | undefined) {
  if (!ymd) return '';
  const [y, m, d] = ymd.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}
export const dayShort = (ymd: string | null | undefined) => (ymd ? day(ymd).replace(/ \d{4}$/, '') : '');
export const etaLabel = (it: Pick<Item, 'eta'>) => (it.eta ? `ETA ${dayShort(it.eta)}` : 'No ETA');
export const dateRange = (it: Pick<Item, 'startDate' | 'finishDate'>) =>
  (it.startDate && it.finishDate ? `${dayShort(it.startDate)} → ${dayShort(it.finishDate)}`
    : it.startDate ? `From ${dayShort(it.startDate)}` : it.finishDate ? `To ${dayShort(it.finishDate)}` : 'No dates set');
