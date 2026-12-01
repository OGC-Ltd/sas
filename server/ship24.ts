// Live tracking from Ship24 (https://docs.ship24.com/), by direct lookup: the team asks for a
// shipment's results by its container number (or the B/L number when there is no container),
// and Ship24 answers from the carrier at once. Nothing is registered with Ship24 and nothing
// is asked in the background: each lookup is one call from the Ship24 per-call plan, made only
// when the team presses the button. The answer is kept on the item (sg_voyage, sg_checked_at,
// sg_error), where the team, RAI and the public tracking page read it. Of SAS's lines Ship24
// lists Maersk and ZIM; for any other line it tries to recognise the number itself. Ship24 has
// no vessel, route or position: the voyage it gives is the status, where it left from and is
// going, and the events. The key is SHIP24_API_KEY; it goes only in the Authorization header
// and is never logged.
import type { Voyage, VoyageEvent, VoyagePort } from '../shared/api.ts';

export const SHIP24_API = 'https://api.ship24.com/public/v1';

// The lines Ship24 lists, by the words in a shipping line's name, to its courier code. A line
// not here is sent without one, and Ship24 guesses the carrier from the number.
const COURIERS: [RegExp, string, string][] = [[/maersk/i, 'maersk', 'Maersk'], [/\bzim\b/i, 'zim', 'ZIM']];
export const courierOf = (line: string) => COURIERS.find(([re]) => re.test(line))?.[1] ?? null;
// For a number on no shipment there is no line: the container or B/L prefix names the carrier.
const PREFIXES: [RegExp, string][] = [[/^(MAEU|MSKU|MRKU|MRSU|MCPU|MSFU|MNBU|SUDU|SEAU)/, 'maersk'], [/^(ZIMU|ZCSU|ZIMLU)/, 'zim']];
export const courierOfNumber = (n: string) => PREFIXES.find(([re]) => re.test(n))?.[1] ?? null;
// What the public tracking box may send to Ship24: a container or B/L number, 8 to 20 letters
// and digits with at least one digit (refKey has already taken out spaces and dashes).
export const carrierNumber = (k: string) => /^[A-Z0-9]{8,20}$/.test(k) && /\d/.test(k);
const courierName = (code: string | null) => COURIERS.find(([, c]) => c === code)?.[2] ?? null;

export class Ship24Error extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type Json = Record<string, any>;
// Ship24 says what went wrong by code; the HTTP status alone is not enough.
const CODES: Record<string, [number, string]> = {
  quota_limit_reached: [402, 'The Ship24 plan has no lookups left this period. Upgrade or wait for it to renew on ship24.com, then try again.'],
  no_active_subscription: [402, 'The Ship24 account has no active per-call plan. Choose one on ship24.com, then try again.'],
  parcel_not_found: [404, 'The carrier has nothing for this number yet. Check the number, or try again later.'],
  request_conflict: [429, 'Ship24 is still working on this number. Try again in a minute.'],
  validation_error: [422, 'Ship24 did not accept the number. Check the container or B/L number.']
};
const failure = (status: number, body: Json) => {
  const err = Array.isArray(body?.errors) ? body.errors[0] : null;
  const known = err && typeof err.code === 'string' ? CODES[err.code] : undefined;
  if (known) return new Ship24Error(known[0], known[1]);
  if (status === 401) return new Ship24Error(401, 'Ship24 refused the API key. Check SHIP24_API_KEY on the server.');
  if (status === 429) return new Ship24Error(429, 'Ship24 is busy. Try again in a minute.');
  const said = err && typeof err.message === 'string' ? err.message : '';
  return new Ship24Error(status, `Ship24 could not answer (${status}${said ? `, ${said}` : ''}). Try again later.`);
};

