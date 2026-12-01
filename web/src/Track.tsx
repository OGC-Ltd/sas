import { useState } from 'react';
import type { FormEvent, MouseEvent } from 'react';
import { ApiError, useSession, useTracking } from './api';
import { PHASES, day, isOverdue } from './model';
import { Icon } from './ui';
import { VoyageView } from './Voyage';
import { formatTrack, showRef, trackPath, trackRef } from '../../shared/track';
import type { CarrierTracking, Tracking } from '../../shared/api';

// Public tracking. Anyone holding a shipment's tracking ID (SAS-XXXXX-XXXXX) sees where it
// is, with no sign-in: the form sits beside sign-in on the main page, and /t/<id> is the
// page it opens. Progress only; the server never sends charges, documents or the truck.

export { trackPath };

// The tracking box: beside sign-in, and across the top of the tracking page. It takes the
// tracking ID, or a consignment, B/L or container number for the server to look up.
export function TrackForm({ onTrack, idp, initial = '', autoFocus = false }:
  { onTrack: (code: string) => void; idp: string; initial?: string; autoFocus?: boolean }) {
  const [value, setValue] = useState(initial);
  const [err, setErr] = useState<string | null>(null);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const code = trackRef(value);
    if (!code) return setErr(value.trim() ? 'That is longer than any tracking ID or consignment number.' : 'Enter your tracking ID or consignment number.');
    onTrack(code);
  };
  return (
    <form className="trk-form" onSubmit={submit} noValidate role="search" aria-label="Track a shipment">
      <label className="trk-form-label" htmlFor={`${idp}-id`}>Tracking ID or consignment number</label>
      <div className="trk-form-row">
        <div className={err ? 'trk-field is-error' : 'trk-field'}>
          <input id={`${idp}-id`} value={value} onChange={(e) => { setValue(e.target.value.toUpperCase()); setErr(null); }}
            placeholder="SAS-XXXXX-XXXXX" autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={40}
            aria-invalid={!!err} aria-describedby={err ? `${idp}-err` : undefined} autoFocus={autoFocus}
            onFocus={(e) => e.currentTarget.select()} />
        </div>
        <button type="submit" className="btn trk-go">Track</button>
      </div>
      {err && <p id={`${idp}-err`} role="alert" className="trk-form-err">{err}</p>}
    </form>
  );
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad2 = (n: number) => String(n).padStart(2, '0');
const stamp = (iso: string) => {
  const d = new Date(iso);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};

// code is null on /t alone: the tracking box with nothing looked up yet.
export function TrackPage({ code, onTrack, onHome, onBack }:
  { code: string | null; onTrack: (code: string) => void; onHome: () => void; onBack: () => void }) {
  const q = useTracking(code);
  const signedIn = !!useSession().data?.role;
  const home = (e: MouseEvent) => { e.preventDefault(); onHome(); };
  const missing = q.error instanceof ApiError && q.error.status === 404;
  return (
    <div className="trk">
      <header className="trk-bar">
        <button type="button" className="trk-back" onClick={onBack}>{Icon.chevronLeft(16)}<span>Back</span></button>
        <a href="/" className="trk-brand" onClick={home}>
          <img src="/up.webp" alt="" aria-hidden="true" />
          <span>SAS <b>Logistics</b></span>
        </a>
        <span className="trk-bar-ctx">Shipment tracking</span>
        <a href="/" className="trk-signin" onClick={home}>{signedIn ? 'Your shipments' : 'Sign in'}</a>
      </header>

      {/* The tracking box stays on top, holding the ID on show, so another is one edit away. */}
      <div className="trk-search trk-dark">
        <div className="trk-search-in">
          <TrackForm idp="trk-top" onTrack={onTrack} initial={code ? showRef(code) : ''} key={code ?? ''} autoFocus={missing || !code} />
        </div>
      </div>

      <main className="trk-main" aria-busy={!!code && q.isPending}>
        {!code ? (
          <div className="trk-wrap">
            <section className="trk-problem trk-start" aria-labelledby="trk-start-h">
              <h1 id="trk-start-h">Track a shipment</h1>
              <p className="trk-problem-p">Enter its tracking ID, or its consignment, B/L or container number, in the box above.</p>
            </section>
          </div>
        ) : q.isPending ? <TrackSkeleton />
          : q.isError ? <div className="trk-wrap"><TrackProblem error={q.error} code={code} onRetry={() => q.refetch()} /></div>
            : 'kind' in q.data ? <CarrierResult t={q.data} /> : <Shipment t={q.data} />}
      </main>
    </div>
  );
}

