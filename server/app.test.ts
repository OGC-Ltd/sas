import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, createClientLink, DAY } from './db.ts';
import { createApp, STAGES } from './app.ts';
import { fxRates, refreshFx, startFx, FX_EVERY_MS } from './fx.ts';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import type { Chat, FileInfo, ImportResult, Item, Notices, PresencePayload, Role, SessionLink, Snapshot } from '../shared/api.ts';
import { darToday, fees } from '../shared/fees.ts';

const ADMIN = 'R-200288';
let server: Server;
let url: string;
let db: DatabaseSync;
let pid: number;
let link: ReturnType<typeof createClientLink>;
// Sends the queued notice emails now, instead of after the usual wait.
let sendQueuedMail: () => Promise<void>;
// Rows read straight from SQLite in a test.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
// Any answer from the API, typed as the team's full view plus the fields other routes send,
// so a test reads whatever the route it called returns. A field the route left out is undefined.
type Answer = Omit<Required<Snapshot>, 'role' | 'items' | 'chat'> & {
  role: Role | null;
  items: Required<Item>[];
  chat: Required<Chat>;
  error: string;
  message: string;
  file: FileInfo;
  sent: string[];
  email: string | null;
  ended: string | null;
  link: SessionLink | null;
  import: ImportResult;
};
// What the fake Mailtrap received.
type Sent = { to: { email: string }[]; subject: string; text: string; html: string };
// The fake ShipsGo the app talks to; a test sets what it answers.
let ship24: (u: string, init?: RequestInit) => Promise<Response> = async () => new Response('{}', { status: 500 });
const get = (d: DatabaseSync, sql: string, ...params: (string | number | null)[]) => d.prepare(sql).get(...params) as Row;
const rows = (d: DatabaseSync, sql: string, ...params: (string | number | null)[]) => d.prepare(sql).all(...params) as Row[];

