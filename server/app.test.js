import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, createClientLink, DAY } from './db.js';
import { createApp } from './app.js';

const ADMIN = 'R-200288';
let server, url, db, pid, link;

before(async () => {
  db = openDb(':memory:');
  ({ lastInsertRowid: pid } = db.prepare("INSERT INTO projects (title) VALUES ('Test')").run());
  const ins = db.prepare('INSERT INTO items (project_id, no, site, title, info, stage, pct, status, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  ins.run(pid, 1, 'Kabras', 'Yard plan', 'Plan done', 'Submitted', 90, 'awaiting', 1);
  ins.run(pid, 2, 'Kabras', 'Cameras', 'Installing', 'In progress', 40, 'draft', 0);
  link = createClientLink(db, pid, { label: 'Kabras team' });
  server = createApp(db).listen(0);
  await new Promise((r) => server.once('listening', r));
  url = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.closeAllConnections(); server.close(); });

test('production startup resets the team inbox once while retaining client messages', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pm-inbox-reset-'));
  const file = join(dir, 'project.db');
  const previousEnv = process.env.NODE_ENV;
  let localDb;
  try {
    process.env.NODE_ENV = 'test';
    localDb = openDb(file);
    const { lastInsertRowid: projectId } = localDb.prepare("INSERT INTO projects (title) VALUES ('Reset test')").run();
    const client = createClientLink(localDb, projectId, { label: 'Reset client' });
    const batch = 'reset-test';
    localDb.prepare("INSERT INTO messages (project_id, link_id, author, text, batch) VALUES (?, ?, 'client', 'Old thread message', ?)")
      .run(projectId, client.id, batch);
    localDb.prepare("INSERT INTO messages (project_id, link_id, author, text, batch) VALUES (?, NULL, 'team', 'Old broadcast', ?)")
      .run(projectId, `${batch}-all`);
    const through = localDb.prepare('SELECT MAX(id) AS id FROM messages WHERE project_id = ?').get(projectId).id;
    localDb.close();
    localDb = null;

    process.env.NODE_ENV = 'production';
    localDb = openDb(file);
    assert.deepEqual(localDb.prepare('SELECT thread, through_message_id FROM chat_inbox_reset_threads WHERE project_id = ? ORDER BY thread')
      .all(projectId).map((row) => [row.thread, row.through_message_id]), [
      [String(client.id), through],
      ['all', through]
    ]);
    assert.equal(localDb.prepare('SELECT COUNT(*) AS n FROM messages WHERE project_id = ?').get(projectId).n, 2);

    localDb.prepare("INSERT INTO messages (project_id, link_id, author, text, batch) VALUES (?, ?, 'client', 'New message', 'new')")
      .run(projectId, client.id);
    const later = localDb.prepare('SELECT MAX(id) AS id FROM messages WHERE project_id = ?').get(projectId).id;
    localDb.close();
    localDb = null;
    localDb = openDb(file);
    assert.equal(localDb.prepare('SELECT through_message_id FROM chat_inbox_reset_threads WHERE project_id = ? AND thread = ?')
      .get(projectId, String(client.id)).through_message_id, through);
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
  return async (path, method = 'GET', body) => {
    const res = await fetch(`${url}/api${path}`, {
      method,
      headers: { ...(method === 'GET' ? {} : { 'content-type': 'application/json' }), ...(cookie ? { cookie } : {}) },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {})
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0].endsWith('=') ? '' : set.split(';')[0];
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  };
}
const item = (snap, no) => snap.items.find((i) => i.no === no);
const signIn = async (code, token) => {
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

test('a client needs the link and its code', async () => {
  const b = browser();
  assert.equal((await b('/auth/login', 'POST', { code: link.code })).body.error, 'need_link');
  assert.equal((await b('/auth/login', 'POST', { code: 'R-000000', token: link.token })).body.error, 'wrong_code');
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
  const row = r.body.links.find((x) => x.id === l.id);
  assert.equal(row.status, 'active');
  assert.ok(Date.parse(row.expiresAt) > Date.now() + 9 * DAY);
  assert.equal((await c('/auth/login', 'POST', { code: l.code, token: l.token })).status, 200);
});

test('a new code signs the client out and the old code stops working', async () => {
  const l = createClientLink(db, pid, { label: 'Code test' });
  const c = await signIn(l.code, l.token);
  const a = await signIn(ADMIN);
  const r = await a(`/p/links/${l.id}/code`, 'POST');
  const fresh = r.body.links.find((x) => x.id === l.id).code;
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
  assert.ok(Math.abs(Date.parse(l.expiresAt) - (Date.now() + 30 * DAY)) < 60000);
});

test('items expose a stable creation date and advance their last-updated date on edits', async () => {
  const a = await signIn(ADMIN);
  let r = await a('/p/items', 'POST', { site: 'Kabras', title: 'Date test', info: '', stage: 'In progress', pct: 0 });
  const created = item(r.body, 3);
  assert.ok(created.createdAt);
  assert.equal(created.createdAt, created.updatedAt);
  await new Promise((resolve) => setTimeout(resolve, 10));
  r = await a('/p/items/3', 'PATCH', { info: 'Updated', stage: 'Testing', pct: 50 });
  const updated = item(r.body, 3);
  assert.equal(updated.createdAt, created.createdAt);
  assert.ok(Date.parse(updated.updatedAt) > Date.parse(created.updatedAt));
});

test('the team can delete and restore an item without losing its history', async () => {
  const c = await signIn(link.code, link.token);
  const a = await signIn(ADMIN);
  const historyBefore = db.prepare('SELECT COUNT(*) AS n FROM events WHERE item_id = (SELECT id FROM items WHERE project_id = ? AND no = 2)')
    .get(pid).n;

  assert.equal((await c('/p/items/2', 'DELETE')).status, 403);
  let r = await a('/p/items/2', 'DELETE');
  assert.equal(r.status, 200);
  assert.equal(item(r.body, 2), undefined);
  assert.equal(r.body.deletedItems.some((it) => it.no === 2), true);
  assert.equal(item((await c('/p')).body, 2), undefined);
  assert.equal((await c('/p/items/2/read', 'POST')).status, 404);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM events WHERE item_id = (SELECT id FROM items WHERE project_id = ? AND no = 2)')
    .get(pid).n, historyBefore);

  r = await a('/p/items/2/restore', 'POST');
  assert.equal(r.status, 200);
  assert.equal(item(r.body, 2).title, 'Cameras');
  assert.equal(r.body.deletedItems.some((it) => it.no === 2), false);
  assert.equal((await c('/p')).body.items.some((it) => it.no === 2), true);
  assert.equal((await a('/p/items/2/restore', 'POST')).status, 404);

  await a('/p/items', 'POST', { site: 'Kabras', title: 'Expires soon', info: '', stage: 'In progress', pct: 0 });
  await a('/p/items/3', 'DELETE');
  db.prepare("UPDATE items SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ','now', '-31 seconds') WHERE project_id = ? AND no = 3").run(pid);
  r = await a('/p/items/3/restore', 'POST');
  assert.equal(r.status, 404);
  assert.equal(r.body.error, 'not_found');
  r = await a('/p');
  assert.equal(item(r.body, 3), undefined);
  assert.equal(r.body.deletedItems.some((it) => it.no === 3), false);
  assert.equal(db.prepare('SELECT title, deleted_at FROM items WHERE project_id = ? AND no = 3').get(pid).title, '');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM events WHERE item_id = (SELECT id FROM items WHERE project_id = ? AND no = 3)')
    .get(pid).n, 0);
});

test('review flow: decide, undo, request changes, resubmit as version 2', async () => {
  const c = await signIn(link.code, link.token);
  const a = await signIn(ADMIN);
  assert.equal((await c('/p/items/1/decision', 'POST', { decision: 'changes', version: 1, reason: '  ' })).status, 400);
  assert.equal(item((await c('/p/chat/messages', 'POST', { text: 'Question' })).body, 1).status, 'awaiting');
  assert.equal((await c('/p/items/1/decision', 'POST', { decision: 'approved', version: 0 })).body.error, 'stale_version');
  let r = await c('/p/items/1/decision', 'POST', { decision: 'approved', version: 1 });
  assert.equal(item(r.body, 1).status, 'approved');
  r = await c('/p/items/1/undo', 'POST');
  assert.equal(item(r.body, 1).status, 'awaiting');
  await c('/p/items/1/decision', 'POST', { decision: 'changes', version: 1, reason: 'Label the gates' });
  assert.equal((await a('/p/items/1', 'PATCH', { info: 'x', stage: 'Submitted', pct: 90 })).status, 409);
  r = await a('/p/items/1/resubmit', 'POST', { info: 'Gates labelled', stage: 'Submitted', pct: 95, changeNote: 'Gates now labelled' });
  const it = item(r.body, 1);
  assert.deepEqual([it.status, it.version, it.changeNote], ['awaiting', 2, 'Gates now labelled']);
  r = await a('/p/items/2/submit', 'POST', { info: 'Ready', stage: 'Testing', pct: 100 });
  assert.equal(item(r.body, 2).status, 'awaiting');
});

test('a client can reject a version: it needs a reason, can be undone, and the team resubmits', async () => {
  db.prepare("INSERT INTO items (project_id, no, site, title, stage, pct, status, version) VALUES (?, 9, 'Kabras', 'Fence', 'Submitted', 100, 'awaiting', 1)").run(pid);
  const c = await signIn(link.code, link.token);
  const a = await signIn(ADMIN);
  assert.equal((await c('/p/items/9/decision', 'POST', { decision: 'rejected', version: 1 })).status, 400);
  assert.equal((await c('/p/items/9/decision', 'POST', { decision: 'maybe', version: 1, reason: 'x' })).body.error, 'invalid');
  let r = await c('/p/items/9/decision', 'POST', { decision: 'rejected', version: 1, reason: 'Wrong site boundary' });
  assert.equal(item(r.body, 9).status, 'rejected');
  const ev = item(r.body, 9).events.at(-1);
  assert.deepEqual([ev.kind, ev.decision, ev.text], ['decision', 'rejected', 'Wrong site boundary']);
  assert.equal(item((await c('/p/items/9/undo', 'POST')).body, 9).status, 'awaiting');
  await c('/p/items/9/decision', 'POST', { decision: 'rejected', version: 1, reason: 'Wrong site boundary' });
  assert.equal((await a('/p/items/9', 'PATCH', { info: 'x', stage: 'Submitted', pct: 90 })).body.error, 'decided');
  r = await a('/p/items/9/resubmit', 'POST', { info: 'Boundary redrawn', stage: 'Submitted', pct: 100, changeNote: 'New boundary' });
  assert.deepEqual([item(r.body, 9).status, item(r.body, 9).version], ['awaiting', 2]);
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

  const mine = (snap, from) => snap.chat.messages.filter((m) => m.at >= from).map((m) => m.text);
  const since = (await team('/p')).body.chat.messages.find((m) => m.text === 'From A').at;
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

test('unread: messages until the conversation is read; decisions until the item is opened', async () => {
  const a = createClientLink(db, pid, { label: 'Unread A' });
  db.prepare("INSERT INTO items (project_id, no, site, title, status, version) VALUES (?, 51, 'Kabras', 'Unread test', 'awaiting', 1)").run(pid);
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
  // A decision is unread for the team on the item until the item is opened.
  await ca('/p/items/51/decision', 'POST', { decision: 'approved', version: 1 });
  assert.equal(item((await team('/p')).body, 51).unread, 1);
  assert.equal(item((await team('/p/items/51/read', 'POST')).body, 51).unread, 0);
});

test('another client sees a decision only as an outcome and cannot undo it', async () => {
  const a = createClientLink(db, pid, { label: 'Decider' });
  const b = createClientLink(db, pid, { label: 'Bystander' });
  db.prepare("INSERT INTO items (project_id, no, site, title, status, version) VALUES (?, 52, 'Kabras', 'Decision test', 'awaiting', 1)").run(pid);
  const ca = await signIn(a.code, a.token);
  const cb = await signIn(b.code, b.token);
  await ca('/p/items/52/decision', 'POST', { decision: 'changes', version: 1, reason: 'Private reason' });
  const seen = item((await cb('/p')).body, 52).events.find((e) => e.kind === 'decision');
  assert.deepEqual([seen.other, seen.text, seen.decision], [true, '', 'changes']);
  assert.equal((await cb('/p/items/52/undo', 'POST')).body.error, 'not_yours');
  assert.equal((await ca('/p/items/52/undo', 'POST')).status, 200);
});

test('the live stream announces a change without carrying any data', async () => {
  const a = createClientLink(db, pid, { label: 'Stream' });
  const team = await signIn(ADMIN);
  const login = await fetch(`${url}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: a.code, token: a.token }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const ctrl = new AbortController();
  const res = await fetch(`${url}/api/p/stream`, { headers: { cookie }, signal: ctrl.signal });
  assert.match(res.headers.get('content-type'), /^text\/event-stream/);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let seen = '';
  const until = async (re) => { while (!re.test(seen)) seen += dec.decode((await reader.read()).value); };
  // A client hears whether the team is online, and nothing about other clients.
  await until(/event: presence\ndata: (\{.*\})/);
  assert.deepEqual(Object.keys(JSON.parse(seen.match(/event: presence\ndata: (\{.*\})/)[1])), ['team', 'teamSeen']);
  await team('/p/chat/messages', 'POST', { text: 'Ping', to: 'all' });
  await until(/event: change\ndata: \{\}/);
  await team('/p/chat/typing', 'POST', { to: 'all' });
  await until(/event: typing\ndata: \{"stop":false\}/);
  ctrl.abort();
});

test('a page that says goodbye goes offline for the team at once', async () => {
  const a = createClientLink(db, pid, { label: 'Presence' });
  const open = async (code, token, sid) => {
    const r = await fetch(`${url}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, token }) });
    const cookie = r.headers.get('set-cookie').split(';')[0];
    const ctrl = new AbortController();
    const s = await fetch(`${url}/api/p/stream?sid=${sid}`, { headers: { cookie }, signal: ctrl.signal });
    const reader = s.body.getReader();
    let seen = '';
    const dec = new TextDecoder();
    return {
      cookie, ctrl,
      lastPresence: async (pred) => {
        for (;;) {
          const all = [...seen.matchAll(/event: presence\ndata: (\{.*\})/g)].map((m) => JSON.parse(m[1]));
          if (all.length && pred(all[all.length - 1])) return all[all.length - 1];
          seen += dec.decode((await reader.read()).value);
        }
      }
    };
  };
  const team = await open(ADMIN, undefined, 'team-page');
  const client = await open(a.code, a.token, 'client-page');
  const beat = (who, sid, body) => fetch(`${url}/api/p/presence`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: who.cookie }, body: JSON.stringify({ sid, ...body }) });
  await team.lastPresence((p) => p.clients[a.id] === 'online');
  // A hidden or idle page shows as away, and comes back when used again.
  await beat(client, 'client-page', { away: true });
  await team.lastPresence((p) => p.clients[a.id] === 'away');
  await beat(client, 'client-page', { away: false });
  await team.lastPresence((p) => p.clients[a.id] === 'online');
  const before = Date.now();
  await beat(client, 'client-page', { gone: true });
  const p = await team.lastPresence((x) => !x.clients[a.id]);
  assert.equal(p.team, 'online');
  // The moment it left is kept as the client's last active time.
  const seenAt = Date.parse(db.prepare('SELECT last_used_at FROM links WHERE id = ?').get(a.id).last_used_at);
  assert.ok(seenAt >= before - 1000 && seenAt <= Date.now());
  // And the client hears when the team left.
  const back = await open(a.code, a.token, 'client-page-2');
  await beat(team, 'team-page', { gone: true });
  const q = await back.lastPresence((x) => x.team === 'offline');
  assert.ok(Date.parse(q.teamSeen) >= before - 1000);
  team.ctrl.abort();
  client.ctrl.abort();
  back.ctrl.abort();
});