// A container or B/L number on no SAS shipment: the carrier's own results, through Ship24.
function CarrierResult({ t }: { t: CarrierTracking }) {
  return (
    <>
      <section className="trk-board trk-dark" aria-labelledby="trk-title">
        <div className="trk-board-in">
          <div className="trk-board-main">
            <h1 id="trk-title" className="trk-consignment">{t.number}</h1>
            <p className="trk-now">
              <span className="trk-now-name">From the carrier</span>
              <span className="trk-now-n">Not on SAS Logistics' shipment list, so this is what {t.voyage.carrier || 'the carrier'} reports.</span>
            </p>
          </div>
        </div>
      </section>
      <div className="trk-wrap">
        <section className="trk-voyage trk-carrier" aria-labelledby="trk-voyage-h">
          <h2 id="trk-voyage-h">Where it is</h2>
          <VoyageView v={t.voyage} />
        </section>
      </div>
    </>
  );
}

// The navy board under the tracking box says where the shipment stands and when it is due;
// below it, two columns: the latest word and the details (kept in view), and the journey.
function Shipment({ t }: { t: Tracking }) {
  const at = Math.max(0, t.stages.indexOf(t.stage));
  const last = at === t.stages.length - 1;
  const overdue = isOverdue(t.stages, t);
  const phase = PHASES.find((p) => at >= p.from && at <= p.to) || PHASES[0];
  const began = new Map(t.log.map((e) => [e.stage, e.enteredOn]));
  return (
    <>
      <section className="trk-board trk-dark" aria-labelledby="trk-title">
        <div className="trk-board-in">
          <div className="trk-board-main">
            <div className="trk-head-top">
              <h1 id="trk-title" className="trk-consignment">{t.consignment}</h1>
              {overdue ? <span className="chip chip-overdue">Overdue</span> : <span className="chip trk-phase-chip" style={{ '--ph': phase.color }}>{phase.label}</span>}
            </div>
            <p className="trk-now">
              <span className="trk-now-name">{t.stage}</span>
              <span className="trk-now-n num">Stage {at + 1} of {t.stages.length}</span>
            </p>
          </div>
          <dl className="trk-due">
            <dt>{last ? 'Finished' : overdue ? 'Was due' : 'Due to finish'}</dt>
            <dd className={overdue ? 'num trk-late' : 'num'}>{t.finishDate ? day(t.finishDate) : <span className="trk-none">Not set</span>}</dd>
          </dl>
        </div>
        <Route stages={t.stages} at={at} />
      </section>

      <div className="trk-wrap">
        <div className="trk-cols">
          <section className="trk-head" aria-label="Shipment details">
            {t.status && (
              <figure className="trk-update">
                <figcaption>Latest update from SAS Logistics</figcaption>
                <blockquote><p>{t.status}</p></blockquote>
                <p className="trk-update-when">Updated {stamp(t.updatedAt)}</p>
              </figure>
            )}
            <dl className="trk-facts">
              <div><dt>Shipping line</dt><dd>{t.line}</dd></div>
              <div><dt>Cargo location</dt><dd>{t.location || <span className="trk-none">Not given yet</span>}</dd></div>
              <div><dt>Expected arrival</dt><dd className="num">{t.eta ? day(t.eta) : <span className="trk-none">Not set</span>}</dd></div>
            </dl>
          </section>

          <div className="trk-right">
          {t.voyage && (
            <section className="trk-voyage" aria-labelledby="trk-voyage-h">
              <h2 id="trk-voyage-h">The ship</h2>
              <VoyageView v={t.voyage} />
            </section>
          )}
          <section className="trk-journey" aria-labelledby="trk-journey-h">
            <div className="trk-journey-top">
              <h2 id="trk-journey-h">Journey</h2>
              {t.code && <span className="trk-code">{formatTrack(t.code)}</span>}
            </div>
            {/* A travel log: the day each stage began, on one line that takes each phase's colour as it is reached. */}
            <ol className="trk-phases">
              {PHASES.map((p) => {
                const state = at > p.to ? 'done' : at >= p.from ? 'now' : 'next';
                return (
                  <li key={p.key} className={`trk-phase is-${state}`} style={{ '--ph': p.color }}>
                    <h3 className="trk-phase-h">{p.label}</h3>
                    <ol className="trk-stages" start={p.from + 1}>
                      {t.stages.slice(p.from, p.to + 1).map((s, k) => {
                        const i = p.from + k;
                        const st = i < at ? 'done' : i === at ? 'now' : 'next';
                        const d = began.get(s);
                        return (
                          <li key={s} className={`trk-stage is-${st}`} aria-current={st === 'now' ? 'step' : undefined}>
                            <span className="trk-stage-day num">{d ? (st === 'now' ? `Since ${day(d)}` : day(d)) : st === 'now' ? 'Now' : ''}</span>
                            <span className="trk-mark" aria-hidden="true">{st === 'done' ? Icon.check(12) : i + 1}</span>
                            <span className="trk-stage-name">{s}<span className="sr-only">{st === 'done' ? ', done' : st === 'now' ? ', current stage' : ''}</span></span>
                          </li>
                        );
                      })}
                    </ol>
                  </li>
                );
              })}
            </ol>
          </section>
          </div>
        </div>
      </div>
    </>
  );
}