before(async () => {
  db = openDb(':memory:');
  pid = Number(db.prepare("INSERT INTO projects (title) VALUES ('Test')").run().lastInsertRowid);
  const ins = db.prepare('INSERT INTO items (project_id, no, site, title, info, stage, pct) VALUES (?, ?, ?, ?, ?, ?, ?)');
  ins.run(pid, 1, 'Maersk', 'MSKU0000001', 'Loaded', STAGES[0], 8);
  ins.run(pid, 2, 'MSC', 'MSCU0000002', 'At sea', STAGES[3], 31);
  link = createClientLink(db, pid, { label: 'RAI' });
  const app = createApp(db, { chargesHour: 0, ship24Key: 's24-test-key', ship24Fetch: (u, init) => ship24(String(u), init) });
  sendQueuedMail = app.locals.sendQueuedMail;
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => { server.closeAllConnections(); server.close(); });

test('production startup resets the team inbox once while retaining client messages', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pm-inbox-reset-'));
  const file = join(dir, 'project.db');
  const previousEnv = process.env.NODE_ENV;
  let localDb: DatabaseSync | null = null;
  try {
    process.env.NODE_ENV = 'test';
    localDb = openDb(file);
    const projectId = Number(localDb.prepare("INSERT INTO projects (title) VALUES ('Reset test')").run().lastInsertRowid);
    const client = createClientLink(localDb, projectId, { label: 'Reset client' });
    const batch = 'reset-test';
    localDb.prepare("INSERT INTO messages (project_id, link_id, author, text, batch) VALUES (?, ?, 'client', 'Old thread message', ?)")
      .run(projectId, client.id, batch);
    localDb.prepare("INSERT INTO messages (project_id, link_id, author, text, batch) VALUES (?, NULL, 'team', 'Old broadcast', ?)")
      .run(projectId, `${batch}-all`);
    const through = get(localDb, 'SELECT MAX(id) AS id FROM messages WHERE project_id = ?', projectId).id;
    localDb.close();
    localDb = null;

    process.env.NODE_ENV = 'production';
    localDb = openDb(file);
    assert.deepEqual(rows(localDb, 'SELECT thread, through_message_id FROM chat_inbox_reset_threads WHERE project_id = ? ORDER BY thread', projectId)
      .map((row) => [row.thread, row.through_message_id]), [
      [String(client.id), through],
      ['all', through]
    ]);
    assert.equal(get(localDb, 'SELECT COUNT(*) AS n FROM messages WHERE project_id = ?', projectId).n, 2);

    localDb.prepare("INSERT INTO messages (project_id, link_id, author, text, batch) VALUES (?, ?, 'client', 'New message', 'new')")
      .run(projectId, client.id);
    const later = get(localDb, 'SELECT MAX(id) AS id FROM messages WHERE project_id = ?', projectId).id;
    localDb.close();
    localDb = null;
    localDb = openDb(file);
    assert.equal(get(localDb, 'SELECT through_message_id FROM chat_inbox_reset_threads WHERE project_id = ? AND thread = ?', projectId, String(client.id))
      .through_message_id, through);
    assert.ok(later > through);
  } finally {
    localDb?.close();
    if (previousEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousEnv;
    rmSync(dir, { recursive: true, force: true });
  }
});

// One browser: keeps the session cookie between calls.
function browser() {
  let cookie = '';
  return async (path: string, method = 'GET', body?: unknown): Promise<{ status: number; body: Answer }> => {
    const res = await fetch(`${url}/api${path}`, {
      method,
      headers: { ...(method === 'GET' ? {} : { 'content-type': 'application/json' }), ...(cookie ? { cookie } : {}) },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {})
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0].endsWith('=') ? '' : set.split(';')[0];
    // 204 has no body; tests only read the status then.
    return { status: res.status, body: (res.status === 204 ? null : await res.json()) as Answer };
  };
}
const item = (snap: Answer, no: number) => snap.items.find((i) => i.no === no)!;
const signIn = async (code: string, token?: string) => {
  const b = browser();
  const r = await b('/auth/login', 'POST', { code, token });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return b;
};

test('nothing opens without a session', async () => {
  const b = browser();
  assert.equal((await b('/p')).status, 401);
  assert.deepEqual((await b('/auth/session')).body, { role: null, ended: null });
});

test('a client signs in with their code alone, or with the full link and its code', async () => {
  const b = browser();
  assert.equal((await b('/auth/login', 'POST', { code: 'R-000000', token: link.token })).body.error, 'wrong_code');
  // At /client the code finds its link; a code no link has is just wrong.
  const unused = link.code === 'R-000001' ? 'R-000002' : 'R-000001';
  assert.equal((await b('/auth/login', 'POST', { code: unused })).body.error, 'wrong_code');
  const alone = await b('/auth/login', 'POST', { code: link.code });
  assert.equal(alone.status, 200, JSON.stringify(alone.body));
  assert.equal(alone.body.link?.token, link.token);
  assert.equal((await b('/auth/login', 'POST', { code: link.code, token: link.token })).status, 200);
  const r = await b('/p');
  assert.equal(r.body.role, 'client');
  assert.equal(r.body.links, undefined);
  assert.equal((await b('/p/items/2', 'PATCH', { info: 'x', stage: 'Testing', pct: 10 })).status, 403);
});

test('the admin code opens the admin view, with or without a link', async () => {
  const a = await signIn(ADMIN);
  const r = await a('/p');
  assert.equal(r.body.role, 'admin');
  assert.equal(r.body.links[0].code, link.code);
  assert.equal((await signIn(ADMIN, link.token)) instanceof Function, true);
});

test('writes must be JSON', async () => {
  const res = await fetch(`${url}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'code=R-200288' });
  assert.equal(res.status, 415);
});

test('logout ends the session', async () => {
  const c = await signIn(link.code, link.token);
  assert.equal((await c('/auth/logout', 'POST')).status, 200);
  assert.equal((await c('/p')).status, 401);
});

test('five wrong codes lock the link', async () => {
  const other = createClientLink(db, pid, { label: 'Lock test' });
  const b = browser();
  for (let i = 0; i < 5; i++) await b('/auth/login', 'POST', { code: 'R-111111', token: other.token });
  const r = await b('/auth/login', 'POST', { code: other.code, token: other.token });
  assert.equal(r.status, 429);
});

test('revoking a link signs its client out; reactivating lets them back in', async () => {
  const l = createClientLink(db, pid, { label: 'Revoke test' });
  const c = await signIn(l.code, l.token);
  const a = await signIn(ADMIN);
  await a(`/p/links/${l.id}/revoke`, 'POST');
  assert.equal((await c('/p')).body.error, 'link_revoked');
  assert.equal((await c('/auth/login', 'POST', { code: l.code, token: l.token })).body.error, 'link_revoked');
  await a(`/p/links/${l.id}/reactivate`, 'POST');
  assert.equal((await c('/auth/login', 'POST', { code: l.code, token: l.token })).status, 200);
});

test('an expired link refuses sign-in until it is extended', async () => {
  const l = createClientLink(db, pid, { label: 'Expiry test' });
  db.prepare('UPDATE links SET expires_at = ? WHERE id = ?').run(new Date(Date.now() - DAY).toISOString(), l.id);
  const c = browser();
  assert.equal((await c('/auth/login', 'POST', { code: l.code, token: l.token })).body.error, 'link_expired');
  const a = await signIn(ADMIN);
  const r = await a(`/p/links/${l.id}/expiry`, 'POST', { days: 10 });
  const row = r.body.links.find((x) => x.id === l.id)!;
  assert.equal(row.status, 'active');
  assert.ok(Date.parse(row.expiresAt!) > Date.now() + 9 * DAY);
  assert.equal((await c('/auth/login', 'POST', { code: l.code, token: l.token })).status, 200);
});

test('a new code signs the client out and the old code stops working', async () => {
  const l = createClientLink(db, pid, { label: 'Code test' });
  const c = await signIn(l.code, l.token);
  const a = await signIn(ADMIN);
  const r = await a(`/p/links/${l.id}/code`, 'POST');
  const fresh = r.body.links.find((x) => x.id === l.id)!.code;
  assert.notEqual(fresh, l.code);
  assert.equal((await c('/p')).status, 401);
  assert.equal((await c('/auth/login', 'POST', { code: fresh, token: l.token })).status, 200);
});

test('admin creates a link for a new client', async () => {
  const a = await signIn(ADMIN);
  const r = await a('/p/links', 'POST', { label: 'Sukari', days: 30 });
  const l = r.body.links[0];
  assert.equal(l.label, 'Sukari');
  assert.match(l.code, /^R-\d{6}$/);
  assert.ok(Math.abs(Date.parse(l.expiresAt!) - (Date.now() + 30 * DAY)) < 60000);
});

test('items expose a stable creation date and advance their last-updated date on edits', async () => {
  const a = await signIn(ADMIN);
  let r = await a('/p/items', 'POST', { site: 'Maersk', title: 'DATE-TEST', info: '', stage: STAGES[0] });
  const created = item(r.body, 3);
  assert.ok(created.createdAt);
  assert.equal(created.createdAt, created.updatedAt);
  await new Promise((resolve) => setTimeout(resolve, 10));
  r = await a('/p/items/3', 'PATCH', { site: 'Maersk', title: 'DATE-TEST', info: 'Updated', stage: STAGES[1] });
  const updated = item(r.body, 3);
  assert.equal(updated.createdAt, created.createdAt);
  assert.ok(Date.parse(updated.updatedAt) > Date.parse(created.updatedAt));
});

test('the team can delete and restore an item without losing its history', async () => {
  const c = await signIn(link.code, link.token);
  const a = await signIn(ADMIN);
  const historyBefore = get(db, 'SELECT COUNT(*) AS n FROM events WHERE item_id = (SELECT id FROM items WHERE project_id = ? AND no = 2)', pid).n;

  assert.equal((await c('/p/items/2', 'DELETE')).status, 403);
  let r = await a('/p/items/2', 'DELETE');
  assert.equal(r.status, 200);
  assert.equal(item(r.body, 2), undefined);
  assert.equal(r.body.deletedItems.some((it) => it.no === 2), true);
  assert.equal(item((await c('/p')).body, 2), undefined);
  assert.equal((await c('/p/items/2/read', 'POST')).status, 404);
  assert.equal(get(db, 'SELECT COUNT(*) AS n FROM events WHERE item_id = (SELECT id FROM items WHERE project_id = ? AND no = 2)', pid).n, historyBefore);

  r = await a('/p/items/2/restore', 'POST');
  assert.equal(r.status, 200);
  assert.equal(item(r.body, 2).title, 'MSCU0000002');
  assert.equal(r.body.deletedItems.some((it) => it.no === 2), false);
  assert.equal((await c('/p')).body.items.some((it) => it.no === 2), true);
  assert.equal((await a('/p/items/2/restore', 'POST')).status, 404);

  await a('/p/items', 'POST', { site: 'Maersk', title: 'EXPIRES-SOON' });
  await a('/p/items/3', 'DELETE');
  db.prepare("UPDATE items SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ','now', '-31 seconds') WHERE project_id = ? AND no = 3").run(pid);
  r = await a('/p/items/3/restore', 'POST');
  assert.equal(r.status, 404);
  assert.equal(r.body.error, 'not_found');
  r = await a('/p');
  assert.equal(item(r.body, 3), undefined);
  assert.equal(r.body.deletedItems.some((it) => it.no === 3), false);
  assert.equal(get(db, 'SELECT title, deleted_at FROM items WHERE project_id = ? AND no = 3', pid).title, '');
  assert.equal(get(db, 'SELECT COUNT(*) AS n FROM events WHERE item_id = (SELECT id FROM items WHERE project_id = ? AND no = 3)', pid).n, 0);
});

test('a shipment: consignment number, shipping line, a fixed stage, dates and charges', async () => {
  const a = await signIn(ADMIN);
  const c = await signIn(link.code, link.token);
  const ship = { site: 'CMA CGM', title: 'CMAU7654321', info: 'Loaded', stage: STAGES[0], startDate: '2026-11-01', finishDate: '2026-11-20', eta: '2026-11-12',
    charges: [{ name: 'Import duty', amount: 1500000, currency: 'TZS', kind: 'tax' }, { name: 'Agency fee', amount: 350, currency: 'USD', kind: 'line' }] };
  let r = await a('/p/items', 'POST', ship);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const it = r.body.items.find((i) => i.title === 'CMAU7654321')!;
  assert.deepEqual([it.site, it.stage, it.pct, it.startDate, it.finishDate], ['CMA CGM', STAGES[0], 7, '2026-11-01', '2026-11-20']);
  assert.deepEqual(it.charges, ship.charges);
  assert.equal(it.eta, '2026-11-12');
  assert.deepEqual(r.body.stages, STAGES);
  assert.equal(STAGES.length, 14);
  assert.equal(STAGES[10], 'Physical Verification');
  assert.equal(STAGES[9], 'Payment of Duties & Fees');

  // The consignment number is unique (any case), the stage comes from the list, dates are in order, charges are complete.
  assert.equal((await a('/p/items', 'POST', { ...ship, title: 'cmau7654321' })).body.error, 'duplicate');
  assert.equal((await a('/p/items', 'POST', { ...ship, title: 'X1', stage: 'In progress' })).status, 400);
  assert.equal((await a('/p/items', 'POST', { ...ship, title: 'X1', site: ' ' })).status, 400);
  assert.equal((await a('/p/items', 'POST', { ...ship, title: ' ' })).status, 400);
  assert.equal((await a('/p/items', 'POST', { ...ship, title: 'X1', startDate: '2026-11-20', finishDate: '2026-11-01' })).status, 400);
  assert.equal((await a('/p/items', 'POST', { ...ship, title: 'X1', startDate: '20 Nov' })).status, 400);
  assert.equal((await a('/p/items', 'POST', { ...ship, title: 'X1', eta: '12/11/2026' })).status, 400);
  // An ETA before the start is fine: SAS often takes a shipment on after it has arrived.
  assert.equal((await a('/p/items', 'POST', { ...ship, title: 'X0', eta: '2026-10-30' })).status, 200);
  assert.equal((await a('/p/items', 'POST', { ...ship, title: 'X1', charges: [{ name: 'Duty', amount: -1, currency: 'TZS' }] })).status, 400);
  assert.equal((await a('/p/items', 'POST', { ...ship, title: 'X1', charges: [{ name: 'Duty', amount: 5, currency: 'EUR' }] })).status, 400);
  assert.equal((await a('/p/items', 'POST', { ...ship, title: 'X1', charges: [{ name: 'Duty', amount: 5, currency: 'TZS', kind: 'storage' }] })).status, 400);
  assert.equal((await a('/p/items', 'POST', { ...ship, title: 'X1', exitContainer: 'MSKU12' })).status, 400);
  assert.equal((await a('/p/items', 'POST', { ...ship, title: 'X1', exitPlate: 'T 123 <b>' })).status, 400);

  // No stage is skipped: a new shipment starts at stage 1, then moves one stage at a time; going back is allowed.
  assert.equal((await a('/p/items', 'POST', { ...ship, title: 'X2', stage: STAGES[1] })).body.error, 'stage_skipped');
  assert.equal((await a(`/p/items/${it.no}`, 'PATCH', { ...ship, stage: STAGES[2] })).body.error, 'stage_skipped');
  for (let i = 1; i < STAGES.length - 1; i++) {
    r = await a(`/p/items/${it.no}`, 'PATCH', { ...ship, stage: STAGES[i] });
    assert.equal(r.status, 200, `stage ${i + 1}`);
  }
  assert.equal(item((await a(`/p/items/${it.no}`, 'PATCH', { ...ship, stage: STAGES[3] })).body, it.no).stage, STAGES[3]);
  assert.equal((await a(`/p/items/${it.no}`, 'PATCH', { ...ship, stage: STAGES.at(-1) })).body.error, 'stage_skipped');
  for (let i = 4; i < STAGES.length - 1; i++) await a(`/p/items/${it.no}`, 'PATCH', { ...ship, stage: STAGES[i] });

  // Every field can be corrected; the stage sets the progress.
  r = await a(`/p/items/${it.no}`, 'PATCH', { ...ship, title: 'CMAU7654322', stage: STAGES.at(-1), charges: [] });
  const edited = item(r.body, it.no);
  assert.deepEqual([edited.title, edited.pct, edited.charges], ['CMAU7654322', 100, []]);

  // At Port Exit: the truck's plate, the container and its tag, tidied as they are saved.
  r = await a(`/p/items/${it.no}`, 'PATCH', { ...ship, title: 'CMAU7654322', stage: STAGES.at(-1), exitPlate: ' t 123  abc ', exitContainer: 'cmau 765432-1', exitTag: 'SEAL 0042' });
  const exited = item(r.body, it.no);
  assert.deepEqual([exited.exitPlate, exited.exitContainer, exited.exitTag], ['T 123 ABC', 'CMAU7654321', 'SEAL 0042']);
  assert.match(item(r.body, it.no).history![0].detail, /Plate number: — → T 123 ABC/);
  assert.equal(item((await c('/p')).body, it.no).exitPlate, 'T 123 ABC');

  // A charge saved without a kind is a tax.
  r = await a(`/p/items/${it.no}`, 'PATCH', { ...ship, title: 'CMAU7654322', stage: STAGES.at(-1), charges: [{ name: 'Duty', amount: 5, currency: 'TZS' }] });
  assert.equal(item(r.body, it.no).charges[0].kind, 'tax');
  assert.equal((await a(`/p/items/${it.no}`, 'PATCH', { ...ship, title: 'MSKU0000001' })).body.error, 'duplicate');

  // RAI reads; it cannot create, edit or delete, and the review routes are gone.
  assert.equal((await c('/p/items', 'POST', ship)).status, 403);
  assert.equal((await c(`/p/items/${it.no}`, 'PATCH', ship)).status, 403);
  assert.equal((await c(`/p/items/${it.no}`, 'DELETE')).status, 403);
  assert.equal(item((await c('/p')).body, it.no).title, 'CMAU7654322');
  for (const path of ['decision', 'undo', 'submit', 'resubmit', 'feedback']) {
    assert.equal((await a(`/p/items/${it.no}/${path}`, 'POST', {})).status, 404, path);
  }
});

test('shipping lines: a starting list, add, rename (shipments follow), remove only when empty', async () => {
  const a = await signIn(ADMIN);
  const c = await signIn(link.code, link.token);
  let r = await a('/p');
  // The default list, with the old short "MSC" matched to its full name.
  for (const n of ['MSC (Mediterranean Shipping Company)', 'Maersk', 'CMA CGM', 'Diamond Shipping Services (DSS)']) assert.ok(r.body.sites.includes(n), n);
  assert.equal(item(r.body, 2).site, 'MSC (Mediterranean Shipping Company)');
  assert.ok((await c('/p')).body.sites.includes('Ocean Network Express (ONE)'));
  assert.equal((await c('/p')).body.lines, undefined);

  r = await a('/p/lines', 'POST', { name: 'Hapag-Lloyd' });
  const hl = r.body.lines.find((l) => l.name === 'Hapag-Lloyd')!;
  assert.deepEqual([hl.count, r.body.sites.at(-1)], [0, 'Hapag-Lloyd']);
  assert.equal((await a('/p/lines', 'POST', { name: 'hapag-lloyd' })).body.error, 'duplicate');
  assert.equal((await a('/p/lines', 'POST', { name: ' ' })).status, 400);
  assert.equal((await c('/p/lines', 'POST', { name: 'Evergreen' })).status, 403);

  // A shipment's line must be on the list, and takes the list's spelling.
  assert.equal((await a('/p/items', 'POST', { site: 'Evergreen', title: 'EGLV0001' })).status, 400);
  r = await a('/p/items', 'POST', { site: 'hapag-lloyd', title: 'HLCU0001' });
  const no = r.body.items.find((i) => i.title === 'HLCU0001')!.no;
  assert.equal(item(r.body, no).site, 'Hapag-Lloyd');

  // Renaming moves its shipments; removing waits until the line is empty.
  r = await a(`/p/lines/${hl.id}`, 'PATCH', { name: 'Hapag-Lloyd AG' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(item(r.body, no).site, 'Hapag-Lloyd AG');
  assert.equal((await a(`/p/lines/${hl.id}`, 'PATCH', { name: 'Maersk' })).body.error, 'duplicate');
  assert.equal((await a(`/p/lines/${hl.id}`, 'DELETE')).body.error, 'in_use');
  await a(`/p/items/${no}`, 'DELETE');
  r = await a(`/p/lines/${hl.id}`, 'DELETE');
  assert.equal(r.status, 200);
  assert.ok(!r.body.sites.includes('Hapag-Lloyd AG'));
});

test('clients never see each other’s messages; the team sees both and can reply to one or all', async () => {
  const a = createClientLink(db, pid, { label: 'Client A' });
  const b = createClientLink(db, pid, { label: 'Client B' });
  const ca = await signIn(a.code, a.token);
  const cb = await signIn(b.code, b.token);
  const team = await signIn(ADMIN);
  await ca('/p/chat/messages', 'POST', { text: 'From A' });
  await cb('/p/chat/messages', 'POST', { text: 'From B' });
  assert.equal((await team('/p/chat/messages', 'POST', { text: 'Hi' })).status, 400);
  await team('/p/chat/messages', 'POST', { text: 'Only for A', to: a.id });
  await team('/p/chat/messages', 'POST', { text: 'For everyone', to: 'all' });

  const mine = (snap: Answer, from: string) => snap.chat.messages.filter((m) => m.at >= from).map((m) => m.text);
  const since = (await team('/p')).body.chat.messages.find((m) => m.text === 'From A')!.at;
  assert.deepEqual(mine((await ca('/p')).body, since), ['From A', 'Only for A', 'For everyone']);
  assert.deepEqual(mine((await cb('/p')).body, since), ['From B', 'For everyone']);
  const all = (await team('/p')).body.chat.messages.filter((m) => m.at >= since);
  assert.deepEqual(all.map((m) => m.threadLabel), ['Client A', 'Client B', 'Client A', null]);
});

test('the team can clear an inbox thread and undo it without deleting client history', async () => {
  const a = createClientLink(db, pid, { label: 'Clear A' });
  const b = createClientLink(db, pid, { label: 'Clear B' });
  const ca = await signIn(a.code, a.token);
  const cb = await signIn(b.code, b.token);
  const team = await signIn(ADMIN);
  await ca('/p/chat/messages', 'POST', { text: 'Old A message' });
  await cb('/p/chat/messages', 'POST', { text: 'Old B message' });
  await team('/p/chat/messages', 'POST', { text: 'Old broadcast', to: 'all' });

  assert.equal((await ca('/p/chat/clear', 'POST', { thread: a.id })).status, 403);
  let r = await team('/p/chat/clear', 'POST', { thread: a.id });
  assert.equal(r.status, 200);
  const cutoff = r.body.chat.clearThrough[a.id];
  assert.ok(cutoff > 0);
  assert.equal(r.body.chat.clearThrough[b.id], undefined);
  assert.equal(r.body.chat.messages.some((m) => m.text === 'Old A message'), true);
  assert.equal((await ca('/p')).body.chat.messages.some((m) => m.text === 'Old A message'), true);

  await ca('/p/chat/messages', 'POST', { text: 'New A message' });
  r = await team('/p');
  assert.equal(r.body.chat.clearThrough[a.id], cutoff);
  assert.equal(r.body.chat.messages.some((m) => m.text === 'New A message'), true);

  r = await team(`/p/chat/clear/${a.id}`, 'DELETE');
  assert.equal(r.status, 200);
  assert.equal(r.body.chat.clearThrough[a.id], undefined);
  assert.equal(r.body.chat.messages.some((m) => m.text === 'Old A message'), true);
  assert.equal((await team('/p/chat/clear/all', 'DELETE')).status, 404);

  db.prepare('INSERT INTO chat_inbox_reset_threads (project_id, thread, through_message_id) VALUES (?, ?, ?)')
    .run(pid, String(b.id), 1);
  assert.equal((await team('/p')).body.chat.resetAvailable, true);
  r = await team('/p/chat/reset', 'DELETE');
  assert.equal(r.status, 200);
  assert.equal(r.body.chat.resetAvailable, false);
});

test('unread: messages until the conversation is read', async () => {
  const a = createClientLink(db, pid, { label: 'Unread A' });
  const ca = await signIn(a.code, a.token);
  const team = await signIn(ADMIN);
  await ca('/p/chat/messages', 'POST', { text: 'One' });
  await ca('/p/chat/messages', 'POST', { text: 'Two' });
  assert.equal((await team('/p')).body.chat.threadUnread[a.id], 2);
  assert.equal((await team('/p/chat/read', 'POST', { thread: a.id })).body.chat.threadUnread[a.id], undefined);
  // Earlier messages to every client count for a new client too; read them first.
  await ca('/p/chat/read', 'POST');
  await team('/p/chat/messages', 'POST', { text: 'Reply', to: a.id });
  assert.equal((await ca('/p')).body.chat.unread, 1);
  assert.equal((await ca('/p/chat/read', 'POST')).body.chat.unread, 0);
});

test('the live stream announces a change without carrying any data', async () => {
  const a = createClientLink(db, pid, { label: 'Stream' });
  const team = await signIn(ADMIN);
  const login = await fetch(`${url}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: a.code, token: a.token }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const ctrl = new AbortController();
  const res = await fetch(`${url}/api/p/stream`, { headers: { cookie }, signal: ctrl.signal });
  assert.match(res.headers.get('content-type') ?? '', /^text\/event-stream/);
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let seen = '';
  const until = async (re: RegExp) => { while (!re.test(seen)) seen += dec.decode((await reader.read()).value); };
  // A client hears whether the team is online, and nothing about other clients.
  await until(/event: presence\ndata: (\{.*\})/);
  assert.deepEqual(Object.keys(JSON.parse(seen.match(/event: presence\ndata: (\{.*\})/)![1])), ['team', 'teamSeen']);
  await team('/p/chat/messages', 'POST', { text: 'Ping', to: 'all' });
  await until(/event: change\ndata: \{\}/);
  await team('/p/chat/typing', 'POST', { to: 'all' });
  await until(/event: typing\ndata: \{"stop":false\}/);
  ctrl.abort();
});

test('a page that says goodbye goes offline for the team at once', async () => {
  const a = createClientLink(db, pid, { label: 'Presence' });
  const open = async (code: string, token: string | undefined, sid: string) => {
    const r = await fetch(`${url}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, token }) });
    const cookie = r.headers.get('set-cookie')!.split(';')[0];
    const ctrl = new AbortController();
    const s = await fetch(`${url}/api/p/stream?sid=${sid}`, { headers: { cookie }, signal: ctrl.signal });
    const reader = s.body!.getReader();
    let seen = '';
    const dec = new TextDecoder();
    return {
      cookie, ctrl,
      lastPresence: async (pred: (p: PresencePayload) => boolean) => {
        for (;;) {
          const all: PresencePayload[] = [...seen.matchAll(/event: presence\ndata: (\{.*\})/g)].map((m) => JSON.parse(m[1]));
          if (all.length && pred(all[all.length - 1])) return all[all.length - 1];
          seen += dec.decode((await reader.read()).value);
        }
      }
    };
  };
  const team = await open(ADMIN, undefined, 'team-page');
  const client = await open(a.code, a.token, 'client-page');
  const beat = (who: { cookie: string }, sid: string, body: object) => fetch(`${url}/api/p/presence`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: who.cookie }, body: JSON.stringify({ sid, ...body }) });
  await team.lastPresence((p) => p.clients?.[a.id] === 'online');
  // A hidden or idle page shows as away, and comes back when used again.
  await beat(client, 'client-page', { away: true });
  await team.lastPresence((p) => p.clients?.[a.id] === 'away');
  await beat(client, 'client-page', { away: false });
  await team.lastPresence((p) => p.clients?.[a.id] === 'online');
  const before = Date.now();
  await beat(client, 'client-page', { gone: true });
  const p = await team.lastPresence((x) => !x.clients?.[a.id]);
  assert.equal(p.team, 'online');
  // The moment it left is kept as the client's last active time.
  const seenAt = Date.parse(get(db, 'SELECT last_used_at FROM links WHERE id = ?', a.id).last_used_at);
  assert.ok(seenAt >= before - 1000 && seenAt <= Date.now());
  // And the client hears when the team left.
  const back = await open(a.code, a.token, 'client-page-2');
  await beat(team, 'team-page', { gone: true });
  const q = await back.lastPresence((x) => x.team === 'offline');
  assert.ok(Date.parse(q.teamSeen ?? '') >= before - 1000);
  team.ctrl.abort();
  client.ctrl.abort();
  back.ctrl.abort();
});

test('the team attaches files; clients open or download them; nothing else can', async () => {
  const team = await signIn(ADMIN);
  const client = await signIn(link.code, link.token);
  const cookieOf = async (code: string, token?: string) => {
    const r = await fetch(`${url}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, token }) });
    return r.headers.get('set-cookie')!.split(';')[0];
  };
  const teamCookie = await cookieOf(ADMIN);
  const clientCookie = await cookieOf(link.code, link.token);
  const upload = (cookie: string, no: number, name: string, type: string, bytes: Buffer, extra = {}) => fetch(`${url}/api/p/items/${no}/files`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name), 'x-file-type': type, ...extra },
    body: bytes
  });

  const pdf = Buffer.from('%PDF-1.4 site plan');
  let r = await upload(teamCookie, 1, 'Yard plan – rev B.pdf', 'application/pdf', pdf);
  assert.equal(r.status, 200);
  const f = item(await r.json() as Answer, 1).files.find((x) => x.name === 'Yard plan – rev B.pdf')!;
  assert.equal(f.size, pdf.length);
  assert.equal(f.viewable, true);
  // A document is a shipping document unless it goes up as a bill of lading; it can move between the two.
  assert.equal(f.kind, 'shipping');
  r = await upload(teamCookie, 1, 'BL 001.pdf', 'application/pdf', pdf, { 'x-file-kind': 'bl' });
  const bl = item(await r.json() as Answer, 1).files.find((x) => x.name === 'BL 001.pdf')!;
  assert.equal(bl.kind, 'bl');
  assert.equal((await upload(teamCookie, 1, 'x.pdf', 'application/pdf', pdf, { 'x-file-kind': 'invoice' })).status, 400);
  assert.equal(item((await team(`/p/items/1/files/${bl.id}`, 'PATCH', { kind: 'shipping' })).body, 1).files.find((x) => x.id === bl.id)!.kind, 'shipping');
  assert.equal((await client(`/p/items/1/files/${bl.id}`, 'PATCH', { kind: 'bl' })).status, 403);

  // A client sees it on the item and can open it inline or download it.
  const seen = item((await client('/p')).body, 1).files.map((x) => x.id);
  assert.ok(seen.includes(f.id));
  r = await fetch(`${url}/api/p/files/${f.id}`, { headers: { cookie: clientCookie } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/pdf');
  assert.match(r.headers.get('content-disposition') ?? '', /^inline;/);
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), pdf);
  r = await fetch(`${url}/api/p/files/${f.id}?download=1`, { headers: { cookie: clientCookie } });
  assert.match(r.headers.get('content-disposition') ?? '', /^attachment;.*filename\*=UTF-8''Yard%20plan%20%E2%80%93%20rev%20B\.pdf/);

  // HTML is never shown inline, whatever type it claims.
  r = await upload(teamCookie, 1, 'page.html', 'text/html', Buffer.from('<script>alert(1)</script>'));
  const html = item(await r.json() as Answer, 1).files.find((x) => x.name === 'page.html')!;
  assert.equal(html.viewable, false);
  r = await fetch(`${url}/api/p/files/${html.id}`, { headers: { cookie: clientCookie } });
  assert.equal(r.headers.get('content-type'), 'application/octet-stream');
  assert.match(r.headers.get('content-disposition') ?? '', /^attachment;/);

  // Clients cannot upload or remove; uploads need the header; signed-out browsers get nothing.
  assert.equal((await upload(clientCookie, 1, 'x.txt', 'text/plain', Buffer.from('x'))).status, 403);
  assert.equal((await client(`/p/items/1/files/${f.id}`, 'DELETE')).status, 403);
  r = await fetch(`${url}/api/p/items/1/files`, { method: 'POST', headers: { cookie: teamCookie, 'content-type': 'text/plain' }, body: 'x' });
  assert.equal(r.status, 415);
  assert.equal((await fetch(`${url}/api/p/files/${f.id}`)).status, 401);
  assert.equal((await upload(teamCookie, 1, 'empty.txt', 'text/plain', Buffer.alloc(0))).status, 400);

  // Removing it takes it off the item and stops the link working.
  const removed = await team(`/p/items/1/files/${f.id}`, 'DELETE');
  assert.equal(removed.status, 200);
  assert.ok(!item(removed.body, 1).files.some((x) => x.id === f.id));
  assert.equal((await fetch(`${url}/api/p/files/${f.id}`, { headers: { cookie: clientCookie } })).status, 404);
});