test('the team attaches files; clients open or download them; nothing else can', async () => {
  const team = await signIn(ADMIN);
  const client = await signIn(link.code, link.token);
  const cookieOf = async (code, token) => {
    const r = await fetch(`${url}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, token }) });
    return r.headers.get('set-cookie').split(';')[0];
  };
  const teamCookie = await cookieOf(ADMIN);
  const clientCookie = await cookieOf(link.code, link.token);
  const upload = (cookie, no, name, type, bytes, extra = {}) => fetch(`${url}/api/p/items/${no}/files`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name), 'x-file-type': type, ...extra },
    body: bytes
  });

  const pdf = Buffer.from('%PDF-1.4 site plan');
  let r = await upload(teamCookie, 1, 'Yard plan – rev B.pdf', 'application/pdf', pdf);
  assert.equal(r.status, 200);
  const f = item(await r.json(), 1).files.find((x) => x.name === 'Yard plan – rev B.pdf');
  assert.equal(f.size, pdf.length);
  assert.equal(f.viewable, true);

  // A client sees it on the item and can open it inline or download it.
  const seen = item((await client('/p')).body, 1).files.map((x) => x.id);
  assert.ok(seen.includes(f.id));
  r = await fetch(`${url}/api/p/files/${f.id}`, { headers: { cookie: clientCookie } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/pdf');
  assert.match(r.headers.get('content-disposition'), /^inline;/);
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), pdf);
  r = await fetch(`${url}/api/p/files/${f.id}?download=1`, { headers: { cookie: clientCookie } });
  assert.match(r.headers.get('content-disposition'), /^attachment;.*filename\*=UTF-8''Yard%20plan%20%E2%80%93%20rev%20B\.pdf/);

  // HTML is never shown inline, whatever type it claims.
  r = await upload(teamCookie, 1, 'page.html', 'text/html', Buffer.from('<script>alert(1)</script>'));
  const html = item(await r.json(), 1).files.find((x) => x.name === 'page.html');
  assert.equal(html.viewable, false);
  r = await fetch(`${url}/api/p/files/${html.id}`, { headers: { cookie: clientCookie } });
  assert.equal(r.headers.get('content-type'), 'application/octet-stream');
  assert.match(r.headers.get('content-disposition'), /^attachment;/);

  // Clients cannot upload or remove; uploads need the header; signed-out browsers get nothing.
  assert.equal((await upload(clientCookie, 1, 'x.txt', 'text/plain', Buffer.from('x'))).status, 403);
  assert.equal((await client(`/p/items/1/files/${f.id}`, 'DELETE')).status, 403);
  r = await fetch(`${url}/api/p/items/1/files`, { method: 'POST', headers: { cookie: teamCookie, 'content-type': 'text/plain' }, body: 'x' });
  assert.equal(r.status, 415);
  assert.equal((await fetch(`${url}/api/p/files/${f.id}`)).status, 401);
  assert.equal((await upload(teamCookie, 1, 'empty.txt', 'text/plain', Buffer.alloc(0))).status, 400);

  // Removing it takes it off the item and stops the link working.
  r = await team(`/p/items/1/files/${f.id}`, 'DELETE');
  assert.equal(r.status, 200);
  assert.ok(!item(r.body, 1).files.some((x) => x.id === f.id));
  assert.equal((await fetch(`${url}/api/p/files/${f.id}`, { headers: { cookie: clientCookie } })).status, 404);
});

test('revoking a link while its page is open does not take the server down', async () => {
  const a = createClientLink(db, pid, { label: 'Open page' });
  const team = await signIn(ADMIN);
  const r = await fetch(`${url}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: a.code, token: a.token }) });
  const cookie = r.headers.get('set-cookie').split(';')[0];
  const ctrl = new AbortController();
  const s = await fetch(`${url}/api/p/stream?sid=open-page`, { headers: { cookie }, signal: ctrl.signal });
  const reader = s.body.getReader();
  await reader.read();
  assert.equal((await team(`/p/links/${a.id}/revoke`, 'POST')).status, 200);
  // The broadcasts that follow must skip the closed stream.
  assert.equal((await team('/p/chat/messages', 'POST', { text: 'After revoke', to: 'all' })).status, 200);
  assert.equal((await team('/p')).status, 200);
  ctrl.abort();
});

