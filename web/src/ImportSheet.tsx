import { useEffect, useRef, useState } from 'react';
import { readSheet } from 'read-excel-file/browser';
import writeXlsxFile from 'write-excel-file/browser';
import { previewImport } from './api';
import { plural } from './model';
import { Icon } from './ui';
import type { Action } from './api';
import type { Toast } from './ui';
import type { ImportAction, ImportResult } from '../../shared/api';

// Many consignments at once from an Excel file. The page reads the file, the server checks
// every row and says what each would do (add, update, nothing, or what is wrong), and only
// then, on "Save", are the good rows saved together. Rows with a problem are left out.

// The columns, by their heading. Headings are matched loosely ("Consignment No." works).
const COLUMNS = [
  { key: 'title', title: 'Consignment number', width: 22, match: ['consignment', 'consignmentnumber', 'consignmentno', 'consignmentnum'] },
  { key: 'site', title: 'Shipping line', width: 30, match: ['shippingline', 'line', 'carrier'] },
  { key: 'stage', title: 'Stage', width: 30, match: ['stage', 'stageno', 'stagenumber'] },
  { key: 'info', title: 'Status update', width: 44, match: ['status', 'statusupdate', 'update'] },
  { key: 'startDate', title: 'Start date', width: 14, match: ['startdate', 'start'] },
  { key: 'finishDate', title: 'Finish date', width: 14, match: ['finishdate', 'finish', 'enddate'] },
  { key: 'eta', title: 'ETA', width: 14, match: ['eta', 'expectedarrival', 'arrival'] }
] as const;
type Key = (typeof COLUMNS)[number]['key'];
type Row = Partial<Record<Key, string>> & { row: number };

const norm = (v: unknown) => String(v ?? '').toLowerCase().replace(/[^a-z]/g, '');
const pad = (n: string) => n.padStart(2, '0');
// A date cell as YYYY-MM-DD. Excel dates arrive as dates; typed ones as 2026-11-20 or
// 20/11/2026 (day first). Anything else goes as written, and the check says what is wrong.
const ymd = (v: unknown) => {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? '' : v.toISOString().slice(0, 10);
  const s = String(v ?? '').trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (m) return `${m[3]}-${pad(m[2])}-${pad(m[1])}`;
  return s;
};

// The heading row is the first of the top ten with a consignment column.
function rowsOf(data: unknown[][]): { rows: Row[]; error: string | null } {
  const at = data.slice(0, 10).findIndex((r) => r.some((c) => (COLUMNS[0].match as readonly string[]).includes(norm(c))));
  if (at < 0) return { rows: [], error: 'No “Consignment number” column. Start from the template, or name the first column that way.' };
  const cols = new Map<number, Key>();
  data[at].forEach((c, i) => {
    const hit = COLUMNS.find((col) => (col.match as readonly string[]).includes(norm(c)));
    if (hit && ![...cols.values()].includes(hit.key)) cols.set(i, hit.key);
  });
  const rows: Row[] = [];
  data.slice(at + 1).forEach((r, i) => {
    const row: Row = { row: at + i + 2 };
    for (const [ci, key] of cols) {
      const v = r[ci];
      if (v === null || v === undefined || String(v).trim() === '') continue;
      row[key] = key === 'startDate' || key === 'finishDate' || key === 'eta' ? ymd(v) : String(v).trim();
    }
    if (Object.keys(row).length > 1) rows.push(row);
  });
  return { rows, error: rows.length ? null : 'The file has headings but no shipments under them.' };
}

const BADGE: Record<ImportAction, string> = { add: 'New', update: 'Update', same: 'No change', error: 'Problem' };