test('revoking a link while its page is open does not take the server down', async () => {
  const a = createClientLink(db, pid, { label: 'Open page' });
  const team = await signIn(ADMIN);
  const r = await fetch(`${url}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: a.code, token: a.token }) });
  const cookie = r.headers.get('set-cookie')!.split(';')[0];
  const ctrl = new AbortController();
  const s = await fetch(`${url}/api/p/stream?sid=open-page`, { headers: { cookie }, signal: ctrl.signal });
  const reader = s.body!.getReader();
  await reader.read();
  assert.equal((await team(`/p/links/${a.id}/revoke`, 'POST')).status, 200);
  // The broadcasts that follow must skip the closed stream.
  assert.equal((await team('/p/chat/messages', 'POST', { text: 'After revoke', to: 'all' })).status, 200);
  assert.equal((await team('/p')).status, 200);
  ctrl.abort();
});

test('the team reads each client’s chat on its own', async () => {
  const A = createClientLink(db, pid, { label: 'Chat A' });
  const B = createClientLink(db, pid, { label: 'Chat B' });
  const ca = await signIn(A.code, A.token);
  const cb = await signIn(B.code, B.token);
  const team = await signIn(ADMIN);
  await ca('/p/chat/messages', 'POST', { text: 'From A' });
  await cb('/p/chat/messages', 'POST', { text: 'From B' });
  let snap = (await team('/p')).body;
  assert.deepEqual([snap.chat.threadUnread[A.id], snap.chat.threadUnread[B.id]], [1, 1]);
  assert.equal((await team('/p/chat/read', 'POST', {})).status, 400);
  snap = (await team('/p/chat/read', 'POST', { thread: A.id })).body;
  assert.deepEqual([snap.chat.threadUnread[A.id], snap.chat.threadUnread[B.id]], [undefined, 1]);
});

test('one message to several clients: each gets a private copy, files travel with it', async () => {
  const A = createClientLink(db, pid, { label: 'Group A' });
  const B = createClientLink(db, pid, { label: 'Group B' });
  const C = createClientLink(db, pid, { label: 'Group C' });
  const cookieOf = async (code: string, token?: string) => {
    const r = await fetch(`${url}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, token }) });
    return r.headers.get('set-cookie')!.split(';')[0];
  };
  const stage = (cookie: string, name: string) => fetch(`${url}/api/p/chat/files`, {
    method: 'POST', headers: { cookie, 'content-type': 'application/octet-stream', 'x-file-name': name, 'x-file-type': 'image/png' }, body: Buffer.from('png')
  });
  const open = async (id: number, code: string, token: string) => (await fetch(`${url}/api/p/chat/files/${id}`, { headers: { cookie: await cookieOf(code, token) } })).status;
  const team = await signIn(ADMIN);
  const teamCookie = await cookieOf(ADMIN);
  const ca = await signIn(A.code, A.token);
  const cb = await signIn(B.code, B.token);
  const cc = await signIn(C.code, C.token);

  // A staged file is the uploader's alone until it is sent.
  let up = await stage(teamCookie, 'site.png');
  assert.equal(up.status, 201);
  const staged = (await up.json() as Answer).file;
  assert.equal(await open(staged.id, A.code, A.token), 404);

  // Files alone are a message; an unknown recipient or someone else's file is refused.
  assert.equal((await team('/p/chat/messages', 'POST', { text: 'x', to: [A.id, 99999] })).status, 400);
  assert.equal((await ca('/p/chat/messages', 'POST', { files: [staged.id] })).status, 400);
  let r = await team('/p/chat/messages', 'POST', { text: 'Site walk on Friday', to: [A.id, B.id], files: [staged.id] });
  assert.equal(r.status, 200);
  const sent = r.body.chat.messages.filter((m) => m.text === 'Site walk on Friday');
  assert.deepEqual(sent.map((m) => m.thread).sort(), [A.id, B.id].sort());
  assert.equal(new Set(sent.map((m) => m.batch)).size, 1);
  assert.deepEqual([sent[0].files[0].name, sent[0].files[0].chat], ['site.png', true]);

  // A sees one copy with the file; C sees nothing and cannot open it.
  const forA = (await ca('/p')).body.chat.messages.filter((m) => m.text === 'Site walk on Friday');
  assert.deepEqual([forA.length, forA[0].files.length, forA[0].batch], [1, 1, undefined]);
  assert.equal(await open(staged.id, A.code, A.token), 200);
  assert.equal((await cc('/p')).body.chat.messages.filter((m) => m.text === 'Site walk on Friday').length, 0);
  assert.equal(await open(staged.id, C.code, C.token), 404);

  // A client attaches too, and can take a staged file back before sending.
  const aCookie = await cookieOf(A.code, A.token);
  up = await stage(aCookie, 'reply.png');
  const mine = (await up.json() as Answer).file;
  assert.equal((await ca(`/p/chat/files/${mine.id}`, 'DELETE')).status, 204);
  assert.equal((await ca('/p/chat/messages', 'POST', { text: 'Thanks', files: [mine.id] })).status, 400);
  up = await stage(aCookie, 'reply.png');
  r = await ca('/p/chat/messages', 'POST', { files: [(await up.json() as Answer).file.id] });
  assert.equal(r.status, 200);
  assert.equal(r.body.chat.messages.at(-1)!.files[0].name, 'reply.png');

  // Reading a group view clears each named conversation.
  await cb('/p/chat/messages', 'POST', { text: 'From B' });
  const chat = (await team('/p/chat/read', 'POST', { thread: [A.id, B.id] })).body.chat;
  assert.deepEqual([chat.threadUnread[A.id], chat.threadUnread[B.id]], [undefined, undefined]);
});

