import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { useReview, useSession, useLiveUpdates, sessionKey, isSignedOut } from './api';
import { Loading, LoadFailed } from './ui';
import { Gate } from './Gate';
import Client from './Client';
import Admin from './Admin';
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

function Review() {
  const q = useReview();
  useLiveUpdates();
  if (q.isPending || (q.isError && isSignedOut(q.error))) return <Loading />;
  if (q.isError && !q.data) return <LoadFailed error={q.error} onRetry={() => q.refetch()} />;
  return q.data.role === 'admin' ? <Admin data={q.data} /> : <Client data={q.data} />;
}

function App() {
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
    return <Gate key={tab} token={token} tab={tab} notice={s.role ? null : s.ended}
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
      <App />
    </QueryClientProvider>
  </StrictMode>
);
