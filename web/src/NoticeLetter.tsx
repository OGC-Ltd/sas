// The update a client reads when they open a notification: set like a short newsletter,
// with SAS's masthead, the consignment as the headline, what happened, and where the
// shipment stands now. "Open shipment" takes them to it in the page.
import { useEffect, useRef } from 'react';
import { Bar, Icon } from './ui';
import { dateLong, money, stageIndex, etaLabel } from './model';
import { darToday, fees } from '../../shared/fees';
import { whereNow } from '../../shared/where';
import type { Item, NoticeKind } from '../../shared/api';

export type Letter = { no: number; at?: string; kind?: NoticeKind; text?: string };

const KICKER: Record<NoticeKind, string> = {
  created: 'New shipment',
  stage: 'New stage',
  finalized: 'Finalised',
  due_soon: 'Due soon',
  free_days: 'Free days',
  change: 'Shipment updated',
  charges: 'Demurrage and storage'
};

interface NoticeLetterProps {
  letter: Letter;
  item: Item;
  stages: string[];
  onOpen: () => void;
  onClose: () => void;
}

export function NoticeLetter({ letter, item, stages, onOpen, onClose }: NoticeLetterProps) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    // The primary action takes focus, not the close button.
    d?.querySelector<HTMLButtonElement>('.letter-open')?.focus();
  }, [letter.no, letter.at]);
  const n = stageIndex(stages, item);
  const next = stages[n + 1];
  const f = fees(item, darToday());
  const kicker = letter.kind ? KICKER[letter.kind] : 'Shipment update';
  // Lines a notice writes run together ("Free days: … , …"); each starts its own paragraph.
  const lead = (letter.text || whereNow(item.title, stages, item.stage, item.location)).split('\n');
  return (
    <dialog ref={ref} className="dialog letter" aria-labelledby="letter-title" onClose={onClose}
      onClick={(e) => { if (e.target === e.currentTarget) ref.current?.close(); }}>
      <header className="letter-mast">
        <div className="letter-mark">
          <span className="letter-brand">SAS <b>Logistics</b></span>
          <span className="letter-issue">Shipment update for RAI</span>
        </div>
        {letter.at && <time className="letter-date" dateTime={letter.at}>{dateLong(letter.at)}</time>}
        <button type="button" className="icon-btn letter-x" onClick={() => ref.current?.close()} aria-label="Close update">{Icon.close(18)}</button>
      </header>

      <div className="letter-body">
        <p className="letter-kicker"><span className={`letter-tag letter-tag--${letter.kind || 'change'}`}>{kicker}</span><span className="letter-line">{item.site}</span></p>
        <h2 id="letter-title" className="letter-title">{item.title}</h2>
        <div className="letter-lead">{lead.map((p, i) => <p key={i}>{p}</p>)}</div>

        <section className="letter-sec" aria-labelledby="letter-now">
          <p id="letter-now" className="letter-sec-title">Where it is now</p>
          <div className="letter-progress-top">
            <span><b>Stage {n + 1}</b> of {stages.length}</span>
            <span className="letter-stage">{item.stage}</span>
          </div>
          <Bar pct={item.pct} />
          {next && <p className="letter-next">Next: {next}</p>}
        </section>

        {(item.info || item.location) && (
          <section className="letter-sec letter-quote" aria-label="Latest from SAS">
            <p className="letter-sec-title">Latest from SAS</p>
            {item.location && <p className="letter-where">{item.location}</p>}
            {item.info && <p>{item.info}</p>}
          </section>
        )}

        <dl className="letter-facts">
          <div><dt>Arrival</dt><dd>{etaLabel(item).replace(/^ETA /, '')}</dd></div>
          <div><dt>Finish date</dt><dd>{item.finishDate ? dateLong(item.finishDate) : 'Not set'}</dd></div>
          <div><dt>Shipping line</dt><dd>{item.site}</dd></div>
        </dl>

        {f.daysOver > 0 && (
          <section className="letter-sec letter-fees" aria-label="Past free days">
            <p className="letter-sec-title"><b className="num">{f.daysOver === 1 ? '1 day' : `${f.daysOver} days`}</b> past free days</p>
            <dl>
              {f.demurrage && <div><dt>Demurrage</dt><dd className="num">{money(f.demurrage.amount, f.demurrage.currency)}</dd></div>}
              {f.storage && <div><dt>Storage</dt><dd className="num">{money(f.storage.amount, f.storage.currency)}</dd></div>}
            </dl>
          </section>
        )}
      </div>

      <footer className="letter-foot">
        <button type="button" className="btn btn-p letter-open" onClick={() => { ref.current?.close(); onOpen(); }}>Open shipment</button>
        <button type="button" className="btn btn-s" onClick={() => ref.current?.close()}>Close</button>
      </footer>
    </dialog>
  );
}
