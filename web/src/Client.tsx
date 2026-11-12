import { useEffect, useState } from 'react';
import { ChatDock } from './Chat';
import { NoticeBell, useOpenShipment } from './Notifications';
import { useMarkRead } from './api';
import { plural, lineStats, dateLong, dateTimeLong, PHASES, phaseOf, isOverdue, moneyList, stepLabel, dateRange, etaLabel, DOC_KINDS, docKindOf } from './model';
import type { ReactNode } from 'react';
import type { FileInfo, Item, Snapshot } from '../../shared/api';
import type { PhaseKey } from './model';
import type { Toast } from './ui';
import { whereNow } from '../../shared/where';
import { Header, Footer, LogoutButton, Overview, Bar, SiteFilterPill, ShipmentRow, FileList, FileViewer, Icon, Brand, useSiteFilter, useCollapsed, GroupHead, FoldAll, useToast, useMedia, PhaseTag, StageTimeline, ChargesTable, FeesTable, ShipmentFacts, Empty, useStageFilter, useCostFilter } from './ui';

// RAI's view: read-only. Shipments by shipping line, the stage each one is at, its dates,
// the taxes and charges due, and SAS's documents. Questions go to SAS in Messages.
export default function Client({ data }: { data: Snapshot }) {
  const phone = useMedia('(max-width: 720px)');
  return phone ? <ClientPhone data={data} /> : <ClientDesktop data={data} />;
}

// A phase tab: every shipment, one phase, or the overdue ones.
type Tab = 'all' | PhaseKey | 'overdue';

function usePhaseTabs(data: Snapshot) {
  const [tab, setTabRaw] = useState<Tab>('all');
  const stages = data.stages;
  const stage = useStageFilter(() => setTabRaw('all'));
  const cost = useCostFilter();
  const setTab = (k: Tab) => { setTabRaw(k); stage.clear(); };
  const match = (i: Item) => stage.match(i) && cost.match(i) && (tab === 'all' || (tab === 'overdue' ? isOverdue(stages, i) : phaseOf(stages, i).key === tab));
  const count = (k: Tab) => data.items.filter((i) => k === 'all' || (k === 'overdue' ? isOverdue(stages, i) : phaseOf(stages, i).key === k)).length;
  const all: [Tab, string][] = [['all', 'All shipments'], ...PHASES.map((p): [Tab, string] => [p.key, p.label]), ['overdue', 'Overdue']];
  const tabs = all.filter(([k]) => k !== 'overdue' || count(k) > 0);
  return { tab: stage.stage ? null : tab, setTab, match, count, tabs, stage, cost };
}

function ClientDesktop({ data }: { data: Snapshot }) {
  const [toastNode, toast] = useToast();
  const stages = data.stages;
  const t = usePhaseTabs(data);
  const filter = useSiteFilter(data.sites);
  const collapsed = useCollapsed(data.sites);
  useEffect(() => { if (!filter.all) collapsed.expand(filter.sel); }, [filter.label]); // eslint-disable-line react-hooks/exhaustive-deps
  const [sel, setSel] = useState(data.items[0]?.no);
  const [panel, setPanel] = useState(false);
  const item = data.items.find((i) => i.no === sel) || data.items[0];
  const pick = (no: number) => { setSel(no); setPanel(true); };
  // A notice opens its shipment.
  useOpenShipment(pick);
  const groups = lineStats(data.items, data.sites)
    .map((g) => ({ ...g, shown: g.items.filter((i) => t.match(i) && filter.match(i.site)) }))
    .filter((g) => g.shown.length > 0);

  return (
    <div className="page">
      <Header role="RAI" crumb={`Today · ${dateLong(new Date())}`} />
      <main className="wrap">
        <section className="hero hero-decide">
          <div className="decide-head">
            <div className="eyebrow">Shipment tracker · by SAS Logistics</div>
            <h1 className="decide-title">Your shipments</h1>
          </div>
          <img className="hero-mascot" src="/up.webp" alt="" aria-hidden="true" />
        </section>

        <Overview items={data.items} stages={stages} sites={data.sites} filter={filter} stageFilter={t.stage} costFilter={t.cost} />

        <div className="tabbar">
          <div className="tabs" role="tablist" aria-label="Filter by phase">
            {t.tabs.map(([k, label]) => (
              <button key={k} className="tab" role="tab" aria-selected={t.tab === k} onClick={() => t.setTab(k)}>{label} <span className="count num">{t.count(k)}</span></button>
            ))}
          </div>
          <div className="tabbar-tools">
            <FoldAll sites={groups.map((g) => g.site)} collapsed={collapsed} />
            <SiteFilterPill filter={filter} />
          </div>
        </div>

        <div className="split">
          <section aria-label="Shipments" className="list">
            <div className="head" aria-hidden="true"><span>Consignment</span><span className="h-work">Stage</span><span>Phase · dates</span></div>
            {groups.map((g) => {
              const open = collapsed.isOpen(g.site);
              const id = `grp-${g.site.replace(/\W+/g, '-')}`;
              return (
                <div key={g.site}>
                  <GroupHead site={g.site} open={open} onToggle={collapsed.toggle} controls={id}>
                    <span className="group-title">{g.site} <span className="muted" style={{ fontWeight: 400, fontSize: 13 }}>{plural(g.shown.length, 'shipment')}</span></span>
                    <span className="num ink2 small">Due {moneyList(g.charges)}</span>
                  </GroupHead>
                  <div id={id} hidden={!open}>
                    {g.shown.map((it) => <ShipmentRow key={it.no} it={it} stages={stages} current={it.no === item?.no} onPick={pick} />)}
                  </div>
                </div>
              );
            })}
            {groups.length === 0 && (
              <Empty title={data.items.length ? 'No shipments in this view' : 'No shipments yet'}>
                {data.items.length ? 'Try another phase or shipping line.' : 'SAS Logistics will add your consignments here.'}
              </Empty>
            )}
          </section>

          {item && <ShipmentDetail key={item.no} item={item} stages={stages} open={panel} onClose={() => setPanel(false)} />}
        </div>
      </main>
      <Footer lock note="Your link and code are private, so please don't forward them." />
      <ChatDock data={data} perspective="client" toast={toast} />
      {toastNode}
    </div>
  );
}

