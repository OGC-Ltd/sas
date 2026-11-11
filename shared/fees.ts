// Demurrage and storage, worked out the same way on the server (for the free-days emails)
// and in the browser (for the dashboard and each shipment). SAS enters, by hand, the day a
// shipment entered each stage, the free days that stage allows, and the daily rate for
// demurrage and for storage. The rest is arithmetic:
//
//   days used  = days from entering the stage until it was left (or today), counting the
//                day it entered as day 1; the day it moves on belongs to the next stage
//   days over  = days used − free days, never below 0 (only stages with free days count)
//   demurrage  = all days over × the demurrage rate
//   storage    = all days over × the storage rate
import type { Rate, StageEntry } from './api.ts';

const DAY = 24 * 60 * 60 * 1000;
const at = (ymd: string) => Date.parse(`${ymd}T00:00:00Z`);
export const daysFrom = (from: string, to: string) => Math.round((at(to) - at(from)) / DAY);

export interface StageClock {
  stage: string;
  enteredOn: string | null;
  // The day the next stage began, or null while the shipment is still at this one.
  leftOn: string | null;
  // Null when the entry day is not known.
  daysUsed: number | null;
  freeDays: number | null;
  // Free days left (negative once over), when both are known.
  left: number | null;
  daysOver: number;
}

export interface Fees {
  clocks: StageClock[];
  daysOver: number;
  demurrage: Rate | null;
  storage: Rate | null;
}

// `log` holds the stages reached, in order, the last being where the shipment is now.
// `today` is a calendar day, YYYY-MM-DD, in Dar es Salaam.
export function stageClocks(log: StageEntry[], today: string): StageClock[] {
  return log.map((e, i) => {
    const next = log[i + 1];
    const leftOn = next ? next.enteredOn : null;
    const current = i === log.length - 1;
    let daysUsed: number | null = null;
    if (e.enteredOn) {
      if (current) daysUsed = Math.max(0, daysFrom(e.enteredOn, today) + 1);
      else if (leftOn) daysUsed = Math.max(0, daysFrom(e.enteredOn, leftOn));
    }
    const left = daysUsed !== null && e.freeDays !== null ? e.freeDays - daysUsed : null;
    return { stage: e.stage, enteredOn: e.enteredOn, leftOn, daysUsed, freeDays: e.freeDays, left, daysOver: left !== null && left < 0 ? -left : 0 };
  });
}

const cost = (days: number, rate: Rate | null): Rate | null => (rate ? { amount: Math.round(days * rate.amount * 100) / 100, currency: rate.currency } : null);

export function fees(it: { stageLog: StageEntry[]; demurrageRate: Rate | null; storageRate: Rate | null }, today: string): Fees {
  const clocks = stageClocks(it.stageLog, today);
  const daysOver = clocks.reduce((n, c) => n + c.daysOver, 0);
  return { clocks, daysOver, demurrage: cost(daysOver, it.demurrageRate), storage: cost(daysOver, it.storageRate) };
}

// Today in Dar es Salaam (UTC+3 all year), as YYYY-MM-DD.
export const darToday = (now = Date.now()) => new Date(now + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
