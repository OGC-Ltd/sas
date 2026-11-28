// Moving between the main page and public tracking without a reload. Each move is a real
// history entry marked as the app's own, so the tracking page's Back can step back to it
// (and knows to go to the main page instead when the link was opened directly).
export const APP_ENTRY = { app: true };
export const cameFromApp = () => !!(window.history.state as { app?: boolean } | null)?.app;

// From anywhere in the app: Root (main.tsx) hears the popstate and shows the new path.
export function appNav(to: string) {
  if (window.location.pathname !== to) window.history.pushState(APP_ENTRY, '', to);
  window.scrollTo(0, 0);
  window.dispatchEvent(new PopStateEvent('popstate'));
}
