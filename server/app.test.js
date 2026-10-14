import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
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

test('review flow: decide, undo, request changes, resubmit as version 2', async () => {
  const c = await signIn(link.code, link.token);
  const a = await signIn(ADMIN);
  assert.equal((await c('/p/items/1/decision', 'POST', { decision: 'changes', version: 1, reason: '  ' })).status, 400);
  assert.equal(item((await c('/p/items/1/comments', 'POST', { text: 'Question' })).body, 1).status, 'awaiting');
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

test('clients never see each other’s messages; the team sees both and can reply to one or all', async () => {
  const a = createClientLink(db, pid, { label: 'Client A' });
  const b = createClientLink(db, pid, { label: 'Client B' });
  db.prepare("INSERT INTO items (project_id, no, site, title, status, version) VALUES (?, 50, 'Kabras', 'Thread test', 'awaiting', 1)").run(pid);
  const ca = await signIn(a.code, a.token);
  const cb = await signIn(b.code, b.token);
  const team = await signIn(ADMIN);
  await ca('/p/items/50/comments', 'POST', { text: 'From A' });
  await cb('/p/items/50/comments', 'POST', { text: 'From B' });
  assert.equal((await team('/p/items/50/comments', 'POST', { text: 'Hi' })).status, 400);
  await team('/p/items/50/comments', 'POST', { text: 'Only for A', to: a.id });
  await team('/p/items/50/comments', 'POST', { text: 'For everyone', to: 'all' });

  const texts = async (who) => item((await who('/p')).body, 50).events.filter((e) => e.kind === 'comment').map((e) => e.text);
  assert.deepEqual(await texts(ca), ['From A', 'Only for A', 'For everyone']);
  assert.deepEqual(await texts(cb), ['From B', 'For everyone']);
  const all = item((await team('/p')).body, 50).events;
  assert.deepEqual(all.map((e) => e.threadLabel), ['Client A', 'Client B', 'Client A', null]);
});

test('unread counts the other side’s messages until the item is opened', async () => {
  const a = createClientLink(db, pid, { label: 'Unread A' });
  db.prepare("INSERT INTO items (project_id, no, site, title, status, version) VALUES (?, 51, 'Kabras', 'Unread test', 'awaiting', 1)").run(pid);
  const ca = await signIn(a.code, a.token);
  const team = await signIn(ADMIN);
  await ca('/p/items/51/comments', 'POST', { text: 'One' });
  await ca('/p/items/51/comments', 'POST', { text: 'Two' });
  assert.equal(item((await team('/p')).body, 51).unread, 2);
  assert.equal(item((await ca('/p')).body, 51).unread, 0);
  assert.equal(item((await team('/p/items/51/read', 'POST')).body, 51).unread, 0);
  await team('/p/items/51/comments', 'POST', { text: 'Reply', to: a.id });
  assert.equal(item((await ca('/p')).body, 51).unread, 1);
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
  await team('/p/items/1/comments', 'POST', { text: 'Ping', to: 'all' });
  await until(/event: change\ndata: \{\}/);
  await team('/p/items/1/typing', 'POST', { to: 'all' });
  await until(/event: typing\ndata: \{"item":1,"stop":false\}/);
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
  assert.equal((await team('/p/items/1/comments', 'POST', { text: 'After revoke', to: 'all' })).status, 200);
  assert.equal((await team('/p')).status, 200);
  ctrl.abort();
});
