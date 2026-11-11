import { useEffect, useRef, useState } from 'react';
import { useSession } from './api';
import { dateLong } from './model';
import { Icon } from './ui';
import { ActivityList } from './Activity';
import type { FormEvent } from 'react';
import type { Action } from './api';
import type { ActivityEntry, TeamMember } from '../../shared/api';

const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

// Who can sign in to the team view. Each person signs in with their own email and a
// code emailed to it, so adding or removing someone never touches anyone else.
interface TeamProps {
  team: TeamMember[];
  activity?: ActivityEntry[];
  // Whether this server can send email.
  canSend: boolean;
  act: Action;
  onClose: () => void;
}

export function Team({ team, activity = [], canSend, act, onClose }: TeamProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const me = useSession().data?.email || null;
  // Starts empty and clears after each add.
  const [email, setEmail] = useState('');
  const [tried, setTried] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [tab, setTab] = useState<'people' | 'activity'>('people');
  // showModal moves focus to the first button; put it in the address field instead.
  useEffect(() => { ref.current?.showModal(); ref.current?.querySelector('input')?.focus(); }, []);

  const value = email.trim().toLowerCase();
  const invalid = !value ? 'Enter the email address to add.' : !EMAIL.test(value) ? `Check ${value}.` : null;
  const add = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    setNote(null);
    if (invalid || act.isPending) return;
    act.mutate({ path: '/team', body: { email: value } }, {
      onSuccess: (snap) => {
        const a = snap.added!;
        setEmail('');
        setTried(false);
        setError(null);
        setNote(a.invited ? `${a.email} added. They’ve been emailed how to sign in.` : `${a.email} added. Tell them to sign in at this site with that email.`);
      },
      onError: (err) => setError(err.message)
    });
  };
  const remove = (m: TeamMember) => {
    setNote(null);
    act.mutate({ path: '/team/remove', body: { email: m.email } }, {
      onSuccess: () => { setConfirm(null); setNote(`${m.email} removed and signed out.`); },
      onError: (err) => { setConfirm(null); setError(err.message); }
    });
  };

  return (
    <dialog ref={ref} className="dialog sheet team-sheet" onClose={onClose} aria-labelledby="team-title">
      <div className="sheet-form">
      <header className="sheet-head">
        <div style={{ minWidth: 0 }}>
          <h2 id="team-title" className="sheet-title">Team</h2>
          <p className="sheet-sub">Everyone signs in with their own email, so every change is recorded against the person who made it.</p>
        </div>
        <button type="button" className="icon-btn" onClick={() => ref.current?.close()} aria-label="Close">{Icon.close(18)}</button>
      </header>
      <div className="team-tabs" role="tablist" aria-label="Team">
        <button type="button" role="tab" className="tab" aria-selected={tab === 'people'} onClick={() => setTab('people')}>People <span className="count num">{team.length}</span></button>
        <button type="button" role="tab" className="tab" aria-selected={tab === 'activity'} onClick={() => setTab('activity')}>Activity</button>
      </div>

      {tab === 'activity' ? (
        <div className="sheet-body" role="tabpanel" aria-label="Activity">
          <p className="small muted">Every change the team makes, newest first, with who made it. Only the SAS team sees this.</p>
          <ActivityList entries={activity} me={me} showItem initial={25} empty="No changes recorded yet. Changes are recorded from now on." />
        </div>
      ) : (
      <div className="sheet-body" role="tabpanel" aria-label="People">
        <form className="team-add" onSubmit={add} noValidate>
          <label className="label" htmlFor="team-email">Add a colleague</label>
          <div className="team-add-row">
            <input id="team-email" type="email" className="field" value={email} autoComplete="off" placeholder="name@company.com"
              aria-invalid={tried && !!invalid} aria-describedby="team-email-msg"
              onChange={(e) => { setEmail(e.target.value); setError(null); setNote(null); }} />
            <button type="submit" className="btn btn-p" disabled={act.isPending} aria-busy={act.isPending}>{Icon.plus()}Add</button>
          </div>
          {tried && invalid
            ? <p id="team-email-msg" role="alert" className="field-err">{invalid}</p>
            : error
              ? <p id="team-email-msg" role="alert" className="field-err">{error}</p>
              : note
                ? <p id="team-email-msg" role="status" className="team-note">{Icon.check(14)}{note}</p>
                : <p id="team-email-msg" className="small muted">{canSend ? 'They’ll get an email saying they’ve been added.' : 'Email is not set up on this server, so nobody can sign in with email yet.'}</p>}
        </form>

        <div>
          <p className="label">{team.length === 1 ? '1 person' : `${team.length} people`}</p>
          {team.length === 0 ? (
            <p className="small muted team-empty">Nobody yet. Add yourself first, then sign in with your email next time.</p>
          ) : (
            <ul className="team-list">
              {team.map((m) => (
                <li key={m.email} className="team-row">
                  <div className="team-who">
                    <span className="team-email">{m.email}{m.email === me && <span className="team-you">You</span>}</span>
                    <span className="small muted">Added {dateLong(m.addedAt)}{m.addedBy && m.addedBy !== 'setup' ? ` by ${m.addedBy}` : ''}</span>
                  </div>
                  <label className="mail-toggle" title="Emails when free days run out or a finish date is close">
                    <input type="checkbox" checked={m.notify} disabled={act.isPending}
                      onChange={() => act.mutate({ path: '/team/notify', body: { email: m.email, on: !m.notify } }, {
                        onSuccess: () => { setError(null); setNote(m.notify ? `${m.email} will no longer get alert emails.` : `${m.email} will get alert emails.`); }
                      })} />
                    Alerts
                  </label>
                  {m.email === me ? null : confirm === m.email ? (
                    <span className="team-confirm">
                      <button type="button" className="btn btn-s" onClick={() => setConfirm(null)}>Keep</button>
                      <button type="button" className="btn btn-danger" onClick={() => remove(m)} disabled={act.isPending}>Remove</button>
                    </span>
                  ) : (
                    <button type="button" className="file-act" onClick={() => { setConfirm(m.email); setError(null); }} aria-label={`Remove ${m.email}`} title="Remove">{Icon.trash()}</button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {!me && team.length > 0 && <p className="small muted team-backup">You’re signed in with the backup code. Add your own email so you can sign in with it next time.</p>}
        </div>
      </div>
      )}

      <footer className="sheet-foot">
        <button type="button" className="btn btn-p" onClick={() => ref.current?.close()}>Done</button>
      </footer>
      </div>
    </dialog>
  );
}
