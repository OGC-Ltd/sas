// Live ocean tracking from ShipsGo (https://api.shipsgo.com/docs/v2/). The team starts it per
// shipment, by its B/L number and/or container number: that registers the shipment with
// ShipsGo, which costs one credit (asking again for one already registered is free and
// answers 409 with the same shipment). Reading a shipment back is free, so every voyage
// still under way is asked again every few hours and the answer kept on the item, where
// the team, RAI and the public tracking page read it. The token is SHIPSGO_TOKEN; it goes
// only in the X-Shipsgo-User-Token header and is never logged.
import type { DatabaseSync } from 'node:sqlite';
import type { Voyage, VoyageEvent, VoyagePort } from '../shared/api.ts';

export const SHIPSGO_API = 'https://api.shipsgo.com/v2';
// How often a voyage still under way is asked again.
export const SG_EVERY_MS = 3 * 60 * 60 * 1000;
// How often to look for voyages that are due, and the gap between calls in one sweep
// (two calls a shipment; ShipsGo allows 100 a minute for the whole company).
const CHECK_MS = 10 * 60 * 1000;
const GAP_MS = 1500;
// A voyage whose cargo was discharged this long ago, or has left the port, is done.
const DONE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

// The carriers SAS works with, by the words in a shipping line's name, to the SCAC ShipsGo
// knows them by. A line not here is sent without one: ShipsGo then reads the carrier from
// the container number's prefix.
const CARRIERS: [RegExp, string][] = [
  [/\bmsc\b|mediterranean shipping/i, 'MSCU'], [/maersk/i, 'MAEU'], [/cma\s*cgm/i, 'CMDU'],
  [/ocean network express|\(one\)|^one\b/i, 'ONEY'], [/\bpil\b|pacific international/i, 'PCIU'],
  [/\besl\b|emirates (shipping )?line/i, 'ESPU'], [/\bsci\b|shipping corporation of india/i, 'SCIU'],
  [/\bzim\b/i, 'ZIMU'], [/hapag/i, 'HLCU'], [/cosco/i, 'COSU'], [/evergreen/i, 'EGLV'], [/\boocl\b/i, 'OOLU']
];
export const carrierOf = (line: string) => CARRIERS.find(([re]) => re.test(line))?.[1] ?? null;

export class ShipsGoError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type Json = Record<string, any>;
const ERRORS: Record<number, string> = {
  401: 'ShipsGo refused the API token. Check SHIPSGO_TOKEN on the server.',
  402: 'The ShipsGo account has no credits left. Top it up on shipsgo.com, then try again.',
  403: 'The ShipsGo user behind the token may not do this. Check its role under Sub Accounts on shipsgo.com.',
  404: 'ShipsGo no longer has this shipment.',
  429: 'ShipsGo is busy. Try again in a minute.'
};
const failure = (status: number, body: Json) => {
  const said = typeof body?.message === 'string' && body.message ? body.message : '';
  if (ERRORS[status]) return new ShipsGoError(status, ERRORS[status]);
  if (status === 422) return new ShipsGoError(status, `ShipsGo did not accept the numbers${said ? `: ${said}` : ''}. Check the B/L and container number.`);
  return new ShipsGoError(status, `ShipsGo could not answer (${status}${said ? `, ${said}` : ''}). Try again later.`);
};