export function ImportSheet({ stages, act, toast, onClose }: { stages: string[]; act: Action; toast: Toast; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<string | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  const close = () => ref.current?.close();

  const template = () => writeXlsxFile([
    { sheet: 'Shipments', data: [COLUMNS.map((c) => ({ value: c.title, fontWeight: 'bold' as const }))], columns: COLUMNS.map((c) => ({ width: c.width })) },
    {
      sheet: 'Stages',
      data: [[{ value: 'No.', fontWeight: 'bold' as const }, { value: 'Stage', fontWeight: 'bold' as const }], ...stages.map((s, i) => [i + 1, s])],
      columns: [{ width: 6 }, { width: 44 }]
    },
    {
      sheet: 'How to fill it in',
      data: [
        ['One row per consignment, on the Shipments sheet.'],
        ['Consignment number: required. One already on the tracker is updated; a new one is added.'],
        ['Shipping line: required for a new consignment. A line not on the list is added to it.'],
        ['Stage: its number or its name (see the Stages sheet). Empty: stage 1 for a new one, unchanged for an update.'],
        ['Dates: as Excel dates, or typed as 2026-11-20 or 20/11/2026.'],
        ['An empty cell leaves that field as it is on the tracker.']
      ],
      columns: [{ width: 100 }]
    }
  ]).toFile('SAS shipments template.xlsx');

  const pick = async (f: File | undefined) => {
    if (!f) return;
    setError(null);
    setResult(null);
    setFile(f.name);
    setBusy(true);
    try {
      const sheet = (await readSheet(f)) as unknown[][];
      const read = rowsOf(sheet);
      if (read.error) throw new Error(read.error);
      setRows(read.rows);
      setResult(await previewImport(read.rows));
    } catch (e) {
      setRows([]);
      setError(e instanceof Error && !/^[A-Z][a-z]+Error$/.test(e.message) ? e.message : 'That file could not be read. Save it as an Excel workbook (.xlsx) and try again.');
    } finally {
      setBusy(false);
    }
  };

  const count = (a: ImportAction) => result?.rows.filter((r) => r.action === a).length ?? 0;
  const saving = count('add') + count('update');
  const save = () => act.mutate({ path: '/items/import', body: { rows, commit: true } }, {
    onSuccess: (snap) => {
      const done = snap.import?.imported;
      toast(done ? `${plural(done.added, 'shipment')} added, ${done.updated} updated${done.skipped ? `, ${plural(done.skipped, 'row')} skipped` : ''}` : 'Spreadsheet saved');
      close();
    },
    onError: (e) => setError(e.message)
  });
  const newLines = [...new Set(result?.rows.map((r) => r.newLine).filter(Boolean))];

  return (
    <dialog ref={ref} className="dialog sheet imp-sheet" onClose={onClose} aria-labelledby="imp-title" aria-describedby="imp-sub">
      <header className="sheet-head">
        <div style={{ minWidth: 0 }}>
          <h2 id="imp-title" className="sheet-title">Upload shipments from Excel</h2>
          <p id="imp-sub" className="sheet-sub">Every row is checked first. Nothing is saved until you choose Save.</p>
        </div>
        <button type="button" className="icon-btn" onClick={close} aria-label="Close">{Icon.close(18)}</button>
      </header>

      <div className="imp-body">
        <div className="imp-pick">
          <label className={`file-pick${busy ? ' is-busy' : ''}`} aria-disabled={busy}
            onDragOver={(e) => { if (!busy) e.preventDefault(); }}
            onDrop={(e) => { e.preventDefault(); if (!busy) void pick(e.dataTransfer.files[0]); }}>
            <input ref={input} type="file" className="sr-only" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" disabled={busy}
              onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
            <span className="file-pick-icon" aria-hidden="true">{Icon.attach(18)}</span>
            <span className="file-pick-text">
              {busy ? <b>Checking {file}…</b> : file ? <><b>{file}</b><span>Choose another file</span></> : <><b>Choose an Excel file</b><span>or drop it here (.xlsx)</span></>}
            </span>
          </label>
          <p className="file-pick-hint">
            Columns: {COLUMNS.map((c) => c.title).join(', ')}.{' '}
            <button type="button" className="btn-link" onClick={() => { void template(); }}>Download the template</button>
          </p>
        </div>

        {error && <p role="alert" className="field-err imp-err">{error}</p>}

        {result && (
          <section aria-labelledby="imp-check" className="imp-result">
            <h3 id="imp-check" className="sr-only">What the upload will do</h3>
            <ul className="imp-counts">
              <li className="imp-c-add"><b className="num">{count('add')}</b> new</li>
              <li className="imp-c-update"><b className="num">{count('update')}</b> to update</li>
              <li><b className="num">{count('same')}</b> unchanged</li>
              <li className={count('error') ? 'imp-c-error' : ''}><b className="num">{count('error')}</b> with a problem</li>
            </ul>
            {newLines.length > 0 && <p className="small muted">New shipping {newLines.length === 1 ? 'line' : 'lines'} added to the list: {newLines.join(', ')}.</p>}
            <ol className="imp-rows">
              {result.rows.map((r) => (
                <li key={r.row} className={`imp-row is-${r.action}`}>
                  <span className="imp-rowno num" title="Row in the spreadsheet">{r.row}</span>
                  <span className="imp-main">
                    <span className="imp-title mono-field">{r.title || '—'}</span>
                    <span className="imp-detail">
                      {r.action === 'error' ? r.error : r.action === 'update' ? r.changes.join(' · ') : r.action === 'same' ? 'Already up to date' : 'Added as a new shipment'}
                    </span>
                  </span>
                  <span className={`imp-badge is-${r.action}`}>{BADGE[r.action]}</span>
                </li>
              ))}
            </ol>
          </section>
        )}
      </div>

      <footer className="sheet-foot">
        {result && count('error') > 0 && saving > 0 && <p className="small muted" style={{ marginRight: 'auto' }}>Rows with a problem are left out. Fix them and upload again.</p>}
        <button type="button" className="btn btn-s" onClick={close}>Cancel</button>
        <button type="button" className="btn btn-p" disabled={!saving || busy || act.isPending} aria-busy={act.isPending} onClick={save}>
          {act.isPending ? 'Saving…' : saving ? `Save ${plural(saving, 'shipment')}` : 'Save'}
        </button>
      </footer>
    </dialog>
  );
}
