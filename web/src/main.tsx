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

// /client is where clients sign in: their code alone says whose link it is.
// /c/<token> is a client's full link (older shares); it asks for that link's code.
// /signin is the team's sign-in page. Signed-in views live at /.
const SIGNIN = '/signin';
const CLIENT = '/client';
// A browser a client signed in on goes back to /client when signed out, not the team page.
const WAS_CLIENT = 'sas:was-client';
const remember = (client: boolean) => {
  try { if (client) localStorage.setItem(WAS_CLIENT, '1'); else localStorage.removeItem(WAS_CLIENT); } catch { /* storage off */ }
};
const wasClient = () => { try { return localStorage.getItem(WAS_CLIENT) === '1'; } catch { return false; } };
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
    const client = !token && (window.location.pathname === CLIENT || (window.location.pathname !== SIGNIN && wasClient()));
    if (!token) go(client ? CLIENT : SIGNIN);
    return <Gate key={client ? 'client' : 'team'} token={token} client={client} notice={s.role ? null : s.ended}
      onEnter={(next: Session) => qc.setQueryData<Session>(sessionKey, next)} />;
  }
  remember(s.role === 'client');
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
