import { useState } from 'react';
import { dateTimeLong } from './model';
import type { ActivityEntry } from '../../shared/api';

// Who a change is shown against: "You" for the viewer's own changes.
export const whoLabel = (by: string | null | undefined, me: string | null) => (by && by === me ? 'You' : by === 'backup code' ? 'Backup code' : by || 'Unknown');

// A changed field as it reads. The log keeps a dash for an empty value: a field filled in
// reads "Field: after", one emptied "Field: before → removed".
const lineOf = (line: string) => line.replace(/^([^:]+): — → /, '$1: ').replace(/ → —$/, ' → removed').replace(/(^|: )—$/, '$1');

// The activity log, newest first: who, when, what, and each changed field on its own line.
// showItem names the shipment too (the project-wide log); a shipment's own history leaves it out.
interface ActivityListProps {
  entries: ActivityEntry[];
  // The viewer's email, so their own changes read "You".
  me: string | null;
  showItem?: boolean;
  initial?: number;
  empty?: string;
}

export function ActivityList({ entries, me, showItem = false, initial = 5, empty = 'No changes recorded yet.' }: ActivityListProps) {
  const [all, setAll] = useState(false);
  if (!entries.length) return <p className="small muted act-empty">{empty}</p>;
  const shown = all ? entries : entries.slice(0, initial);
  return (
    <>
      <ol className="act-list">
        {shown.map((e) => {
          const target = showItem && e.item ? e.item.title || null : null;
          return (
            <li key={e.id} className="act-row">
              <p className="act-head">
                <b className="act-who" title={e.by}>{whoLabel(e.by, me)}</b>{' '}
                <span className="act-what">{e.action.toLowerCase()}{target ? <> <span className="act-item">{target}</span></> : null}</span>
              </p>
              {e.detail && (
                <ul className="act-detail">
                  {e.detail.split('\n').map((line, i) => <li key={i}>{lineOf(line)}</li>)}
                </ul>
              )}
              <time className="act-time" dateTime={e.at}>{dateTimeLong(e.at)}</time>
            </li>
          );
        })}
      </ol>
      {entries.length > initial && (
        <button type="button" className="gate-link act-more" onClick={() => setAll((v) => !v)}>
          {all ? 'Show fewer' : `Show all ${entries.length}`}
        </button>
      )}
    </>
  );
}