// Bills of lading first, then the other shipping documents.
function Documents({ item, phone }: { item: Item; phone?: boolean }) {
  const [viewing, setViewing] = useState<FileInfo | null>(null);
  if (!item.files.length) return null;
  return (
    <section className={phone ? 'm-files' : 'detail-sec'} aria-labelledby={`files-${item.no}`}>
      <div className="review-sec-head">
        <h3 id={`files-${item.no}`}>Documents</h3>
        <span className="num small muted">{plural(item.files.length, 'file')}</span>
      </div>
      {DOC_KINDS.map(({ kind, label }) => {
        const list = item.files.filter((f) => docKindOf(f) === kind);
        return list.length > 0 && (
          <div key={kind} className="doc-group">
            <h4 className="doc-group-title">{label}</h4>
            <FileList files={list} onOpen={setViewing} />
          </div>
        );
      })}
      {viewing && <FileViewer file={viewing} files={item.files.filter((f) => f.viewable)} onClose={() => setViewing(null)} />}
    </section>
  );
}

// The body of one shipment, shared by the desktop panel and the phone screen.
function ShipmentBody({ item, stages, phone }: { item: Item; stages: string[]; phone?: boolean }) {
  useMarkRead(item);
  return (
    <>
      <section className="detail-sec" aria-labelledby={`tl-${item.no}`}>
        <div className="review-sec-head"><h3 id={`tl-${item.no}`}>Stages</h3><span className="small muted">{stepLabel(stages, item)}</span></div>
        <StageTimeline stages={stages} it={item} />
      </section>
      <section className="detail-sec" aria-label="Status">
        <p className="review-where">{whereNow(item.title, stages, item.stage, item.location)}</p>
        <p className="review-update">{item.info || 'No status update yet.'}</p>
        <ShipmentFacts stages={stages} it={item} />
      </section>
      <section className="detail-sec" aria-labelledby={`ch-${item.no}`}>
        <div className="review-sec-head"><h3 id={`ch-${item.no}`}>Taxes and charges due</h3></div>
        <ChargesTable charges={item.charges} />
      </section>
      <section className="detail-sec" aria-labelledby={`fd-${item.no}`}>
        <div className="review-sec-head"><h3 id={`fd-${item.no}`}>Free days, demurrage and storage</h3></div>
        <FeesTable it={item} />
      </section>
      <Documents item={item} phone={phone} />
    </>
  );
}

function ShipmentDetail({ item, stages, open, onClose }: { item: Item; stages: string[]; open: boolean; onClose: () => void }) {
  return (
    <aside aria-label="Selected shipment" className={open ? 'detail review open' : 'detail review'}>
      <div className="close-sm">
        <span style={{ fontWeight: 600 }}>Shipment</span>
        <button className="icon-btn" onClick={onClose} aria-label="Close shipment">{Icon.close()}</button>
      </div>
      <header className="review-head">
        <div className="review-meta"><span className="eyebrow">{item.site}</span><PhaseTag stages={stages} it={item} /></div>
        <h2 className="consignment-h">{item.title}</h2>
        <div className="review-stage">
          <span className="small ink2">{stepLabel(stages, item)} · <b className="ink">{item.stage}</b></span>
          <Bar pct={item.pct} />
        </div>
        <div className="review-head-dates"><span>Updated {dateTimeLong(item.updatedAt)}</span></div>
      </header>
      <div className="review-scroll">
        <ShipmentBody item={item} stages={stages} />
      </div>
    </aside>
  );
}

// ---- phone ----