test('the team shares access by email: each person gets their own code, can reset it and can be removed', async () => {
  const realFetch = globalThis.fetch;
  const sent: { auth: string; body: Sent }[] = [];
  // Only calls to Mailtrap are faked; the test's own requests to the app pass through.
  globalThis.fetch = async (u: string | URL | Request, init?: RequestInit) => {
    if (String(u).startsWith('https://send.api.mailtrap.io/')) {
      sent.push({ auth: (init!.headers as Record<string, string>).Authorization, body: JSON.parse(String(init!.body)) });
      return new Response('{"success":true}', { status: 200 });
    }
    return realFetch(u, init);
  };
  const before = { token: process.env.MAIL_TRAP, base: process.env.BASE_URL };
  try {
    delete process.env.MAIL_TRAP;
    const a = await signIn(ADMIN);
    const id = (await a('/p')).body.links.find((l) => l.label === 'RAI')!.id;
    assert.equal((await a('/p')).body.mail, false);
    assert.equal((await a(`/p/links/${id}/email`, 'POST', { to: 'ops@rai.co.tz' })).body.error, 'mail_off');

    process.env.MAIL_TRAP = 'test-token';
    process.env.BASE_URL = 'https://sas.example.com';
    assert.equal((await a('/p')).body.mail, true);
    assert.equal((await a(`/p/links/${id}/email`, 'POST', { to: 'ops@rai, x' })).status, 400);
    assert.equal(sent.length, 0);

    const r = await a(`/p/links/${id}/email`, 'POST', { to: 'Ops@RAI.co.tz, finance@rai.co.tz' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.sent, ['ops@rai.co.tz', 'finance@rai.co.tz']);
    // One email each, each with that person's own code, pointing at the main address.
    assert.equal(sent.length, 2);
    assert.equal(sent[0].auth, 'Bearer test-token');
    assert.deepEqual(sent.map((x) => x.body.to), [[{ email: 'ops@rai.co.tz' }], [{ email: 'finance@rai.co.tz' }]]);
    const people = (await a('/p')).body.links.find((l) => l.id === id)!.people;
    assert.deepEqual(people.map((x) => x.email), ['finance@rai.co.tz', 'ops@rai.co.tz']);
    const ops = people.find((x) => x.email === 'ops@rai.co.tz')!;
    const fin = people.find((x) => x.email === 'finance@rai.co.tz')!;
    assert.notEqual(ops.code, fin.code);
    assert.notEqual(ops.code, link.code);
    assert.ok(sent[0].body.text.includes('https://sas.example.com\n'));
    assert.ok(sent[0].body.text.includes(`Your access code: ${ops.code}`));
    assert.ok(sent[1].body.text.includes(`Your access code: ${fin.code}`));
    // Sharing again sends the same code; an address on another client is refused.
    await a(`/p/links/${id}/email`, 'POST', { to: 'ops@rai.co.tz' });
    assert.ok(sent[2].body.text.includes(`Your access code: ${ops.code}`));
    const second = (await a('/p/links', 'POST', { label: 'Second client' })).body.links[0];
    assert.equal((await a(`/p/links/${second.id}/email`, 'POST', { to: 'ops@rai.co.tz' })).body.error, 'exists');

    // Each person signs in with their own code alone; the shared code still works too.
    const o = await signIn(ops.code);
    const f = await signIn(fin.code);
    assert.equal((await o('/p')).body.role, 'client');
    await signIn(link.code);

    // A team reset emails the new code and signs only that person out.
    const reset = await a(`/p/links/${id}/people/${ops.id}/code`, 'POST');
    assert.equal(reset.status, 200, JSON.stringify(reset.body));
    const ops2 = reset.body.links.find((l) => l.id === id)!.people.find((x) => x.id === ops.id)!;
    assert.notEqual(ops2.code, ops.code);
    assert.ok(sent.at(-1)!.body.text.includes(`Your access code: ${ops2.code}`));
    assert.equal((await o('/p')).status, 401);
    assert.equal((await f('/p')).status, 200);
    assert.equal((await browser()('/auth/login', 'POST', { code: ops.code })).body.error, 'wrong_code');

    // Forgot code: a new one goes to that person alone; a stranger gets the same answer and no email.
    const n = sent.length;
    const anon = browser();
    const forgot = await anon('/auth/client/forgot', 'POST', { email: 'Finance@RAI.co.tz' });
    assert.equal(forgot.status, 200, JSON.stringify(forgot.body));
    assert.equal(sent.length, n + 1);
    assert.deepEqual(sent[n].body.to, [{ email: 'finance@rai.co.tz' }]);
    const fin2 = (await a('/p')).body.links.find((l) => l.id === id)!.people.find((x) => x.id === fin.id)!;
    assert.notEqual(fin2.code, fin.code);
    assert.ok(sent[n].body.text.includes(`Your access code: ${fin2.code}`));
    assert.equal((await anon('/auth/client/forgot', 'POST', { email: 'finance@rai.co.tz' })).body.error, 'too_soon');
    assert.equal((await anon('/auth/client/forgot', 'POST', { email: 'nobody@rai.co.tz' })).status, 200);
    assert.equal(sent.length, n + 1);
    await signIn(fin2.code);

    // Removing a person signs them out and their code stops working.
    const f2 = await signIn(fin2.code);
    assert.equal((await a(`/p/links/${id}/people/${fin.id}/remove`, 'POST')).status, 200);
    assert.equal((await f2('/p')).status, 401);
    assert.equal((await browser()('/auth/login', 'POST', { code: fin2.code })).body.error, 'wrong_code');
    const count = sent.length;

    // A client cannot send, and a revoked link is not shared.
    const c = await signIn(link.code, link.token);
    assert.equal((await c(`/p/links/${id}/email`, 'POST', { to: 'x@y.com' })).status, 403);
    const other = (await a('/p/links', 'POST', { label: 'Old client' })).body.links[0];
    await a(`/p/links/${other.id}/revoke`, 'POST');
    assert.equal((await a(`/p/links/${other.id}/email`, 'POST', { to: 'x@y.com' })).body.error, 'link_ended');
    assert.equal(sent.length, count);
  } finally {
    globalThis.fetch = realFetch;
    if (before.token === undefined) delete process.env.MAIL_TRAP; else process.env.MAIL_TRAP = before.token;
    if (before.base === undefined) delete process.env.BASE_URL; else process.env.BASE_URL = before.base;
  }
});

// Fakes Mailtrap for one test; everything else reaches the app.
function fakeMail() {
  const realFetch = globalThis.fetch;
  const sent: Sent[] = [];
  const before = { token: process.env.MAIL_TRAP, base: process.env.BASE_URL };
  process.env.MAIL_TRAP = 'test-token';
  process.env.BASE_URL = 'https://sas.example.com';
  globalThis.fetch = async (u: string | URL | Request, init?: RequestInit) => {
    if (String(u).startsWith('https://send.api.mailtrap.io/')) {
      sent.push(JSON.parse(String(init!.body)));
      return new Response('{"success":true}', { status: 200 });
    }
    return realFetch(u, init);
  };
  return {
    sent,
    restore() {
      globalThis.fetch = realFetch;
      if (before.token === undefined) delete process.env.MAIL_TRAP; else process.env.MAIL_TRAP = before.token;
      if (before.base === undefined) delete process.env.BASE_URL; else process.env.BASE_URL = before.base;
    }
  };
}
const codeIn = (mail: Sent | undefined) => mail!.text.match(/code: (?:R-)?(\d{6})/)![1];

test('each team member has their own code, from the invite or by email; removing one leaves the rest signed in', async () => {
  const mail = fakeMail();
  try {
    // The backup code adds the first person; they get a note saying so.
    const backup = await signIn(ADMIN);
    assert.deepEqual((await backup('/auth/session')).body.email, null);
    assert.equal((await backup('/p/team', 'POST', { email: 'nope' })).status, 400);
    const added = await backup('/p/team', 'POST', { email: 'Amina@SAS.co.tz' });
    assert.equal(added.status, 200, JSON.stringify(added.body));
    assert.deepEqual(added.body.added, { email: 'amina@sas.co.tz', invited: true });
    assert.deepEqual(added.body.team.map((m) => m.email), ['amina@sas.co.tz']);
    // The invite carries Amina's own code, and it signs her in as herself, again and again.
    assert.ok(mail.sent.at(-1)!.text.includes('https://sas.example.com'));
    const invited = codeIn(mail.sent.at(-1));
    assert.equal((await backup('/p/team', 'POST', { email: 'amina@sas.co.tz' })).status, 409);
    const first = await signIn(`R-${invited}`);
    assert.deepEqual((await first('/auth/session')).body, { role: 'admin', email: 'amina@sas.co.tz', link: null });
    await signIn(`R-${invited}`);

    // Without her code, she asks by email: a new one comes, and the old one stops working.
    const amina = browser();
    assert.equal((await amina('/auth/email/start', 'POST', { email: 'amina@sas.co.tz' })).status, 200);
    const code = codeIn(mail.sent.at(-1));
    assert.notEqual(code, invited);
    assert.deepEqual(mail.sent.at(-1)!.to, [{ email: 'amina@sas.co.tz' }]);
    assert.equal((await amina('/auth/email/start', 'POST', { email: 'amina@sas.co.tz' })).body.error, 'too_soon');
    assert.equal((await browser()('/auth/login', 'POST', { code: `R-${invited}` })).body.error, 'wrong_code');
    const ok = await amina('/auth/login', 'POST', { code: `R-${code}` });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.deepEqual((await amina('/auth/session')).body, { role: 'admin', email: 'amina@sas.co.tz', link: null });
    // Signed-in places stay signed in when she gets a new code.
    assert.equal((await first('/p')).status, 200);

    // A stranger gets the same answer, but no email.
    const before = mail.sent.length;
    assert.equal((await browser()('/auth/email/start', 'POST', { email: 'stranger@x.com' })).status, 200);
    assert.equal(mail.sent.length, before);

    // Amina adds Juma (the note names her); Juma signs in.
    await amina('/p/team', 'POST', { email: 'juma@sas.co.tz' });
    assert.match(mail.sent.at(-1)!.text, /amina@sas\.co\.tz added you/);
    const juma = await signIn(`R-${codeIn(mail.sent.at(-1))}`);

    // Nobody removes themselves. Removing Juma signs him out and nobody else.
    assert.equal((await amina('/p/team/remove', 'POST', { email: 'amina@sas.co.tz' })).body.error, 'self');
    const removed = await amina('/p/team/remove', 'POST', { email: 'juma@sas.co.tz' });
    assert.deepEqual(removed.body.team.map((m) => m.email), ['amina@sas.co.tz']);
    assert.equal((await juma('/p')).status, 401);
    assert.equal((await amina('/p')).status, 200);
    assert.equal((await backup('/p')).status, 200);
    const n = mail.sent.length;
    await browser()('/auth/email/start', 'POST', { email: 'juma@sas.co.tz' });
    assert.equal(mail.sent.length, n);

    // A client never sees or changes the team.
    const c = await signIn(link.code, link.token);
    assert.equal((await c('/p')).body.team, undefined);
    assert.equal((await c('/p/team', 'POST', { email: 'x@y.com' })).status, 403);
  } finally {
    mail.restore();
    db.prepare('DELETE FROM team_members').run();
  }
});

test('an empty team list starts from TEAM_EMAILS once, and a removal sticks', () => {
  const before = process.env.TEAM_EMAILS;
  const local = openDb(':memory:');
  try {
    const p = Number(local.prepare("INSERT INTO projects (title, admin_email) VALUES ('T', 'ops@sas.co.tz')").run().lastInsertRowid);
    process.env.TEAM_EMAILS = 'A@sas.co.tz, b@sas.co.tz;bad';
    createApp(local);
    const list = () => rows(local, 'SELECT email FROM team_members WHERE project_id = ? ORDER BY email', p).map((r) => r.email);
    assert.deepEqual(list(), ['a@sas.co.tz', 'b@sas.co.tz', 'ops@sas.co.tz']);
    local.prepare("DELETE FROM team_members WHERE email = 'b@sas.co.tz'").run();
    createApp(local);
    assert.deepEqual(list(), ['a@sas.co.tz', 'ops@sas.co.tz']);
  } finally {
    if (before === undefined) delete process.env.TEAM_EMAILS; else process.env.TEAM_EMAILS = before;
    local.close();
  }
});

test('every team change is recorded against the member who made it; RAI never sees who', async () => {
  const mail = fakeMail();
  const member = async (email: string) => {
    const b = browser();
    await b('/auth/email/start', 'POST', { email });
    const r = await b('/auth/login', 'POST', { code: `R-${codeIn(mail.sent.at(-1))}` });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return b;
  };
  try {
    const backup = await signIn(ADMIN);
    await backup('/p/team', 'POST', { email: 'asha@sas.co.tz' });
    await backup('/p/team', 'POST', { email: 'baraka@sas.co.tz' });
    const asha = await member('asha@sas.co.tz');
    const baraka = await member('baraka@sas.co.tz');

    const ship = { site: 'Maersk', title: 'MSKU7000001', info: 'Booked', stage: STAGES[0], charges: [] };
    await asha('/p/items', 'POST', ship);
    const created = (await asha('/p')).body.items.find((i) => i.title === 'MSKU7000001')!;
    await baraka(`/p/items/${created.no}`, 'PATCH', { ...ship, stage: STAGES[1], info: 'Cleared export' });
    // A save that changes nothing is not logged.
    await baraka(`/p/items/${created.no}`, 'PATCH', { ...ship, stage: STAGES[1], info: 'Cleared export' });
    // Autosaves while typing fold into the same entry: first value → latest value.
    await baraka(`/p/items/${created.no}`, 'PATCH', { ...ship, stage: STAGES[1], info: 'Cleared export, tr' });
    await baraka(`/p/items/${created.no}`, 'PATCH', { ...ship, stage: STAGES[1], info: 'Cleared export' });
    await baraka('/p/chat/messages', 'POST', { text: 'On its way', to: 'all' });

    const snap = (await asha('/p')).body;
    const h = snap.items.find((i) => i.no === created.no)!.history;
    assert.deepEqual(h.map((e) => [e.by, e.action]), [['baraka@sas.co.tz', 'Edited shipment'], ['asha@sas.co.tz', 'Added shipment']]);
    assert.equal(h[0].detail, `Stage: ${STAGES[0]} → ${STAGES[1]}\nStatus: Booked → Cleared export`);
    // The project log holds the rest: team changes by the backup code, then by members.
    assert.deepEqual(snap.activity.slice(0, 4).map((e) => [e.by, e.action]), [
      ['baraka@sas.co.tz', 'Edited shipment'], ['asha@sas.co.tz', 'Added shipment'],
      ['backup code', 'Added team member'], ['backup code', 'Added team member']
    ]);
    assert.equal(snap.activity[0].item!.no, created.no);
    assert.equal(snap.chat.messages.at(-1)!.sentBy, 'baraka@sas.co.tz');

    // RAI sees the shipment and the message, never the names or the log.
    const c = await signIn(link.code, link.token);
    const seen = (await c('/p')).body;
    assert.equal(seen.activity, undefined);
    assert.equal(seen.items.find((i) => i.no === created.no)!.history, undefined);
    assert.equal(seen.chat.messages.at(-1)!.sentBy, undefined);
  } finally {
    mail.restore();
    db.prepare('DELETE FROM team_members').run();
  }
});

test('notices: added, due within 3 days and finalised reach every client, live and saved, read per person', async () => {
  const team = await signIn(ADMIN);
  const a = createClientLink(db, pid, { label: 'Bell A' });
  const b = createClientLink(db, pid, { label: 'Bell B' });
  const ca = await signIn(a.code, a.token);
  const cb = await signIn(b.code, b.token);

  // Client A has a page open: notices arrive on its stream as they happen.
  const login = await fetch(`${url}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: a.code, token: a.token }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const ctrl = new AbortController();
  const stream = await fetch(`${url}/api/p/stream`, { headers: { cookie }, signal: ctrl.signal });
  const reader = stream.body!.getReader();
  const dec = new TextDecoder();
  let seen = '';
  const until = async (re: RegExp) => { while (!re.test(seen)) seen += dec.decode((await reader.read()).value); };

  // Days in Dar es Salaam (UTC+3), as the server counts them.
  const dayFromNow = (n: number) => new Date(Date.now() + 3 * 3600 * 1000 + n * DAY).toISOString().slice(0, 10);
  const ship = { site: 'Maersk', title: 'BELL0000001', info: '', stage: STAGES[0], startDate: dayFromNow(-5), finishDate: dayFromNow(2) };
  assert.equal((await team('/p/items', 'POST', ship)).status, 200);
  await until(/event: notification\ndata: .*"kind":"created".*BELL0000001/);
  await until(/event: notification\ndata: .*"kind":"due_soon"/);

  let r = await cb('/p/notifications');
  const mine = r.body as unknown as Notices;
  const forShip = mine.items.filter((n) => n.title === 'BELL0000001');
  assert.deepEqual(forShip.map((n) => n.kind).sort(), ['created', 'due_soon']);
  assert.ok(forShip.every((n) => !n.read));
  assert.match(forShip.find((n) => n.kind === 'due_soon')!.text, /^Due in 2 days, on /);

  // Saving again does not repeat the due notice; a new finish date in range does.
  const no = forShip[0].no;
  await team(`/p/items/${no}`, 'PATCH', { ...ship, info: 'Loaded' });
  const count = async () => ((await cb('/p/notifications')).body as unknown as Notices).items.filter((n) => n.title === 'BELL0000001' && !['stage', 'change'].includes(n.kind)).length;
  assert.equal(await count(), 2);
  await team(`/p/items/${no}`, 'PATCH', { ...ship, finishDate: dayFromNow(1) });
  assert.equal(await count(), 3);
  // Out of range: nothing.
  await team(`/p/items/${no}`, 'PATCH', { ...ship, finishDate: dayFromNow(9) });
  assert.equal(await count(), 3);

  // Reaching the last stage is a notice; a shipment at the last stage is never "due".
  for (let i = 1; i < STAGES.length; i++) await team(`/p/items/${no}`, 'PATCH', { ...ship, stage: STAGES[i], finishDate: dayFromNow(9) });
  await until(/event: notification\ndata: .*"kind":"finalized"/);
  r = await cb('/p/notifications');
  assert.equal((r.body as unknown as Notices).items[0].kind, 'finalized');
  await team(`/p/items/${no}`, 'PATCH', { ...ship, stage: STAGES.at(-1), finishDate: dayFromNow(1) });
  assert.equal(await count(), 4);
  // Every stage in between was a notice of its own.
  const moves = ((await cb('/p/notifications')).body as unknown as Notices).items.filter((n) => n.title === 'BELL0000001' && n.kind === 'stage');
  assert.equal(moves.length, STAGES.length - 2);
  assert.equal(moves.at(-1)!.text, 'BELL0000001 is currently in stage 2 export customs clearance.');

  // Read state is each person's own: B reads one, then all; A's are untouched.
  const before = ((await cb('/p/notifications')).body as unknown as Notices).unread;
  const first = ((await cb('/p/notifications')).body as unknown as Notices).items[0];
  r = await cb('/p/notifications/read', 'POST', { id: first.id });
  assert.equal((r.body as unknown as Notices).unread, before - 1);
  r = await cb('/p/notifications/read', 'POST', {});
  assert.equal((r.body as unknown as Notices).unread, 0);
  assert.ok(((await ca('/p/notifications')).body as unknown as Notices).unread >= 4);
  assert.equal((await cb('/p/notifications/read', 'POST', { id: 999999 })).status, 404);

  // A deleted shipment takes its notices with it.
  await team(`/p/items/${no}`, 'DELETE');
  assert.equal(await count(), 0);
  ctrl.abort();
});

// Days in Dar es Salaam, n days from today.
const darDay = (n: number) => new Date(Date.parse(`${darToday()}T00:00:00Z`) + n * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

test('free days, demurrage and storage: stage days recorded, free days and rates kept, worked out from them', async () => {
  const a = await signIn(ADMIN);
  const c = await signIn(link.code, link.token);
  const ship = { site: 'Maersk', title: 'FREE0000001', info: '', stage: STAGES[0],
    stageLog: [{ stage: STAGES[0], freeDays: 3 }], demurrageRate: { amount: 50, currency: 'USD' }, storageRate: { amount: 20000, currency: 'TZS' } };
  let r = await a('/p/items', 'POST', ship);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  let it = r.body.items.find((i) => i.title === 'FREE0000001')!;
  // A new shipment begins its first stage today.
  assert.deepEqual(it.stageLog, [{ stage: STAGES[0], enteredOn: darToday(), freeDays: 3 }]);
  assert.deepEqual([it.demurrageRate, it.storageRate], [{ amount: 50, currency: 'USD' }, { amount: 20000, currency: 'TZS' }]);

  // Moving on: the next stage begins today; the first one's day and free days can be corrected.
  r = await a(`/p/items/${it.no}`, 'PATCH', { ...ship, stage: STAGES[1], stageLog: [{ stage: STAGES[0], enteredOn: darDay(-10), freeDays: 4 }],
    demurrageRate: { amount: 60, currency: 'USD' } });
  it = item(r.body, it.no);
  assert.deepEqual(it.stageLog.map((e) => [e.enteredOn, e.freeDays]), [[darDay(-10), 4], [darToday(), null]]);
  // 10 days at stage 1 with 4 free: 6 days over, at USD 60 and TZS 20,000 a day.
  const f = fees(it, darToday());
  assert.deepEqual([f.daysOver, f.demurrage, f.storage], [6, { amount: 360, currency: 'USD' }, { amount: 120000, currency: 'TZS' }]);
  // RAI sees the same numbers.
  assert.deepEqual(item((await c('/p')).body, it.no).stageLog, it.stageLog);
  assert.match(it.history![0].detail, /Free days at Origin & Port Loading: 3 → 4/);
  assert.match(it.history![0].detail, /Cost of Demurrage Per Day: USD 50 a day → USD 60 a day/);

  // What is checked: whole free days, no start after today, a known currency.
  assert.equal((await a(`/p/items/${it.no}`, 'PATCH', { ...ship, stage: STAGES[1], stageLog: [{ stage: STAGES[1], freeDays: -1 }] })).status, 400);
  assert.equal((await a(`/p/items/${it.no}`, 'PATCH', { ...ship, stage: STAGES[1], stageLog: [{ stage: STAGES[1], freeDays: 2.5 }] })).status, 400);
  assert.equal((await a(`/p/items/${it.no}`, 'PATCH', { ...ship, stage: STAGES[1], stageLog: [{ stage: STAGES[1], enteredOn: darDay(2) }] })).status, 400);
  assert.equal((await a(`/p/items/${it.no}`, 'PATCH', { ...ship, stage: STAGES[1], demurrageRate: { amount: 5, currency: 'EUR' } })).status, 400);

  // Free days at the current stage running out is a notice, once.
  r = await a(`/p/items/${it.no}`, 'PATCH', { ...ship, stage: STAGES[1], stageLog: [{ stage: STAGES[1], enteredOn: darDay(-5), freeDays: 2 }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await a(`/p/items/${it.no}`, 'PATCH', { ...ship, stage: STAGES[1], info: 'Again' });
  const notes = ((await c('/p/notifications')).body as unknown as Notices).items.filter((n) => n.title === 'FREE0000001' && n.kind === 'free_days');
  assert.equal(notes.length, 1);
  assert.match(notes[0].text, /^Free days at Export Customs Clearance ran out on /);

  // Going back a stage drops the later stage's day.
  r = await a(`/p/items/${it.no}`, 'PATCH', { ...ship, stage: STAGES[0] });
  assert.equal(item(r.body, it.no).stageLog.length, 1);
  assert.equal(get(db, 'SELECT COUNT(*) AS n FROM item_stages WHERE item_id = (SELECT id FROM items WHERE title = ?)', 'FREE0000001').n, 1);
});

test('spreadsheet upload: every row checked first, then the good rows saved together', async () => {
  const a = await signIn(ADMIN);
  const c = await signIn(link.code, link.token);
  const before = item((await a('/p')).body, 1);
  const rowsIn = [
    { row: 2, title: 'XLS0000001', site: 'maersk', stage: '5', startDate: '2026-11-01', freeDays: '5', demurrage: '90', storage: '40', taxes: '24,400', lineCharge: '385' },
    { row: 3, title: 'MSKU0000001', info: 'Updated from Excel' },
    { row: 4, title: 'XLS0000002', site: 'Evergreen Line', stage: 'receiving' },
    { row: 5, title: '', site: 'Maersk' },
    { row: 6, title: 'XLS0000003', site: 'Maersk', stage: 'Docking' },
    { row: 7, title: 'xls0000001', site: 'Maersk' },
    { row: 8, title: 'XLS0000004', site: 'Maersk', eta: '20/11/2026' },
    { row: 9, title: 'XLS0000005', site: 'PIL (Pacific International Lines)', taxes: '1000', currency: 'tzs' },
    { row: 10, title: 'XLS0000006', site: 'Maersk', currency: 'EUR' }
  ];
  // Checking saves nothing.
  let r = await a('/p/items/import', 'POST', { rows: rowsIn });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const check = r.body as unknown as ImportResult;
  assert.deepEqual(check.rows.map((x) => x.action), ['add', 'update', 'add', 'error', 'error', 'error', 'error', 'add', 'error']);
  // Another spelling of a line on the list is that line, not a new one.
  assert.equal(check.rows[7].newLine, null);
  assert.match(check.rows[8].error!, /Currency must be TZS, USD or KES/);
  assert.deepEqual(check.rows[1].changes, [`Status: ${before.info} → Updated from Excel`]);
  assert.equal(check.rows[2].newLine, 'Evergreen Line');
  assert.match(check.rows[4].error!, /No stage called “Docking”/);
  assert.match(check.rows[5].error!, /on an earlier row too/);
  assert.match(check.rows[6].error!, /ETA must be a date/);
  assert.ok(!(await a('/p')).body.items.some((i) => i.title === 'XLS0000001'));
  assert.equal((await c('/p/items/import', 'POST', { rows: rowsIn })).status, 403);
  assert.equal((await a('/p/items/import', 'POST', { rows: [] })).status, 400);

  // Saving: the good rows go in; the rest are skipped.
  r = await a('/p/items/import', 'POST', { rows: rowsIn, commit: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.import.imported, { added: 3, updated: 1, skipped: 5 });
  const added = r.body.items.find((i) => i.title === 'XLS0000001')!;
  // A row may start at any stage; its start date is the day that stage began, with its free days.
  assert.deepEqual([added.site, added.stage, added.startDate], ['Maersk', STAGES[4], '2026-11-01']);
  assert.deepEqual(added.stageLog.map((e) => [e.enteredOn, e.freeDays]), [[null, null], [null, null], [null, null], [null, null], ['2026-11-01', 5]]);
  assert.deepEqual([added.demurrageRate, added.storageRate], [{ amount: 90, currency: 'USD' }, { amount: 40, currency: 'USD' }]);
  assert.deepEqual(added.charges, [
    { name: 'Taxes and duties', amount: 24400, currency: 'USD', kind: 'tax' },
    { name: 'Shipping line charge', amount: 385, currency: 'USD', kind: 'line' }
  ]);
  const pil = r.body.items.find((i) => i.title === 'XLS0000005')!;
  assert.deepEqual([pil.site, pil.charges[0].currency], ['Pacific International Lines (PIL)', 'TZS']);
  // Without a start date, the stage it was put at begins today.
  assert.equal(r.body.items.find((i) => i.title === 'XLS0000002')!.stageLog.at(-1)!.enteredOn, darToday());
  assert.ok(r.body.sites.includes('Evergreen Line'));
  // The update kept everything the row left empty.
  const updated = item(r.body, 1);
  assert.deepEqual([updated.info, updated.site, updated.stage, updated.charges], ['Updated from Excel', before.site, before.stage, before.charges]);
  assert.equal(r.body.activity.find((x) => x.action === 'Uploaded a spreadsheet')!.detail, '3 shipments added, 1 updated, 5 rows skipped');

  // Uploading the same amounts again changes nothing; a new amount replaces the old one.
  r = await a('/p/items/import', 'POST', { rows: [{ row: 2, title: 'XLS0000001', taxes: '24400', lineCharge: '400' }] });
  assert.deepEqual((r.body as unknown as ImportResult).rows[0].changes,
    ['Shipping line charge (line): USD 385 → USD 400']);
});

test('update emails: clients hear how shipments move, the team hears stage moves, both hear every change and the charges; one email each; each can turn them off', async () => {
  const mail = fakeMail();
  try {
    const a = await signIn(ADMIN);
    await sendQueuedMail();
    db.prepare("INSERT INTO client_people (link_id, email, code) VALUES (?, 'ops@rai.example.test', '731001')").run(link.id);
    db.prepare("INSERT INTO client_people (link_id, email, code, notify) VALUES (?, 'quiet@rai.example.test', '731002', 0)").run(link.id);
    db.prepare("INSERT INTO team_members (project_id, email, code) VALUES (?, 'ops@sas.example.test', '731003')").run(pid);
    mail.sent.length = 0;

    const ship = { site: 'Maersk', title: 'MAIL0000001', info: '', stage: STAGES[0] };
    let r = await a('/p/items', 'POST', ship);
    const no = r.body.items.find((i) => i.title === 'MAIL0000001')!.no;
    await a(`/p/items/${no}`, 'PATCH', { ...ship, stage: STAGES[1], stageLog: [{ stage: STAGES[1], enteredOn: darDay(-4), freeDays: 1 }] });
    // The cargo's place typed while the move is still waiting: the move's notice says it, no second one.
    await a(`/p/items/${no}`, 'PATCH', { ...ship, stage: STAGES[1], location: 'port Dar-Es-Salaam' });
    const item = get(db, "SELECT id FROM items WHERE title = 'MAIL0000001'");
    assert.equal(get(db, "SELECT COUNT(*) AS n FROM notifications WHERE item_id = ? AND kind = 'stage'", item.id).n, 1);
    // Nothing goes until the wait is over; then one email per person.
    assert.equal(mail.sent.length, 0);
    await sendQueuedMail();
    const to = (email: string) => mail.sent.filter((m) => m.to[0].email === email);
    assert.equal(to('ops@rai.example.test').length, 1);
    const client = to('ops@rai.example.test')[0];
    // One section per shipment: where the cargo is now, its line, then what happened, oldest first.
    assert.equal(client.subject, 'Shipment update: MAIL0000001');
    assert.match(client.text, /^Hello,\n\nHere is the latest on your shipment with SAS Logistics\.\n\nMAIL0000001 is currently in stage 2 export customs clearance port Dar-Es-Salaam\.\nShipping line: Maersk\n  • New shipment on Maersk\.\n/);
    assert.equal(client.text.match(/is currently in stage/g)!.length, 1);
    assert.match(client.text, /Kind regards,\nSAS Logistics/);
    // Every other change, free days running out and the day's charges reach RAI and the team alike.
    assert.match(client.text, /  • Free days at Export Customs Clearance: 1\n/);
    assert.doesNotMatch(client.text, /—/);
    assert.match(client.text, /  • Free days at Export Customs Clearance ran out on .*\. Demurrage and storage now add up each day\./);
    assert.match(client.text, /  • 4 days over the free days at Export Customs Clearance\. No daily rate is set for demurrage or storage\./);
    assert.equal(to('quiet@rai.example.test').length, 0);
    const team = to('ops@sas.example.test');
    assert.equal(team.length, 1);
    assert.match(team[0].text, /  • Free days at Export Customs Clearance ran out/);
    assert.match(team[0].text, /4 days over the free days/);
    // The team hears the stage move too (its section opens with where the cargo is now);
    // a new shipment stays RAI's news.
    assert.match(team[0].text, /MAIL0000001 is currently in stage 2 export customs clearance port Dar-Es-Salaam\./);
    assert.doesNotMatch(team[0].text, /New shipment/);

    // A rate typed in: the change says so, and tomorrow's charges carry the amounts. Charges are once a day.
    mail.sent.length = 0;
    await a(`/p/items/${no}`, 'PATCH', { ...ship, stage: STAGES[1], location: 'port Dar-Es-Salaam', demurrageRate: { amount: 90, currency: 'USD' }, info: 'At the port' });
    await sendQueuedMail();
    assert.match(to('ops@rai.example.test')[0].text, /  • Status: At the port\n  • Cost of Demurrage Per Day: USD 90 a day/);
    assert.equal(get(db, "SELECT COUNT(*) AS n FROM notifications WHERE item_id = ? AND kind = 'charges'", item.id).n, 1);
    db.prepare("UPDATE notifications SET dedupe = 'charges:old' WHERE item_id = ? AND kind = 'charges'").run(item.id);
    await a(`/p/items/${no}`, 'PATCH', { ...ship, stage: STAGES[1], location: 'port Dar-Es-Salaam', demurrageRate: { amount: 90, currency: 'USD' }, info: 'At the port' });
    const charges = get(db, "SELECT text FROM notifications WHERE item_id = ? AND kind = 'charges' ORDER BY id DESC LIMIT 1", item.id);
    assert.equal(charges.text, '4 days over the free days at Export Customs Clearance. Demurrage USD 360 and storage (no rate set) so far.');

    // A document added reaches RAI too; the team member who added it is not told of their own change.
    await sendQueuedMail();
    mail.sent.length = 0;
    const login = await fetch(`${url}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: '731003' }) });
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    const up = await fetch(`${url}/api/p/items/${no}/files`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/octet-stream', 'x-file-name': 'BL 9.pdf', 'x-file-type': 'application/pdf', 'x-file-kind': 'bl' },
      body: Buffer.from('%PDF-1.4 bl')
    });
    assert.equal(up.status, 200);
    await sendQueuedMail();
    assert.match(to('ops@rai.example.test')[0].text, /  • Added to Bill of Lading: BL 9\.pdf/);
    assert.equal(to('ops@sas.example.test').length, 0);

    // Once that email has gone, a new place for the cargo is an update of its own.
    mail.sent.length = 0;
    await a(`/p/items/${no}`, 'PATCH', { ...ship, stage: STAGES[1], location: 'Kahama staging post' });
    await sendQueuedMail();
    assert.match(to('ops@rai.example.test')[0].text, /MAIL0000001 is currently in stage 2 export customs clearance Kahama staging post\./);

    // Turned off, nothing more goes to them.
    const person = get(db, "SELECT id FROM client_people WHERE email = 'ops@rai.example.test'");
    r = await a(`/p/links/${link.id}/people/${person.id}/notify`, 'POST', { on: false });
    assert.equal(r.body.links.find((l) => l.id === link.id)!.people.find((p) => p.id === person.id)!.notify, false);
    r = await a('/p/team/notify', 'POST', { email: 'ops@sas.example.test', on: false });
    assert.equal(r.body.team.find((m) => m.email === 'ops@sas.example.test')!.notify, false);
    mail.sent.length = 0;
    await a(`/p/items/${no}`, 'PATCH', { ...ship, stage: STAGES[2] });
    await sendQueuedMail();
    assert.deepEqual(mail.sent.map((m) => m.to[0].email).filter((e) => e.endsWith('.example.test')), []);
  } finally {
    mail.restore();
    db.prepare("DELETE FROM client_people WHERE email LIKE '%@rai.example.test'").run();
    db.prepare("DELETE FROM team_members WHERE email = 'ops@sas.example.test'").run();
  }
});

