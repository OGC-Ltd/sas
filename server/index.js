import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { openDb } from './db.js';
import { createApp } from './app.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// Local runs read .env too (Docker passes it in already). Missing file: nothing to load.
try { process.loadEnvFile(join(root, '.env')); } catch { /* no .env */ }
// --dev pins 3110, where the Vite proxy sends /api, even when a launcher sets PORT for the web app.
const port = process.argv.includes('--dev') ? 3110 : Number(process.env.PORT || 3110);
const dbFile = process.env.DB_FILE || join(root, 'data', 'sas-shipments.db');

const db = openDb(dbFile);
const app = createApp(db, { webDist: join(root, 'dist'), filesDir: process.env.FILES_DIR || join(root, 'data', 'files') });

app.listen(port, process.env.HOST || '127.0.0.1', () => {
  console.log(`project-manager listening on http://localhost:${port} (db ${dbFile})`);
});
