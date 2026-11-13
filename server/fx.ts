// Exchange rates from ExchangeRate-API (https://www.exchangerate-api.com), against the US
// dollar, for the currencies SAS deals in: USD, KES and TZS (the Tanzanian shilling, TSH).
// The rates are fetched once every two days and kept in the database, so a restart does not
// fetch again and a failed fetch leaves the last rates in place. The key is FX_KEY; it is
// part of the request path, so it is never logged.
import type { DatabaseSync } from 'node:sqlite';
import type { Fx } from '../shared/api.ts';

export const FX_BASE = 'USD';
export const FX_CODES = ['USD', 'KES', 'TZS'] as const;
export const FX_EVERY_MS = 2 * 24 * 60 * 60 * 1000;
// How often to look whether the rates are due, and to try again after a failure.
const CHECK_MS = 60 * 60 * 1000;

type FxRow = { base: string; rates: string; fetched_at: string; source_updated: string | null };

export function fxRates(db: DatabaseSync): Fx | null {
  const r = db.prepare('SELECT * FROM fx_rates WHERE base = ?').get(FX_BASE) as FxRow | undefined;
  return r ? { base: FX_BASE, rates: JSON.parse(r.rates), fetchedAt: r.fetched_at, sourceUpdatedAt: r.source_updated } : null;
}

const due = (db: DatabaseSync, now: number) => {
  const fx = fxRates(db);
  return !fx || now - Date.parse(fx.fetchedAt) >= FX_EVERY_MS;
};

// Fetches the rates and keeps them. Returns whether new rates were saved.
export async function refreshFx(db: DatabaseSync, key: string, get: typeof fetch = fetch): Promise<boolean> {
  if (!key) return false;
  let body: { result?: string; 'error-type'?: string; conversion_rates?: Record<string, number>; time_last_update_unix?: number };
  try {
    const res = await get(`https://v6.exchangerate-api.com/v6/${encodeURIComponent(key)}/latest/${FX_BASE}`, { signal: AbortSignal.timeout(15000) });
    body = await res.json() as typeof body;
  } catch (e) {
    console.error('Could not reach the exchange-rate service:', e instanceof Error ? e.name : 'error');
    return false;
  }
  const all = body.conversion_rates;
  if (body.result !== 'success' || !all) {
    console.error('The exchange-rate service refused the request:', body['error-type'] || 'unknown error');
    return false;
  }
  const rates: Record<string, number> = {};
  for (const c of FX_CODES) {
    const v = all[c];
    if (typeof v !== 'number' || !(v > 0)) {
      console.error('The exchange-rate service sent no rate for', c);
      return false;
    }
    rates[c] = v;
  }
  const source = body.time_last_update_unix ? new Date(body.time_last_update_unix * 1000).toISOString() : null;
  db.prepare(`INSERT INTO fx_rates (base, rates, fetched_at, source_updated) VALUES (?, ?, ?, ?)
              ON CONFLICT (base) DO UPDATE SET rates = excluded.rates, fetched_at = excluded.fetched_at, source_updated = excluded.source_updated`)
    .run(FX_BASE, JSON.stringify(rates), new Date().toISOString(), source);
  return true;
}

// Fetches now if the rates are missing or two days old, then looks again every hour.
export function startFx(db: DatabaseSync, key: string, get: typeof fetch = fetch, onSaved: () => void = () => {}) {
  if (!key) return null;
  let busy = false;
  const check = async () => {
    if (busy || !due(db, Date.now())) return;
    busy = true;
    try {
      if (await refreshFx(db, key, get)) onSaved();
    } finally {
      busy = false;
    }
  };
  void check();
  const timer = setInterval(() => { void check(); }, CHECK_MS);
  timer.unref();
  return timer;
}
