import type { CSSProperties } from 'react';
import type { Voyage, VoyagePort } from '../../shared/api';
import { Icon } from './icons';

// The voyage from ShipsGo (server/shipsgo.ts): where the ship is, where it is going and
// when, and what has happened to the container. Shown to the team, to RAI and on the public
// tracking page. The ship's position is a marker on an OpenStreetMap map.

const STATUS: Record<string, string> = {
  NEW: 'Looking it up with the carrier', INPROGRESS: 'Looking it up with the carrier', BOOKED: 'Booked with the carrier',
  LOADED: 'Loaded, waiting to sail', SAILING: 'At sea', ARRIVED: 'Arrived at the port', DISCHARGED: 'Discharged at the port',
  UNTRACKED: 'The carrier has no data for it yet'
};
export const voyageStatus = (v: Voyage) => STATUS[v.status] || v.status;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// Port dates are the port's local day as the carrier gives it, so they are read as written.
const dayOf = (iso: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : iso;
};
const stamp = (iso: string) => {
  const d = new Date(iso);
  return `${d.getDate()} ${MONTHS[d.getMonth()]}, ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

// How much of the sea passage is behind the ship: none before it sails, all once it is in.
const passed = (v: Voyage) =>
  v.status === 'SAILING' ? (v.progress ?? 50) / 100 : v.status === 'ARRIVED' || v.status === 'DISCHARGED' ? 1 : 0;

// An OpenStreetMap view around the ship, with a marker on it.
function ShipMap({ position, vessel }: { position: [number, number]; vessel: string }) {
  const [lng, lat] = position;
  const c = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n)).toFixed(3);
  const bbox = [c(lng - 30, -180, 180), c(lat - 18, -85, 85), c(lng + 30, -180, 180), c(lat + 18, -85, 85)].join(',');
  const src = `https://www.openstreetmap.org/export/embed.html?bbox=${bbox}&layer=mapnik&marker=${lat.toFixed(4)},${lng.toFixed(4)}`;
  const big = `https://www.openstreetmap.org/?mlat=${lat.toFixed(4)}&mlon=${lng.toFixed(4)}#map=5/${lat.toFixed(4)}/${lng.toFixed(4)}`;
  return (
    <figure className="vy-map">
      <iframe title={`Map: where ${vessel} was last reported`} src={src} loading="lazy" referrerPolicy="no-referrer" />
      <figcaption>
        <span>Last reported position</span>
        <a href={big} target="_blank" rel="noopener noreferrer">Open the map<span className="sr-only"> (new tab)</span></a>
      </figcaption>
    </figure>
  );
}

// One end of the passage: the port set large, its country and day under it.
function Port({ p, side }: { p: VoyagePort; side: 'from' | 'to' }) {
  const when = side === 'from' ? (p.actual ? 'Loaded' : 'Loading') : (p.actual ? 'Discharged' : 'Expected');
  return (
    <div className={`vy-port is-${side}`}>
      <dt>{side === 'from' ? 'From' : 'To'}</dt>
      <dd className="vy-port-name">{p.name}</dd>
      {p.country && <dd className="vy-port-country">{p.country}</dd>}
      {p.date && <dd className="vy-port-when num">{when} {dayOf(p.date)}</dd>}
    </div>
  );
}

export function VoyageView({ v, events = true }: { v: Voyage; events?: boolean }) {
  const at = v.events.filter((e) => e.actual).at(-1);
  const p = passed(v);
  const sailing = v.status === 'SAILING';
  return (
    <div className="vy">
      <div className="vy-head">
        <p className="vy-status">{voyageStatus(v)}</p>
        {v.vessel && (
          <p className="vy-vessel">
            <span className="vy-vessel-name">{Icon.ship(16)}{v.vessel.name}</span>
            {v.voyageNo && <span className="vy-voy num">Voyage {v.voyageNo}</span>}
          </p>
        )}
      </div>

      {/* The passage: the two ports set large, the sea between them as a line with the ship on it. */}
      {(v.from || v.to) && (
        <div className="vy-passage">
          <dl className="vy-ports">
            {v.from && <Port p={v.from} side="from" />}
            {v.to && <Port p={v.to} side="to" />}
          </dl>
          <div className={`vy-line${sailing ? ' is-sailing' : ''}`} style={{ '--p': p } as CSSProperties} role="img"
            aria-label={sailing && v.progress !== null ? `${v.progress}% of the sea voyage done` : voyageStatus(v)}>
            <span className="vy-line-fill" />
            {sailing && <span className="vy-line-ship">{Icon.ship(14)}</span>}
          </div>
          {v.transshipments > 0 && <p className="vy-note">Changes ship {v.transshipments === 1 ? 'once' : `${v.transshipments} times`} on the way.</p>}
        </div>
      )}

      {v.position && <ShipMap position={v.position} vessel={v.vessel?.name || 'the ship'} />}

      {events && v.events.length > 0 && (
        <div className="vy-log-wrap">
          <h3 className="vy-log-h">Container events</h3>
          <ol className="vy-log">
            {[...v.events].reverse().map((e, i) => (
              <li key={i} className={e.actual ? 'is-done' : 'is-next'}>
                <span className="vy-ev-day num">{dayOf(e.at)}{!e.actual && <span className="vy-ev-est">Expected</span>}</span>
                <span className="vy-ev-what">{e.label}{e.place && <span className="vy-ev-place">{e.place}</span>}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
      <p className="vy-checked">
        {at ? `Last event: ${at.label.toLowerCase()}. ` : ''}Checked with {v.carrier || 'the carrier'} {stamp(v.checkedAt)}.
      </p>
    </div>
  );
}