test('exchange rates: USD, KES and TZS fetched once, kept, refreshed after two days; a failure keeps the last ones', async () => {
  const local = openDb(':memory:');
  try {
    const asked: string[] = [];
    let answer: unknown = { result: 'success', time_last_update_unix: 1763000000, conversion_rates: { USD: 1, KES: 129.2, TZS: 2450.5, EUR: 0.86 } };
    const fake = (async (u: string | URL | Request) => { asked.push(String(u)); return new Response(JSON.stringify(answer)); }) as typeof fetch;
    assert.equal(await refreshFx(local, '', fake), false);
    assert.equal(asked.length, 0);
    assert.equal(await refreshFx(local, 'k-123', fake), true);
    assert.equal(asked[0], 'https://v6.exchangerate-api.com/v6/k-123/latest/USD');
    const fx = fxRates(local)!;
    assert.deepEqual(fx.rates, { USD: 1, KES: 129.2, TZS: 2450.5 });
    assert.equal(fx.sourceUpdatedAt, new Date(1763000000 * 1000).toISOString());

    // The app fetches nothing while the rates are under two days old; once older, it fetches again.
    startFx(local, 'k-123', fake);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(asked.length, 1);
    local.prepare('UPDATE fx_rates SET fetched_at = ?').run(new Date(Date.now() - FX_EVERY_MS - 1000).toISOString());
    answer = { result: 'error', 'error-type': 'invalid-key' };
    startFx(local, 'k-123', fake);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(asked.length, 2);
    // Refused: the last rates stay.
    assert.deepEqual(fxRates(local)!.rates, { USD: 1, KES: 129.2, TZS: 2450.5 });
  } finally {
    local.close();
  }
});