async function call(token: string, path: string, get: typeof fetch, body?: Json) {
  let res: Response;
  try {
    res = await get(`${SHIPSGO_API}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'X-Shipsgo-User-Token': token, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000)
    });
  } catch {
    throw new ShipsGoError(0, 'Could not reach ShipsGo. Try again in a few minutes.');
  }
  const json = await res.json().catch(() => ({})) as Json;
  return { status: res.status, body: json };
}

// Registers a shipment for tracking and returns ShipsGo's id for it. One credit, unless
// ShipsGo already has it (409), when it returns that one's id at no cost.
export async function startTracking(token: string, o: { reference: string; bl: string | null; container: string | null; carrier: string | null },
  get: typeof fetch = fetch): Promise<number> {
  const { status, body } = await call(token, '/ocean/shipments', get, {
    reference: o.reference, carrier: o.carrier, booking_number: o.bl, container_number: o.container
  });
  const id = Number(body?.shipment?.id);
  if ((status === 200 || status === 201 || status === 409) && Number.isInteger(id) && id > 0) return id;
  throw failure(status, body);
}

const EVENT_LABELS: Record<string, string> = {
  EMSH: 'Empty container released to shipper', GTIN: 'Gated in at the port', LOAD: 'Loaded on the vessel', DEPA: 'Vessel departed',
  ARRV: 'Vessel arrived', DISC: 'Discharged from the vessel', GTOT: 'Gated out of the port', EMRT: 'Empty container returned'
};
const placeOf = (loc: Json | null | undefined) => (loc ? [loc.name, loc.country?.name].filter((x) => typeof x === 'string' && x).join(', ') : '');
const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
const port = (loc: Json | null | undefined, date: unknown, actual: boolean): VoyagePort | null =>
  (loc && typeof loc.name === 'string' ? { name: loc.name, country: str(loc.country?.name), date: str(date), actual } : null);
const coords = (v: unknown): [number, number] | null =>
  (Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === 'number' && Number.isFinite(n)) ? [v[0], v[1]] : null);

// A ShipsGo shipment (and its GeoJSON route, when there is one) as the voyage SAS shows.
export function voyageOf(s: Json, geo: Json | null, checkedAt = new Date().toISOString()): Voyage {
  const route = s.route || {};
  const containers: Json[] = Array.isArray(s.containers) ? s.containers : [];
  const moves: Json[] = (Array.isArray(containers[0]?.movements) ? containers[0].movements : [])
    .filter((m: Json) => typeof m?.event === 'string' && typeof m?.timestamp === 'string')
    .sort((a: Json, b: Json) => String(a.timestamp).localeCompare(String(b.timestamp)));
  const done = (ev: string) => moves.some((m) => m.event === ev && m.status === 'ACT');
  const pol = route.port_of_loading || {};
  const pod = route.port_of_discharge || {};
  const discharged = done('DISC');
  const events: VoyageEvent[] = moves.map((m) => ({
    event: m.event, label: EVENT_LABELS[m.event] || m.event, actual: m.status === 'ACT',
    place: placeOf(m.location), vessel: str(m.vessel?.name), at: m.timestamp
  }));
  // The segment the ship is on now, from the route; else the last vessel the cargo was on.
  const lines: Json[] = Array.isArray(geo?.features) ? geo!.features.filter((f: Json) => f?.geometry?.type === 'LineString') : [];
  const now = lines.find((f) => f.properties?.status === 'CURRENT')?.properties;
  const onBoard = [...moves].reverse().find((m) => m.status === 'ACT' && m.vessel?.name) || moves.find((m) => m.vessel?.name);
  const vesselName = str(now?.vessel?.name) ?? str(onBoard?.vessel?.name);
  const imo = Number(now?.vessel?.imo ?? onBoard?.vessel?.imo);
  return {
    status: str(s.status) ?? 'NEW',
    carrier: str(s.carrier?.name),
    from: port(pol.location, pol.date_of_loading, done('LOAD')),
    to: port(pod.location, discharged ? pod.date_of_discharge : pod.date_of_discharge_predicted ?? pod.date_of_discharge, discharged),
    vessel: vesselName ? { name: vesselName, imo: Number.isInteger(imo) && imo > 0 ? imo : null } : null,
    voyageNo: str(now?.voyage) ?? str(onBoard?.voyage),
    position: discharged ? null : coords(now?.current?.coordinates),
    transshipments: Number.isInteger(route.ts_count) ? route.ts_count : 0,
    progress: Number.isFinite(route.transit_percentage) ? Math.max(0, Math.min(100, route.transit_percentage)) : null,
    containers: containers.filter((c) => typeof c?.number === 'string').map((c) => ({ number: c.number, status: str(c.status) ?? 'UNKNOWN' })),
    events,
    checkedAt
  };
}

// The voyage of one registered shipment. The route (with the ship's position) is a second,
// optional call: without it the voyage still has its ports, dates and events.
export async function fetchVoyage(token: string, id: number, get: typeof fetch = fetch): Promise<Voyage> {
  const d = await call(token, `/ocean/shipments/${id}`, get);
  if (d.status !== 200 || !d.body?.shipment) throw failure(d.status, d.body);
  let geo: Json | null = null;
  try {
    const g = await call(token, `/ocean/shipments/${id}/geojson`, get);
    if (g.status === 200) geo = g.body?.geojson ?? null;
  } catch { /* no route: the voyage without a position */ }
  return voyageOf(d.body.shipment, geo);
}

// Asks ShipsGo for one item's voyage and keeps the answer, or the error with the voyage
// it had. Returns whether a new voyage was saved.
export async function refreshVoyage(db: DatabaseSync, token: string, itemId: number, sgId: number, get: typeof fetch = fetch) {
  const at = new Date().toISOString();
  try {
    const v = await fetchVoyage(token, sgId, get);
    db.prepare('UPDATE items SET sg_voyage = ?, sg_checked_at = ?, sg_error = NULL WHERE id = ? AND sg_id = ?').run(JSON.stringify(v), at, itemId, sgId);
    return true;
  } catch (e) {
    const msg = e instanceof ShipsGoError ? e.message : 'Live tracking failed. Try again later.';
    if (!(e instanceof ShipsGoError)) console.error('ShipsGo refresh failed:', e instanceof Error ? e.name : 'error');
    db.prepare('UPDATE items SET sg_checked_at = ?, sg_error = ? WHERE id = ? AND sg_id = ?').run(at, msg, itemId, sgId);
    return false;
  }
}

// Done: discharged a week ago, or every container has left the port.
export function voyageDone(json: string | null, now = Date.now()) {
  if (!json) return false;
  const v = JSON.parse(json) as Voyage;
  if (v.containers.length && v.containers.every((c) => c.status === 'GATE_OUT' || c.status === 'EMPTY_RETURN')) return true;
  return !!(v.to?.actual && v.to.date && now - Date.parse(v.to.date) > DONE_AFTER_MS);
}

// Every ten minutes, asks again for each voyage under way that was last asked three hours
// ago or more, one at a time. onSaved hears the project of each voyage that changed.
export function startShipsGo(db: DatabaseSync, token: string, get: typeof fetch = fetch, onSaved: (projectId: number) => void = () => {}) {
  if (!token) return null;
  let busy = false;
  const sweep = async () => {
    if (busy) return;
    busy = true;
    try {
      const before = new Date(Date.now() - SG_EVERY_MS).toISOString();
      const due = db.prepare(`SELECT id, project_id, sg_id, sg_voyage FROM items WHERE sg_id IS NOT NULL AND deleted_at IS NULL
                              AND (sg_checked_at IS NULL OR sg_checked_at < ?) ORDER BY sg_checked_at`).all(before) as
        { id: number; project_id: number; sg_id: number; sg_voyage: string | null }[];
      for (const it of due) {
        if (voyageDone(it.sg_voyage)) continue;
        if (await refreshVoyage(db, token, it.id, it.sg_id, get)) onSaved(it.project_id);
        await new Promise((r) => setTimeout(r, GAP_MS));
      }
    } catch (e) {
      console.error('ShipsGo sweep failed:', e instanceof Error ? e.name : 'error');
    } finally {
      busy = false;
    }
  };
  void sweep();
  const timer = setInterval(() => { void sweep(); }, CHECK_MS);
  timer.unref();
  return timer;
}
