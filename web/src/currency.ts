// The currency amounts are shown in, picked in the header. Amounts are kept as typed (TZS
// or USD); for display they are converted with the server's cached rates against USD
// (1 USD = rates[code]), so every total reads in one currency. Each viewer's pick is
// remembered in this browser. With no rates yet, amounts show as typed.
import { useSyncExternalStore } from 'react';
import type { Fx } from '../../shared/api';

export const DISPLAY_CURRENCIES = ['USD', 'KES', 'TZS'] as const;
const KEY = 'sas.currency';
type Totals = [string, number][];

const saved = () => {
  try {
    const v = localStorage.getItem(KEY);
    return v && (DISPLAY_CURRENCIES as readonly string[]).includes(v) ? v : 'USD';
  } catch {
    return 'USD';
  }
};
let code = saved();
let rates: Record<string, number> | null = null;
const subs = new Set<() => void>();
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

// The picked currency. The page calls it with the snapshot's rates, so they are current
// before anything below it renders.
export function useCurrency(fx: Fx | null | undefined) {
  rates = fx?.rates ?? null;
  return useSyncExternalStore(subscribe, () => code);
}
// The picked currency, for parts that only show amounts: they redraw when it changes.
export const useShownCurrency = () => useSyncExternalStore(subscribe, () => code);
export function setCurrency(c: string) {
  code = c;
  try { localStorage.setItem(KEY, c); } catch { /* private window: this visit only */ }
  for (const f of subs) f();
}

// One amount moved into another currency at the current rates; null without both rates.
export function convert(amount: number, from: string, to: string): number | null {
  if (from === to) return amount;
  const a = rates?.[from];
  const b = rates?.[to];
  if (!a || !b) return null;
  // Shillings converted are shown whole; cents of a converted shilling mean nothing.
  const v = (amount / a) * b;
  return to === 'USD' ? Math.round(v * 100) / 100 : Math.round(v);
}
// One amount in the picked currency; as typed when a rate is missing.
export function toShown(amount: number, from: string): [string, number] {
  const v = convert(amount, from, code);
  return v === null ? [from, amount] : [code, v];
}
// Amounts the server wrote into text, in notices and the history ("Demurrage USD 90 a day",
// "USD 50 a day → USD 60 a day"), shown in the picked currency like every other amount.
const NUM = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const AMOUNT = /\b(USD|TZS|KES) (\d[\d,]*(?:\.\d+)?)/g;
export const shownText = (text: string) => text.replace(AMOUNT, (whole, from: string, n: string) => {
  const v = Number(n.replace(/,/g, ''));
  if (!Number.isFinite(v)) return whole;
  const [c, x] = toShown(v, from);
  return `${c} ${NUM.format(x)}`;
});

// Totals per currency, converted and added up: one line when every rate is known.
export function shownTotals(t: Totals): Totals {
  const sum: Record<string, number> = {};
  for (const [c, n] of t) {
    const [to, v] = toShown(n, c);
    sum[to] = Math.round(((sum[to] || 0) + v) * 100) / 100;
  }
  return Object.entries(sum).filter(([, n]) => n > 0).sort(([a], [b]) => a.localeCompare(b));
}
