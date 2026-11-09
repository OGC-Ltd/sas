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

// /c/<token> is a client's link; it opens nothing until its code is entered.
// /signin is the sign-in page, where the admin code works. Signed-in views live at /.
const SIGNIN = '/signin';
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
    if (!t && ![SIGNIN, '/'].includes(window.location.pathname)) go('/');
    return t;
  });
  const session = useSession();
  if (session.isPending) return <Loading />;
  if (session.isError) return <LoadFailed error={session.error} onRetry={() => session.refetch()} />;

  const s = session.data;
  // Signed in for a different client link than the one opened: ask for this link's code.
  const otherLink = token && s.role === 'client' && s.link?.token !== token;
  if (!s.role || otherLink) {
    if (!token) go(SIGNIN);
    return <Gate token={token} notice={s.role ? null : s.ended} onEnter={(next: Session) => qc.setQueryData<Session>(sessionKey, next)} />;
  }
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