function ClientPhone({ data }: { data: Snapshot }) {
  const stages = data.stages;
  const t = usePhaseTabs(data);
  const filter = useSiteFilter(data.sites);
  const collapsed = useCollapsed(data.sites);
  useEffect(() => { if (!filter.all) collapsed.expand(filter.sel); }, [filter.label]); // eslint-disable-line react-hooks/exhaustive-deps
  const [toastNode, toast] = useToast();
  const [sel, setSel] = useState<number | null>(null);
  useOpenShipment((no) => { setSel(no); window.scrollTo(0, 0); });
  const item = sel != null ? data.items.find((i) => i.no === sel) : undefined;
  if (item) return <PhoneDetail key={item.no} data={data} item={item} toast={toast} toastNode={toastNode} onBack={() => setSel(null)} />;

  const openOne = (no: number) => { setSel(no); window.scrollTo(0, 0); };
  const groups = lineStats(data.items, data.sites)
    .map((g) => ({ ...g, shown: g.items.filter((i) => t.match(i) && filter.match(i.site)) }))
    .filter((g) => g.shown.length > 0);

  return (
    <div className="m-shell">
      <header className="m-top topbar">
        <Brand context="Shipment tracker for RAI" />
        <div className="topbar-actions"><NoticeBell /><LogoutButton /></div>
      </header>
      <div className="m-body">
        <div className="eyebrow">Shipment tracker</div>
        <h1 className="decide-title" style={{ marginTop: 4 }}>Your shipments</h1>
        <Overview items={data.items} stages={stages} sites={data.sites} filter={filter} stageFilter={t.stage} costFilter={t.cost} phone />

        <div className="m-seg m-seg-scroll" role="tablist" aria-label="Filter by phase">
          {t.tabs.map(([k, label]) => (
            <button key={k} role="tab" aria-selected={t.tab === k} onClick={() => t.setTab(k)}>{label} · {t.count(k)}</button>
          ))}
        </div>

        {groups.map((g) => {
          const open = collapsed.isOpen(g.site);
          const id = `m-grp-${g.site.replace(/\W+/g, '-')}`;
          return (
            <div key={g.site}>
              <GroupHead site={g.site} open={open} onToggle={collapsed.toggle} controls={id} className="m-group-head">
                <span className="group-title">{g.site}</span><span className="num small muted">{plural(g.shown.length, 'shipment')}</span>
              </GroupHead>
              <div id={id} hidden={!open} style={{ display: open ? 'flex' : undefined, flexDirection: 'column', gap: 10 }}>
                {g.shown.map((it) => (
                  <button key={it.no} className="m-card" onClick={() => openOne(it.no)}>
                    <span style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <span className="consignment">{it.title}</span><PhaseTag stages={stages} it={it} />
                    </span>
                    <span className="small ink2" style={{ display: 'block', marginTop: 6 }}>{stepLabel(stages, it)} · <b className="ink">{it.stage}</b>{it.location ? ` · ${it.location}` : ''}</span>
                    <span className="clamp ink2" style={{ marginTop: 4 }}>{it.info}</span>
                    <span className="ink2" style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 12, fontSize: 12 }}>
                      <span className="num" style={{ whiteSpace: 'nowrap' }}>{dateRange(it)} · <b className="ink">{etaLabel(it)}</b></span><Bar pct={it.pct} style={{ flex: 1 }} />{Icon.chevronRight()}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          );
        })}
        {groups.length === 0 && <Empty title={data.items.length ? 'No shipments in this view' : 'No shipments yet'} />}
      </div>
      <Footer lock note="Your link and code are private, so please don't forward them." />
      <ChatDock data={data} perspective="client" toast={toast} />
      {toastNode}
    </div>
  );
}

interface PhoneDetailProps {
  data: Snapshot;
  item: Item;
  toast: Toast;
  toastNode: ReactNode;
  onBack: () => void;
}

function PhoneDetail({ data, item, toast, toastNode, onBack }: PhoneDetailProps) {
  const stages = data.stages;
  return (
    <div className="m-shell">
      <header className="m-top" style={{ justifyContent: 'flex-start', gap: 4, padding: '0 8px' }}>
        <button className="icon-btn" onClick={onBack} aria-label="Back to shipments">{Icon.chevronLeft()}</button>
        <span style={{ fontSize: 13, color: 'var(--ink-2)' }}>{item.site}</span>
      </header>
      <div className="m-body">
        <header className="m-item-head">
          <PhaseTag stages={stages} it={item} />
          <h1 className="consignment-h" style={{ marginTop: 10 }}>{item.title}</h1>
          <div className="review-stage">
            <span className="small ink2">{stepLabel(stages, item)} · <b className="ink">{item.stage}</b></span>
            <Bar pct={item.pct} />
          </div>
          <div className="review-head-dates"><span>Updated {dateTimeLong(item.updatedAt)}</span></div>
        </header>
        <ShipmentBody item={item} stages={stages} phone />
      </div>
      <ChatDock data={data} perspective="client" toast={toast} />
      {toastNode}
    </div>
  );
}