test('client feedback: notes, links and files, private to that client and the team', async () => {
  const other = createClientLink(db, pid, { label: 'Nzoia team' });
  const cookieOf = async (code, token) => {
    const r = await fetch(`${url}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, token }) });
    return r.headers.get('set-cookie').split(';')[0];
  };
  const c = await signIn(link.code, link.token);
  const o = await signIn(other.code, other.token);
  const a = await signIn(ADMIN);

  // Notes are required; links must be web links, and a bare domain gets https.
  assert.equal((await c('/p/items/2/feedback', 'POST', { text: ' ', links: [] })).status, 400);
  assert.equal((await c('/p/items/2/feedback', 'POST', { text: 'x', links: ['javascript:alert(1)'] })).status, 400);
  assert.equal((await a('/p/items/2/feedback', 'POST', { text: 'x' })).status, 403);
  let r = await c('/p/items/2/feedback', 'POST', { text: 'Use the north gate for deliveries.', links: ['example.com/plan', 'https://example.com/plan'] });
  assert.equal(r.status, 200);
  const fb = item(r.body, 2).feedback.at(-1);
  assert.deepEqual([fb.text, fb.links, fb.mine], ['Use the north gate for deliveries.', ['https://example.com/plan'], true]);

  // A file on the feedback: the client and the team open it, another client cannot.
  const cookie = await cookieOf(link.code, link.token);
  const up = await fetch(`${url}/api/p/items/2/feedback/${fb.id}/files`, {
    method: 'POST', headers: { cookie, 'content-type': 'application/octet-stream', 'x-file-name': 'gate.png', 'x-file-type': 'image/png' }, body: Buffer.from('png')
  });
  assert.equal(up.status, 200);
  const file = item(await up.json(), 2).feedback.at(-1).files[0];
  assert.equal(file.name, 'gate.png');
  assert.equal(item((await c('/p')).body, 2).files.some((f) => f.id === file.id), false, 'feedback files stay out of the review files');
  const get = async (ck) => (await fetch(`${url}/api/p/files/${file.id}`, { headers: { cookie: ck } })).status;
  assert.equal(await get(cookie), 200);
  assert.equal(await get(await cookieOf(ADMIN)), 200);
  assert.equal(await get(await cookieOf(other.code, other.token)), 404);

  // The other client sees none of it; the team sees it labelled, as unread until opened.
  assert.deepEqual(item((await o('/p')).body, 2).feedback, []);
  const seen = item((await a('/p')).body, 2);
  assert.equal(seen.feedback.at(-1).from, 'Kabras team');
  assert.equal(seen.feedbackUnread, 1);
  assert.equal(item((await a('/p/items/2/read', 'POST', { scope: 'feedback' })).body, 2).feedbackUnread, 0);
  assert.equal((await a(`/p/items/2/files/${file.id}`, 'DELETE')).status, 404);

  // Only its author removes it, and its files go with it.
  assert.equal((await o(`/p/items/2/feedback/${fb.id}`, 'DELETE')).status, 404);
  r = await c(`/p/items/2/feedback/${fb.id}`, 'DELETE');
  assert.equal(item(r.body, 2).feedback.length, 0);
  assert.equal(await get(cookie), 404);
});

test('the team reads each client’s chat on its own; feedback has its own unread', async () => {
  const A = createClientLink(db, pid, { label: 'Chat A' });
  const B = createClientLink(db, pid, { label: 'Chat B' });
  db.prepare("INSERT INTO items (project_id, no, site, title, status, version) VALUES (?, 61, 'Kabras', 'Chat test', 'awaiting', 1)").run(pid);
  const ca = await signIn(A.code, A.token);
  const cb = await signIn(B.code, B.token);
  const team = await signIn(ADMIN);
  await ca('/p/chat/messages', 'POST', { text: 'From A' });
  await cb('/p/chat/messages', 'POST', { text: 'From B' });
  await cb('/p/items/61/feedback', 'POST', { text: 'Feedback from B' });
  let snap = (await team('/p')).body;
  assert.deepEqual([snap.chat.threadUnread[A.id], snap.chat.threadUnread[B.id], item(snap, 61).feedbackUnread], [1, 1, 1]);
  assert.equal((await team('/p/chat/read', 'POST', {})).status, 400);
  snap = (await team('/p/chat/read', 'POST', { thread: A.id })).body;
  assert.deepEqual([snap.chat.threadUnread[A.id], snap.chat.threadUnread[B.id], item(snap, 61).feedbackUnread], [undefined, 1, 1]);
  assert.equal(item((await team('/p/items/61/read', 'POST', { scope: 'feedback' })).body, 61).feedbackUnread, 0);
});

test('one message to several clients: each gets a private copy, files travel with it', async () => {
  const A = createClientLink(db, pid, { label: 'Group A' });
  const B = createClientLink(db, pid, { label: 'Group B' });
  const C = createClientLink(db, pid, { label: 'Group C' });
  const cookieOf = async (code, token) => {
    const r = await fetch(`${url}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, token }) });
    return r.headers.get('set-cookie').split(';')[0];
  };
  const stage = (cookie, name) => fetch(`${url}/api/p/chat/files`, {
    method: 'POST', headers: { cookie, 'content-type': 'application/octet-stream', 'x-file-name': name, 'x-file-type': 'image/png' }, body: Buffer.from('png')
  });
  const open = async (id, code, token) => (await fetch(`${url}/api/p/chat/files/${id}`, { headers: { cookie: await cookieOf(code, token) } })).status;
  const team = await signIn(ADMIN);
  const teamCookie = await cookieOf(ADMIN);
  const ca = await signIn(A.code, A.token);
  const cb = await signIn(B.code, B.token);
  const cc = await signIn(C.code, C.token);

  // A staged file is the uploader's alone until it is sent.
  let up = await stage(teamCookie, 'site.png');
  assert.equal(up.status, 201);
  const staged = (await up.json()).file;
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
  const mine = (await up.json()).file;
  assert.equal((await ca(`/p/chat/files/${mine.id}`, 'DELETE')).status, 204);
  assert.equal((await ca('/p/chat/messages', 'POST', { text: 'Thanks', files: [mine.id] })).status, 400);
  up = await stage(aCookie, 'reply.png');
  r = await ca('/p/chat/messages', 'POST', { files: [(await up.json()).file.id] });
  assert.equal(r.status, 200);
  assert.equal(r.body.chat.messages.at(-1).files[0].name, 'reply.png');

  // Reading a group view clears each named conversation.
  await cb('/p/chat/messages', 'POST', { text: 'From B' });
  const chat = (await team('/p/chat/read', 'POST', { thread: [A.id, B.id] })).body.chat;
  assert.deepEqual([chat.threadUnread[A.id], chat.threadUnread[B.id]], [undefined, undefined]);
});
