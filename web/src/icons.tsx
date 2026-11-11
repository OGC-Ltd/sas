// The app's line icons, drawn at a size in px; colour follows the text.
import type { ReactNode, SVGProps } from 'react';

export const svg = (s: number, children: ReactNode, extra: SVGProps<SVGSVGElement> = {}) => (
  <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...extra}>{children}</svg>
);
export const Icon = {
  lock: (s = 14) => svg(s, <><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>, { strokeWidth: 2 }),
  check: (s = 16, color = 'currentColor') => svg(s, <path d="M5 12l5 5L20 7" />, { stroke: color, strokeWidth: 2, style: { flex: '0 0 auto', marginTop: 1 } }),
  close: (s = 20) => svg(s, <><path d="M6 6l12 12" /><path d="M18 6L6 18" /></>, { strokeWidth: 2 }),
  trash: (s = 16) => svg(s, <><path d="M4 7h16" /><path d="M10 11v6M14 11v6" /><path d="M5 7l1 14h12l1-14M9 7V4h6v3" /></>),
  chat: (s = 22) => svg(s, <path d="M20 12.5a7.5 7.5 0 0 1-11.1 6.6L4 20.5l1.4-4.6A7.5 7.5 0 1 1 20 12.5z" />, { strokeWidth: 1.9 }),
  send: (s = 18) => svg(s, <><path d="M5 12h13" /><path d="M12 5l7 7-7 7" /></>, { strokeWidth: 2 }),
  search: (s = 16) => svg(s, <><circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4.2-4.2" /></>, { strokeWidth: 2 }),
  plus: (s = 16) => svg(s, <><path d="M12 5v14" /><path d="M5 12h14" /></>, { strokeWidth: 2 }),
  link: (s = 16) => svg(s, <><path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1" /><path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1" /></>),
  logout: (s = 16) => svg(s, <><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3" /><path d="M10 16l-4-4 4-4" /><path d="M6 12h10" /></>),
  share: (s = 16) => svg(s, <><path d="M12 15V4" /><path d="M8 8l4-4 4 4" /><path d="M5 12v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" /></>),
  mail: (s = 16) => svg(s, <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 7l9 6 9-6" /></>),
  copy: (s = 16) => svg(s, <><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V6a2 2 0 0 1 2-2h9" /></>),
  swap: (s = 16) => svg(s, <><path d="M7 4L4 7l3 3" /><path d="M4 7h13" /><path d="M17 20l3-3-3-3" /><path d="M20 17H7" /></>),
  download: (s = 16) => svg(s, <><path d="M12 4v11" /><path d="M8 11l4 4 4-4" /><path d="M5 19h14" /></>),
  external: (s = 16) => svg(s, <><path d="M14 4h6v6" /><path d="M20 4l-9 9" /><path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4" /></>),
  eye: (s = 16) => svg(s, <><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>),
  attach: (s = 16) => svg(s, <path d="M20 11.5l-8.1 8.1a5 5 0 0 1-7.1-7.1l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8" />),
  ship: (s = 16) => svg(s, <><path d="M3 17l2 3h14l2-3" /><path d="M5 17v-5h14v5" /><path d="M8 12V7h8v5" /><path d="M12 4v3" /></>),
  chevronRight: (s = 16) => svg(s, <path d="M9 6l6 6-6 6" />, { stroke: 'var(--muted)', strokeWidth: 2 }),
  chevronDown: (s = 16) => svg(s, <path d="M6 9l6 6 6-6" />, { strokeWidth: 2 }),
  chevronLeft: (s = 20) => svg(s, <path d="M15 6l-6 6 6 6" />, { strokeWidth: 2 }),
  // The bell and its notices.
  bell: (s = 18) => svg(s, <><path d="M6 9a6 6 0 0 1 12 0c0 5 2 6.5 2 6.5H4S6 14 6 9z" /><path d="M10 19.5a2 2 0 0 0 4 0" /></>, { strokeWidth: 1.9 }),
  box: (s = 16) => svg(s, <><path d="M4 8l8-4 8 4v8l-8 4-8-4z" /><path d="M4 8l8 4 8-4" /><path d="M12 12v8" /></>),
  clock: (s = 16) => svg(s, <><circle cx="12" cy="12" r="8" /><path d="M12 8v4l2.5 2.5" /></>, { strokeWidth: 1.9 }),
  flag: (s = 16) => svg(s, <><path d="M6 21V4" /><path d="M6 4h11l-2 4 2 4H6" /></>),
  bellCheck: (s = 24) => svg(s, <><path d="M6 9a6 6 0 0 1 12 0c0 5 2 6.5 2 6.5H4S6 14 6 9z" /><path d="M10 19.5a2 2 0 0 0 4 0" /><path d="M9.5 10l2 2 3-3.5" /></>)
};
