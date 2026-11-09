// Lists every client link with its code and state, from the server.
//   npm run links
//   npm run links -- --new "Client name"   adds a link valid for 30 days
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { openDb, createClientLink, linkStatus } from './db.ts';
import type { LinkRow } from './rows.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const db = openDb(process.env.DB_FILE || join(root, 'data', 'sas-shipments.db'));
const base = (process.env.BASE_URL || 'http://localhost:5177').replace(/\/$/, '');

const project = db.prepare('SELECT id, title FROM projects ORDER BY id LIMIT 1').get() as { id: number; title: string } | undefined;
if (!project) {
  console.error('No project yet. Run `npm run seed` first.');
  process.exit(1);
}
const i = process.argv.indexOf('--new');
if (i >= 0) {
  const label = (process.argv[i + 1] || '').trim();
  if (!label) {
    console.error('Usage: npm run links -- --new "Client name"');
    process.exit(1);
  }
  createClientLink(db, project.id, { label });
  console.log(`Added a link for ${label}.\n`);
}
for (const l of db.prepare("SELECT * FROM links WHERE project_id = ? AND role = 'client' ORDER BY id").all(project.id) as LinkRow[]) {
  const until = l.expires_at ? l.expires_at.slice(0, 10) : 'never';
  console.log(`${l.label}: ${base}  shared code R-${l.code}  (full link ${base}/c/${l.token})  ${linkStatus(l)}, expires ${until}`);
}
console.log('\nAdmin: open the site and enter the admin code (ADMIN_CODE, default R-200288).');
