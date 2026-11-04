// Derivations shared by the client and admin views. Both read the same snapshot.

export const STAGE_COLORS = [
  ['Complete', 'var(--st-complete)'],
  ['Testing', 'var(--st-testing)'],
  ['Ready to submit', 'var(--st-ready)'],
  ['In progress', 'var(--st-progress)'],
  ['Awaiting client', 'var(--st-awaiting)'],
  ['Client decided', 'var(--accent)']
];

export const avg = (items) => (items.length ? Math.round(items.reduce((a, i) => a + i.pct, 0) / items.length) : 0);
export const pad2 = (n) => String(n).padStart(2, '0');
export const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
export const isSubmitted = (it) => it.version > 0;

// Where an item sits on the "work status" bar: review state wins over work stage.
export function bucketOf(it) {
  if (it.status === 'awaiting') return 'Awaiting client';
  if (it.status === 'approved' || it.status === 'changes' || it.status === 'rejected') return 'Client decided';
  return ['Complete', 'Testing', 'Ready to submit'].includes(it.stage) ? it.stage : 'In progress';
}

export function overview(items, labels = {}) {
  const counts = {};
  for (const it of items) {
    const k = bucketOf(it);
    counts[k] = (counts[k] || 0) + 1;
  }
  const n = (k) => counts[k] || 0;
  const name = (k) => labels[k] || k;
  const total = items.length;
  const segs = STAGE_COLORS.filter(([k]) => counts[k]).map(([k, color]) => ({ key: k, label: name(k), count: counts[k], color }));
  return {
    total,
    pct: avg(items),
    segs,
    complete: n('Complete'),
    active: n('Testing') + n('Ready to submit') + n('In progress'),
    activeNote: `${n('Testing')} testing · ${n('Ready to submit')} ready · ${n('In progress')} in progress`,
    awaiting: n('Awaiting client'),
    awaitingLabel: name('Awaiting client')
  };
}

export function siteStats(items, sites) {
  return sites.map((site) => {
    const its = items.filter((i) => i.site === site);
    return { site, items: its, pct: avg(its), done: its.filter((i) => i.pct === 100).length, total: its.length };
  });
}

// Decisions that still stand (an undo leaves the row for audit but retracts it).
export const liveEvents = (it) => it.events.filter((e) => !e.undone);

export function latestChangeRequest(it) {
  const d = liveEvents(it).filter((e) => e.kind === 'decision' && e.version === it.version);
  const last = d[d.length - 1];
  // A change request or a rejection: both carry the client's reason.
  return last && last.decision !== 'approved' ? last : null;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function when(iso, now = Date.now()) {
  if (!iso) return '—';
  const d = new Date(iso);
  const mins = Math.floor((now - d.getTime()) / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins} min ago`;
  const today = new Date(now);
  if (d.toDateString() === today.toDateString()) return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return `${d.getDate()} ${MONTHS[d.getMonth()]}${d.getFullYear() === today.getFullYear() ? '' : ' ' + d.getFullYear()}`;
}
export function dateLong(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}
export function dateTimeLong(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return `${dateLong(iso)} · ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

// Logo shown on each site card. Group-wide work carries the RAI Group logo.
const SITE_LOGOS = {
  kasulu: '/kasulu-mark.png',
  kabras: '/kabras-mark.png',
  menengai: '/menengai-mark.png',
  sukari: '/sukari-mark.png',
  'group-wide': '/logo.png'
};
export const siteLogo = (site) => SITE_LOGOS[String(site).trim().toLowerCase()] || null;

// Progress bands for the site gauges: the fill colour steps from red to deep green as a site nears complete.
export const GAUGE_BANDS = [
  { min: 100, label: 'Complete', color: 'var(--gauge-100)' },
  { min: 75, label: '75–99%', color: 'var(--gauge-75)' },
  { min: 50, label: '50–74%', color: 'var(--gauge-50)' },
  { min: 25, label: '25–49%', color: 'var(--gauge-25)' },
  { min: 0, label: 'Under 25%', color: 'var(--gauge-0)' }
];
export const gaugeBand = (pct) => GAUGE_BANDS.find((b) => pct >= b.min) || GAUGE_BANDS[GAUGE_BANDS.length - 1];