test('public tracking: anyone with a tracking ID sees progress, never money, documents or the truck', async () => {
  const a = await signIn(ADMIN);
  const r = await a('/p/items', 'POST', {
    site: 'Maersk', title: 'TRACK-TEST', info: 'Loading at Busan', stage: STAGES[0], location: 'port Dar-Es-Salaam', eta: '2026-12-20',
    charges: [{ name: 'Import duty', amount: 900, currency: 'USD', kind: 'tax' }], demurrageRate: { amount: 100, currency: 'USD' }
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const it = (await a('/p')).body.items.find((i) => i.title === 'TRACK-TEST')!;
  assert.match(it.trackCode, /^[0-9A-F]{10}$/);
  // Shipments that were there before the column was added have one too, and no two share one.
  const codes = rows(db, 'SELECT track_code FROM items').map((x) => x.track_code);
  assert.ok(codes.every((c) => /^[0-9A-F]{10}$/.test(c)));
  assert.equal(new Set(codes).size, codes.length);

  // No session; the ID is read in any case, with or without SAS and dashes, O typed for 0.
  const anyone = browser();
  const typed = `sas-${it.trackCode.slice(0, 5)}-${it.trackCode.slice(5)}`.toLowerCase().replace(/0/g, 'o');
  const t = await anyone(`/track/${encodeURIComponent(typed)}`);
  assert.equal(t.status, 200, JSON.stringify(t.body));
  const body = t.body as unknown as Record<string, unknown>;
  assert.equal(body.consignment, 'TRACK-TEST');
  assert.equal(body.stage, STAGES[0]);
  assert.equal(body.location, 'port Dar-Es-Salaam');
  assert.equal((body.log as unknown[]).length, 1);
  for (const k of ['charges', 'demurrageRate', 'storageRate', 'exitPlate', 'exitContainer', 'exitTag', 'files', 'events', 'no']) assert.ok(!(k in body), k);
  assert.ok(!JSON.stringify(body).includes('freeDays'));
  assert.ok(!JSON.stringify(body).includes('Import duty'));
  assert.equal(body.code, it.trackCode);

  // The consignment number finds it too, in any case and without its dashes, but the answer
  // leaves the tracking ID out: a consignment number never hands out the private link.
  const byName = await anyone('/track/track%20test');
  assert.equal(byName.status, 200, JSON.stringify(byName.body));
  const named = byName.body as unknown as Record<string, unknown>;
  assert.equal(named.consignment, 'TRACK-TEST');
  assert.equal(named.code, '');

  assert.equal((await anyone('/track/NOPE')).status, 404);
  // A deleted shipment stops answering at once.
  assert.equal((await a(`/p/items/${it.no}`, 'DELETE')).status, 200);
  assert.equal((await anyone(`/track/${it.trackCode}`)).status, 404);
});

test('public tracking: IDs that match nothing pause the address after 30 tries', async () => {
  const local = openDb(':memory:');
  const p = Number(local.prepare("INSERT INTO projects (title) VALUES ('T')").run().lastInsertRowid);
  local.prepare('INSERT INTO items (project_id, no, site, title, info, stage, pct) VALUES (?, 1, ?, ?, ?, ?, 7)').run(p, 'MSC', 'LOCK-TEST', '', STAGES[0]);
  const code = get(local, 'SELECT track_code FROM items').track_code as string;
  const s = createApp(local).listen(0);
  await new Promise((r) => s.once('listening', r));
  const base = `http://127.0.0.1:${(s.address() as AddressInfo).port}/api/track/`;
  try {
    for (let i = 0; i < 30; i++) assert.equal((await fetch(`${base}AAAAAAAAA${i % 10}`)).status, 404);
    const locked = await fetch(base + code);
    assert.equal(locked.status, 429);
    assert.match(((await locked.json()) as { message: string }).message, /Try again in 15 minutes/);
  } finally {
    s.closeAllConnections();
    s.close();
    local.close();
  }
});

test('public tracking: a container or B/L number on no shipment is looked up with the carrier through Ship24', async () => {
  const sent: Row[] = [];
  let events: Row[] = [{ status: 'Discharged', occurrenceDatetime: '2026-11-20T09:00:00', location: 'Dar es Salaam, TZ', courierCode: 'maersk', statusMilestone: 'available_for_pickup', order: 1 }];
  ship24 = async (u, init) => {
    sent.push({ path: u.replace('https://api.ship24.com/public/v1', ''), body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify({ data: { trackings: [{
      shipment: { statusMilestone: events.length ? 'available_for_pickup' : null, originCountryCode: 'CN', destinationCountryCode: 'TZ', delivery: {} },
      events, statistics: { timestamps: {} }
    }] } }), { status: 201 });
  };
  const anyone = browser();
  const r = await anyone('/track/mrku-555 5555');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const t = r.body as unknown as Row;
  assert.equal(t.kind, 'carrier');
  assert.equal(t.number, 'MRKU5555555');
  assert.equal(t.voyage.status, 'ARRIVED');
  assert.equal(t.voyage.carrier, 'Maersk');
  // Sent by the number alone, with the carrier its prefix names.
  assert.deepEqual(sent, [{ path: '/tracking/search', body: { trackingNumber: 'MRKU5555555', courierCode: ['maersk'] } }]);
  // Asked again within half an hour: the same answer, no second call.
  assert.equal((await anyone('/track/MRKU5555555')).status, 200);
  assert.equal(sent.length, 1);

  // The carrier has nothing for it: no match, as before.
  events = [];
  const none = await anyone('/track/HLCUSHA2601234');
  assert.equal(none.status, 404);
  assert.equal(none.body.error, 'carrier_not_found');
  assert.equal(sent.length, 2);
  // A SAS tracking ID that matches nothing, or a word, never goes to Ship24.
  assert.equal((await anyone('/track/SAS-00000-00000')).status, 404);
  assert.equal((await anyone('/track/hello')).status, 404);
  assert.equal(sent.length, 2);
});

test('live tracking: looked up with Ship24 by the container number, only when the team asks', async () => {
  const calls: { method: string; path: string; auth: string | null; body: Row | null }[] = [];
  const tracking = {
    shipment: { statusMilestone: 'in_transit', originCountryCode: 'CN', destinationCountryCode: 'TZ', delivery: { estimatedDeliveryDate: '2026-12-12T08:00:00Z' } },
    // Newest first, as Ship24 sends them.
    events: [
      { status: 'VESSEL DEPARTURE', occurrenceDatetime: '2026-11-03T06:00:00', location: 'Shanghai, CN', courierCode: 'maersk', statusMilestone: 'in_transit', statusCode: 'transit_origin_country_departure', order: 2 },
      { status: 'Gate in', occurrenceDatetime: '2026-10-31T08:00:00', location: 'Shanghai, CN', courierCode: 'maersk', statusMilestone: 'info_received', statusCode: null, order: 1 }
    ],
    statistics: { timestamps: { inTransitDatetime: '2026-11-03T06:00:00', deliveredDatetime: null } }
  };
  let answer = () => new Response(JSON.stringify({ data: { trackings: [tracking] } }), { status: 201 });
  ship24 = async (u, init) => {
    const path = u.replace('https://api.ship24.com/public/v1', '');
    calls.push({ method: init?.method || 'GET', path, auth: new Headers(init?.headers).get('Authorization'), body: init?.body ? JSON.parse(String(init.body)) : null });
    if (path === '/tracking/search') return answer();
    return new Response('{}', { status: 404 });
  };
  const a = await signIn(ADMIN);
  const r = await a('/p/items', 'POST', { site: 'Maersk', title: 'MSKU7654321', blNumber: 'maeu 260123456', stage: STAGES[0] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  let it = (await a('/p')).body.items.find((i) => i.title === 'MSKU7654321')!;
  assert.equal(it.blNumber, 'MAEU260123456');
  assert.equal(it.voyage, null);
  assert.deepEqual(it.liveTrack, { by: { bl: 'MAEU260123456', container: 'MSKU7654321' }, courier: 'maersk', error: null, checkedAt: null });
  // Nothing is asked until the team presses the button.
  assert.equal(calls.length, 0);
  // A B/L number is letters and digits.
  assert.equal((await a(`/p/items/${it.no}`, 'PATCH', { site: it.site, title: it.title, stage: it.stage, blNumber: 'B/L #12' })).status, 400);

  // Looked up: one search, by the container number with Maersk's Ship24 code; nothing registered.
  const looked = await a(`/p/items/${it.no}/live`, 'POST');
  assert.equal(looked.status, 200, JSON.stringify(looked.body));
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { method: 'POST', path: '/tracking/search', auth: 'Bearer s24-test-key', body: { trackingNumber: 'MSKU7654321', courierCode: ['maersk'] } });
  it = item(looked.body, it.no);
  assert.ok(it.liveTrack.checkedAt);
  const v = it.voyage!;
  assert.equal(v.status, 'IN_TRANSIT');
  assert.equal(v.carrier, 'Maersk');
  assert.equal(v.vessel, null);
  assert.equal(v.position, null);
  assert.deepEqual(v.from, { name: 'Shanghai, CN', country: 'China', date: '2026-11-03T06:00:00', actual: true });
  // Not delivered yet: the destination country and the estimated day.
  assert.deepEqual(v.to, { name: 'Tanzania', country: null, date: '2026-12-12T08:00:00Z', actual: false });
  // Oldest first, capitals made a sentence.
  assert.deepEqual(v.events.map((e) => [e.label, e.place]), [['Gate in', 'Shanghai, CN'], ['Vessel departure', 'Shanghai, CN']]);
  assert.match(it.history[0].action, /Looked up with Ship24/);

  // Each press is one more lookup.
  assert.equal((await a(`/p/items/${it.no}/live`, 'POST')).status, 200);
  assert.equal(calls.length, 2);

  // The public page has the results, without the B/L number, and never asks Ship24 itself.
  const t = await browser()(`/track/${it.trackCode}`);
  const pub = (t.body as unknown as { voyage: Row }).voyage;
  assert.equal(pub.status, 'IN_TRANSIT');
  assert.ok(!JSON.stringify(t.body).includes('MAEU260123456'));
  assert.equal(calls.length, 2);

  // A number the carrier does not know: said as such.
  answer = () => new Response(JSON.stringify({ data: { trackings: [{ shipment: { statusMilestone: null }, events: [], statistics: { timestamps: {} } }] } }), { status: 201 });
  const unknown = await a(`/p/items/${it.no}/live`, 'POST');
  assert.equal(item(unknown.body, it.no).voyage!.status, 'UNTRACKED');

  // Results belong to the number: a new B/L keeps them (the container is looked up), a new container clears them.
  const newBl = await a(`/p/items/${it.no}`, 'PATCH', { site: it.site, title: it.title, stage: it.stage, blNumber: 'MAEU260999999' });
  assert.equal(newBl.status, 200, JSON.stringify(newBl.body));
  assert.ok(item(newBl.body, it.no).voyage);
  const moved = await a(`/p/items/${it.no}`, 'PATCH', { site: it.site, title: 'MSKU1111111', stage: it.stage, blNumber: 'MAEU260999999' });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal(item(moved.body, it.no).voyage, null);
  assert.equal(item(moved.body, it.no).liveTrack.checkedAt, null);

  // The plan has no lookups left: said plainly and kept on the shipment; nothing else saved.
  answer = () => new Response(JSON.stringify({ errors: [{ code: 'quota_limit_reached', message: 'Quota reached' }], data: null }), { status: 403 });
  const broke = await a(`/p/items/${it.no}/live`, 'POST');
  assert.equal(broke.status, 402);
  assert.match(broke.body.message, /no lookups left/);
  const after = (await a('/p')).body.items.find((i) => i.title === 'MSKU1111111')!;
  assert.match(after.liveTrack.error!, /no lookups left/);
  assert.equal(after.voyage, null);

  // A line Ship24 does not list has no courier code; nothing to look up by: the team is told what to add.
  const none = await a('/p/items', 'POST', { site: 'MSC (Mediterranean Shipping Company)', title: 'SHP/2026/0627', stage: STAGES[0] });
  assert.equal(none.status, 200);
  const n = (await a('/p')).body.items.find((i) => i.title === 'SHP/2026/0627')!;
  assert.equal(n.liveTrack.courier, null);
  const refused = await a(`/p/items/${n.no}/live`, 'POST');
  assert.equal(refused.status, 400);
  assert.match(refused.body.message, /B\/L number or a container number/);

  // The public page finds a shipment by its consignment number (slashes and all) or B/L number.
  const anyone = browser();
  const bySlash = await anyone(`/track/${encodeURIComponent('shp/2026/0627')}`);
  assert.equal(bySlash.status, 200, JSON.stringify(bySlash.body));
  assert.equal((bySlash.body as unknown as Row).consignment, 'SHP/2026/0627');
  const byBl = await anyone('/track/maeu260999999');
  assert.equal(byBl.status, 200, JSON.stringify(byBl.body));
  assert.equal((byBl.body as unknown as Row).consignment, 'MSKU1111111');
});
