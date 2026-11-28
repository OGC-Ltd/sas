import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { useReview, useSession, useLiveUpdates, sessionKey, isSignedOut } from './api';
import { Loading, LoadFailed } from './ui';
import { Gate } from './Gate';
import Client from './Client';
import Admin from './Admin';
import { TrackPage, trackPath } from './Track';
import { trackRef } from '../../shared/track';
import { APP_ENTRY, cameFromApp } from './nav';
import './styles/main.scss';
import type { Session } from '../../shared/api';

// Everyone signs in at the main address, on a Client or SAS team tab. /client and
// /signin open on that tab; /c/<token> is a client's full link from older shares.
const SIGNIN = '/signin';
const CLIENT = '/client';
// The tab this browser last signed in on, so a signed-out page opens on it.
const WHO = 'sas:who';
const remember = (who: 'client' | 'team') => { try { localStorage.setItem(WHO, who); } catch { /* storage off */ } };
const lastWho = () => { try { return localStorage.getItem(WHO) === 'team' ? 'team' : 'client'; } catch { return 'client'; } };
const go = (path: string) => { if (window.location.pathname !== path) window.history.replaceState(null, '', path); };
function linkToken(pathname: string) {
  const m = /^\/c\/([A-Za-z0-9]{8,64})\/?$/.exec(pathname);
  return m ? m[1] : null;
}
// /t/SAS-XXXXX-XXXXX: a shipment's public tracking page, open without signing in. Also
// /t/<consignment, B/L or container number>, which the server looks up. /t alone is the
// page with an empty tracking box (the Track button in the header opens it): ''.
function trackCodeOf(pathname: string) {
  if (/^\/t\/?$/.test(pathname)) return '';
  const m = /^\/t\/([^/]+)\/?$/.exec(pathname);
  if (!m) return null;
  try {
    return trackRef(decodeURIComponent(m[1]));
  } catch {
    return null;
  }
}

function Review() {
  const q = useReview();
  useLiveUpdates();
  if (q.isPending || (q.isError && isSignedOut(q.error))) return <Loading />;
  if (q.isError && !q.data) return <LoadFailed error={q.error} onRetry={() => q.refetch()} />;
  return q.data.role === 'admin' ? <Admin data={q.data} /> : <Client data={q.data} />;
}

// Public tracking comes before any sign-in. Moving between it and the main page is a real
// history entry, so Back returns to where the visitor was.
function Root() {
  const [path, setPath] = useState(() => window.location.pathname);
  useEffect(() => {
    const back = () => setPath(window.location.pathname);
    window.addEventListener('popstate', back);
    return () => window.removeEventListener('popstate', back);
  }, []);
  const nav = (to: string) => {
    if (window.location.pathname !== to) window.history.pushState(APP_ENTRY, '', to);
    window.scrollTo(0, 0);
    setPath(to);
  };
  const track = (code: string) => nav(trackPath(code));
  const code = trackCodeOf(path);
  // Back steps back within the app; opened straight from a link, it goes to the main page.
  const back = () => (cameFromApp() ? window.history.back() : nav('/'));
  if (code !== null) return <TrackPage code={code || null} onTrack={track} onHome={() => nav('/')} onBack={back} />;
  return <App key={path} onTrack={track} />;
}

function App({ onTrack }: { onTrack: (code: string) => void }) {
  const qc = useQueryClient();
  const [token] = useState(() => {
    const t = linkToken(window.location.pathname);
    if (!t && ![SIGNIN, CLIENT, '/'].includes(window.location.pathname)) go('/');
    return t;
  });
  const session = useSession();
  if (session.isPending) return <Loading />;
  if (session.isError) return <LoadFailed error={session.error} onRetry={() => session.refetch()} />;

  const s = session.data;
  // Signed in for a different client link than the one opened: ask for this link's code.
  const otherLink = token && s.role === 'client' && s.link?.token !== token;
  if (!s.role || otherLink) {
    const path = window.location.pathname;
    const tab = token || path === CLIENT ? 'client' : path === SIGNIN ? 'team' : lastWho();
    return <Gate key={tab} token={token} tab={tab} notice={s.role ? null : s.ended} onTrack={onTrack}
      onEnter={(next: Session) => qc.setQueryData<Session>(sessionKey, next)} />;
  }
  remember(s.role === 'client' ? 'client' : 'team');
  if (!token || s.role === 'admin') go('/');
  return <Review />;
}

const qc = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: true, staleTime: 5000 } } });

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={qc}>
      <Root />
    </QueryClientProvider>
  </StrictMode>
);
