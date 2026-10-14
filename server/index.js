import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { openDb } from './db.js';
import { createApp } from './app.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// --dev pins 3100, where the Vite proxy sends /api, even when a launcher sets PORT for the web app.
const port = process.argv.includes('--dev') ? 3100 : Number(process.env.PORT || 3100);
const dbFile = process.env.DB_FILE || join(root, 'data', 'project-manager.db');

const db = openDb(dbFile);
const app = createApp(db, { webDist: join(root, 'dist'), filesDir: process.env.FILES_DIR || join(root, 'data', 'files') });

app.listen(port, process.env.HOST || '127.0.0.1', () => {
  console.log(`project-manager listening on http://localhost:${port} (db ${dbFile})`);
});