// Ship24's milestones as the statuses the voyage view knows (web/src/Voyage.tsx).
const STATUS: Record<string, string> = {
  pending: 'NEW', info_received: 'BOOKED', in_transit: 'IN_TRANSIT', out_for_delivery: 'OUT_FOR_DELIVERY',
  available_for_pickup: 'ARRIVED', delivered: 'DELIVERED', failed_attempt: 'EXCEPTION', exception: 'EXCEPTION'
};
const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
const regions = new Intl.DisplayNames(['en'], { type: 'region' });
const countryOf = (code: unknown) => {
  if (typeof code !== 'string' || !/^[A-Z]{2}$/.test(code)) return null;
  try { return regions.of(code) ?? code; } catch { return code; }
};
// Carriers write events in capitals ("GATE IN EMPTY"); shown as a sentence.
const sentence = (s: string) => (s === s.toUpperCase() ? s.charAt(0) + s.slice(1).toLowerCase() : s);

// A Ship24 tracking (shipment, events, statistics) as the voyage SAS shows. courier is the
// code the lookup was sent with; line is the shipping line, named when Ship24 names no carrier.
export function voyageOf24(t: Json, line: string, courier: string | null = null, checkedAt = new Date().toISOString()): Voyage {
  const s = t.shipment || {};
  const stamps = t.statistics?.timestamps || {};
  // Ship24 lists the newest event first; the voyage keeps them oldest first.
  const raw: Json[] = (Array.isArray(t.events) ? t.events : []).filter((e: Json) => typeof e?.occurrenceDatetime === 'string');
  raw.sort((a, b) => String(a.occurrenceDatetime).slice(0, 19).localeCompare(String(b.occurrenceDatetime).slice(0, 19)) || (a.order ?? 0) - (b.order ?? 0));
  const events: VoyageEvent[] = raw.map((e) => ({
    event: str(e.statusCode) ?? str(e.statusMilestone) ?? 'event', label: sentence(str(e.status) ?? 'Update from the carrier'),
    actual: true, place: str(e.location) ?? '', vessel: null, at: e.occurrenceDatetime
  }));
  // Nothing from the carrier at all: the number is not known to it (yet).
  const status = !raw.length && !str(s.statusMilestone) ? 'UNTRACKED' : STATUS[str(s.statusMilestone) ?? 'pending'] ?? 'NEW';
  const delivered = str(stamps.deliveredDatetime);
  const first = raw.find((e) => str(e.location));
  const last = [...raw].reverse().find((e) => str(e.location));
  const fromCountry = countryOf(s.originCountryCode), toCountry = countryOf(s.destinationCountryCode);
  const end = (place: string | null, country: string | null, date: string | null, actual: boolean): VoyagePort | null =>
    (place || country ? { name: place ?? country!, country: place ? country : null, date, actual } : null);
  const leftAt = str(stamps.inTransitDatetime);
  return {
    status,
    carrier: courierName(str(raw.at(-1)?.courierCode) ?? courier) ?? line,
    from: end(str(first?.location), fromCountry, leftAt, !!leftAt),
    to: end(delivered ? str(last?.location) : null, toCountry, delivered ?? str(s.delivery?.estimatedDeliveryDate), !!delivered),
    vessel: null,
    voyageNo: null,
    position: null,
    transshipments: 0,
    progress: null,
    containers: [],
    events,
    checkedAt
  };
}

// Looks one number up with the carrier through Ship24, now: one call from the per-call plan.
export async function lookupShip24(key: string, o: { number: string; courier: string | null; line: string }, get: typeof fetch = fetch): Promise<Voyage> {
  let res: Response;
  try {
    res = await get(`${SHIP24_API}/tracking/search`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json', 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ trackingNumber: o.number, ...(o.courier ? { courierCode: [o.courier] } : {}) }),
      // Ship24 asks the carrier live; the first answer can take up to a minute.
      signal: AbortSignal.timeout(70000)
    });
  } catch {
    throw new Ship24Error(0, 'Could not reach Ship24. Try again in a few minutes.');
  }
  const body = await res.json().catch(() => ({})) as Json;
  const t = Array.isArray(body?.data?.trackings) ? body.data.trackings[0] : null;
  if ((res.status === 200 || res.status === 201) && t) return voyageOf24(t, o.line, o.courier);
  throw failure(res.status, body);
}