// The route: the fourteen stages as one strip in their four phase colours, the current one lit.
function Route({ stages, at }: { stages: string[]; at: number }) {
  return (
    <div className="trk-route" role="img" aria-label={`${at + 1} of ${stages.length} stages reached`}>
      {PHASES.map((p) => {
        const state = at > p.to ? 'done' : at >= p.from ? 'now' : 'next';
        return (
          <div key={p.key} className={`trk-route-ph is-${state}`} style={{ '--ph': p.color, flexGrow: p.to - p.from + 1 }}>
            <div className="trk-route-segs">
              {stages.slice(p.from, p.to + 1).map((s, k) => {
                const i = p.from + k;
                return <span key={s} className={i < at ? 'is-done' : i === at ? 'is-now' : 'is-next'} />;
              })}
            </div>
            <span className="trk-route-label">{p.label}</span>
          </div>
        );
      })}
    </div>
  );
}

function TrackSkeleton() {
  return (
    <div role="status" aria-label="Finding the shipment">
      <div className="trk-board trk-dark">
        <div className="trk-board-in">
          <div className="trk-board-main"><span className="sk sk-l" /><span className="sk sk-h" /></div>
        </div>
        <span className="sk sk-bar" />
      </div>
      <div className="trk-wrap">
        <div className="trk-cols">
          <div className="trk-skel">
            <span className="sk sk-l" />
            <span className="sk sk-block" />
            {[0, 1, 2].map((i) => <span key={i} className="sk sk-f" />)}
          </div>
          <div className="trk-skel">
            <span className="sk sk-l" />
            {Array.from({ length: 7 }, (_, i) => <span key={i} className="sk sk-row" />)}
          </div>
        </div>
      </div>
    </div>
  );
}

function TrackProblem({ error, code, onRetry }: { error: Error; code: string; onRetry: () => void }) {
  const status = error instanceof ApiError ? error.status : 0;
  const missing = status === 404;
  const paused = status === 429;
  // A container or B/L number SAS does not have was looked up with the carrier too.
  const asked = error instanceof ApiError && error.code === 'carrier_not_found';
  return (
    <section className="trk-problem" aria-labelledby="trk-problem-h">
      <h1 id="trk-problem-h">{missing ? (asked ? 'No shipment with that number' : 'No shipment with that ID') : paused ? 'Tracking is paused for now' : 'Could not reach the tracker'}</h1>
      <p className="trk-problem-p">
        {asked ? <>Nothing matches <span className="trk-code">{showRef(code)}</span>, and the carrier has no record of it either. Check the container or B/L number and correct it above.</>
          : missing ? <>Nothing matches <span className="trk-code">{showRef(code)}</span>. Check the tracking ID or consignment number and correct it above.</> : error.message}
      </p>
      {(status === 0 || status >= 500) && <button type="button" className="btn trk-go" onClick={onRetry}>Try again</button>}
    </section>
  );
}

// For the team: a shipment's tracking ID, to copy and send, and its public page to check.
export function TrackIdLine({ code }: { code: string }) {
  const [copied, setCopied] = useState<'id' | 'link' | 'failed' | null>(null);
  if (!code) return null;
  const id = formatTrack(code);
  const link = `${window.location.origin}${trackPath(code)}`;
  const copy = async (what: 'id' | 'link') => {
    try {
      await navigator.clipboard.writeText(what === 'id' ? id : link);
      setCopied(what);
    } catch {
      setCopied('failed');
    }
    window.setTimeout(() => setCopied(null), 1800);
  };
  return (
    <div className="trk-idline">
      <span className="trk-idline-label">Tracking ID</span>
      <span className="trk-code">{id}</span>
      <span className="trk-idline-acts">
        <button type="button" className="trk-idbtn" onClick={() => copy('id')} aria-label={`Copy tracking ID ${id}`}>{Icon.copy(14)}{copied === 'id' ? 'Copied' : 'Copy'}</button>
        <button type="button" className="trk-idbtn" onClick={() => copy('link')}>{Icon.link(14)}{copied === 'link' ? 'Copied' : 'Copy link'}</button>
        <a className="trk-idbtn" href={trackPath(code)} target="_blank" rel="noopener">{Icon.external(14)}Open<span className="sr-only"> the public tracking page (new tab)</span></a>
      </span>
      <span className="sr-only" role="status">{copied === 'failed' ? 'Could not copy. Select the ID and copy it instead.' : copied ? 'Copied' : ''}</span>
    </div>
  );
}
