# SAS Shipment Tracker

SAS Logistics' shipment tracker for its client RAI. One organisation, many shipping lines. The SAS team enters each shipment's consignment number by hand, puts it on a shipping line, picks the stage it has reached from a fixed list, and adds a status update, start and finish dates, the taxes and charges due, and documents. RAI opens a private link, enters a six-digit code, and sees every shipment by shipping line, read-only. Charges are for information; nothing is paid through the platform.

Built from [project-manager](https://github.com/OGC-Ltd/project-manager): sign-in, client links, messaging, files and live updates are the same; items became shipments and the approval flow was removed.

[Stages](#stages) · [Who sees what](#who-sees-what) · [Run it locally](#run-it-locally) · [Ship it](#ship-it) · [Settings](#settings) · [Client access](#client-access) · [API](#api) · [Security](#security) · [Inside the repo](#inside-the-repo)

## Stages

Fixed, in this order (`STAGES` in `server/app.ts`). A shipment's progress bar is its place in the list.

1. Origin Loading & Port Handling
2. Export Customs Clearance
3. Vessel Departure
4. Ocean Transit (Main Carriage)
5. Receiving
6. Manifest Submission
7. Document Submission
8. Verification & Inspection
9. Tax Assessment
10. Payment of Duties & Fees
11. Customs Release Order
12. Delivery Order & Port Clearance
13. Final Port Exit & Destination Transit

The overview groups them into four phases: at origin (1–3), on the water (4), port & customs (5–12) and final exit (13). A shipment past its finish date and not yet at stage 13 shows as overdue.

Each shipment can carry an ETA (expected arrival day), picked on a calendar and stored as `eta` (YYYY-MM-DD, not before the start date). Nothing sends on it yet; it is there for the WhatsApp notifications planned next.

## Who sees what

| | SAS team | RAI |
| --- | --- | --- |
| Signs in with | their own email at `/signin`, then a 6-digit code emailed to it | their link `/c/<token>` and its code `R-######` |
| Shipments | add, edit and delete them; every field can be corrected | read them, by shipping line and phase |
| Consignment number | typed by hand; unique among live shipments (any case) | — |
| Taxes and charges | name, amount and currency (TZS or USD) per line | see each line and the totals per currency |
| Messages | one conversation per client, or one message to all | their own conversation with SAS |
| Files | attach documents (25 MB each, 30 per shipment) | preview or download them |
| Access | issue, extend, revoke and reactivate client links | stay signed in until they log out or the link ends |

Saves reach every open page over server-sent events, with no refresh. Desktop and phone have separate layouts. A deleted shipment can be restored for 30 seconds; after that it and its files are gone.

## Shipping lines

The tracker keeps its own list of shipping lines (`shipping_lines`). A new tracker starts with MSC (Mediterranean Shipping Company), Maersk, CMA CGM, Ocean Network Express (ONE), Pacific International Lines (PIL), Emirates Shipping Line (ESL), Shipping Corporation of India (SCI) and Diamond Shipping Services (DSS) (`DEFAULT_LINES` in `server/db.ts`). The SAS team adds, renames and removes lines under **By shipping line → Add or edit lines**. A shipment's line is picked from the list; renaming a line renames it on its shipments, and a line can be removed only once it has no shipments. Every line shows as a card, for RAI too, even with no shipments yet.

In the code a shipment is still an `item`: `site` is the shipping line, `title` the consignment number, `info` the status update.

**Stack:** TypeScript throughout. Node.js 22 (Express, built-in `node:sqlite`) runs the server's `.ts` files directly, with no build step; React 18, TanStack Query and Vite for the web app, styled in SCSS. The database is a single SQLite file, so there is no database server to run.

## Run it locally

Needs Node.js 22.18 or newer (it runs TypeScript directly).

```bash
cd sas
npm install
npm run seed -- --sample   # creates the tracker, adds DEMO shipments, prints RAI's link and code
npm run dev                # API on :3110, app on http://localhost:5177
```

Open `/signin`, choose **Use the backup code** and enter the admin code for the SAS team view (or add `TEAM_EMAILS` and sign in by email). Use the printed link and code for RAI's view. Leave out `--sample` for an empty tracker.

```bash
npm test       # 23 server tests (node:test)
```

## Ship it

Live at **https://sas.raioperations.com**, on the same server as project-manager (`13.246.242.87`).

- **The proxy is project-manager's Caddy.** It owns ports 80 and 443 and loads every file in `~/project-manager/sites/`. This repo's [`sas.caddy`](sas.caddy) is the SAS site block there; Caddy reaches the `sas` container over the shared Docker network `edge` and renews the certificate itself.
- **The app** lives in `~/sas` on the server: [`compose.yaml`](compose.yaml), plus a `.env` holding `ADMIN_CODE`, `BASE_URL`, `IMAGE`, `MAIL_TRAP` and (optionally) `TEAM_EMAILS`.
- **Deploys:** every push to `main` goes live after the tests pass. The deploy job reads `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_KEY` and `DEPLOY_KNOWN_HOSTS` from this repo's `production` environment:

```
push ─▶ test ─▶ image (ghcr.io/ogc-ltd/sas:sha-<commit>) ─▶ deploy over SSH ─▶ health check
```

**By hand, on the server** (only if CI is unavailable: build from a copy of the source, since the server has no registry login):

```bash
docker network inspect edge >/dev/null 2>&1 || docker network create edge
cd ~/sas && docker build -t sas:local src && docker compose up -d --wait   # .env has IMAGE=sas:local
cp ~/sas/sas.caddy ~/project-manager/sites/ && cd ~/project-manager && docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile
cd ~/sas && docker compose exec sas node server/seed.ts     # first install only: prints RAI's link and code
```

The database and uploads live in the `sas-data` volume, mounted at `/data`. **Back it up, and never delete it on a redeploy.**

**Without Docker:**

```bash
npm run build
npm start
```

This serves the API and the app on `PORT`.

## Settings

All settings are environment variables. In Docker they come from `.env` (see [`.env.example`](.env.example)).

| Variable | Default | What it does |
| --- | --- | --- |
| `ADMIN_CODE` | built-in development code | The backup code: opens the team view from **Use the backup code** on `/signin`, for when email is down. A code the team reset to before email sign-in existed is kept in the database and wins over this. |
| `TEAM_EMAILS` | — | Comma-separated emails that start the team list. Read only while the list is empty; after that the team adds and removes people in the app (**Team**). |
| `PORT` | `3100` | HTTP port |
| `HOST` | `127.0.0.1` | Interface to bind (`0.0.0.0` in the container) |
| `DB_FILE` | `data/sas-shipments.db` | SQLite database file |
| `FILES_DIR` | `data/files` | Uploaded files |
| `BASE_URL` | `http://localhost:5176` | Public address used when links are printed |
| `COOKIE_SECURE` | off (`1` in Docker) | Send the session cookie over HTTPS only |
| `TRUST_PROXY` | off (`1` in Docker) | Proxy hops to trust for the client’s IP, so sign-in limits count each client separately |
| `MAIL_TRAP` | — | Mailtrap sending token. Turns on team sign-in by email, the note to someone added to the team, and emailing a client's link and code |
| `MAIL_FROM_EMAIL` | `no-reply@sas.raioperations.com` | Sender address; must be on `sas.raioperations.com`, the domain verified in Mailtrap (the token only works for it) |

## Client access

Each client gets their own link and their own code. Send the code separately from the link, by phone or SMS.

In the team view, **Client access** lists every client, one line each:
- Search by name or code.
- Switch between All, Online, Expiring and Ended.
- Copy a client’s code or link straight from their line.
- Open a line to extend, issue a new code, revoke or reactivate that client’s link.

From the command line:

```bash
npm run links                          # every client link, with its code and status
npm run links -- --new "Client name"   # add a link valid for 30 days
```

In Docker, run these as `docker compose exec sas node server/links.ts`.

## API

A JSON API under `/api`. Everything except health and sign-in needs the session cookie from `POST /api/auth/login`.

| Method | Path | Who | Does |
| --- | --- | --- | --- |
| `GET` | `/api/health` | anyone | Liveness check |
| `GET` | `/api/auth/session` | anyone | Current session, if any |
| `POST` | `/api/auth/login` | anyone | Sign in with `{ code }`: a team member's or client person's own code, a client's shared code, or the backup code. `{ token, code }` checks the code against one full client link |
| `POST` | `/api/auth/email/start` | anyone | Email a new team code to `{ email }` if it is on the team list; the old one stops working (same answer either way) |
| `POST` | `/api/auth/client/forgot` | anyone | Email a new code to a client person's `{ email }`; the old one stops working (same answer either way) |
| `POST` | `/api/auth/logout` | signed in | End the session |
| `GET` | `/api/p/` | signed in | Project snapshot for this viewer |
| `GET` | `/api/p/stream` | signed in | Server-sent events: changes, typing, presence |
| `POST` | `/api/p/items/:no/comments` | signed in | Post a message on an item |
| `POST` | `/api/p/items/:no/decision` | client | Approve or request changes |
| `POST` | `/api/p/items/:no/undo` | client | Undo the last decision |
| `POST` | `/api/p/items` | team | Create an item |
| `PATCH` | `/api/p/items/:no` | team | Edit an item |
| `POST` | `/api/p/items/:no/submit`, `/resubmit` | team | Send an item to the client |
| `POST` | `/api/p/items/:no/files` | team | Upload a file (raw body, `X-File-Name` header) |
| `GET` | `/api/p/files/:id` | signed in | Open a file; add `?download=1` to download |
| `POST` | `/api/p/links`, `/api/p/links/:id/{expiry,revoke,reactivate,code,email}` | team | Manage client links; `email` adds each address as a person with their own code |
| `POST` | `/api/p/links/:id/people/:pid/{code,remove}` | team | Give one client person a new code (emailed), or remove them |
| `POST` | `/api/p/team`, `/api/p/team/remove` | team | Add or remove `{ email }` on the team list; removing signs that person out |

Writes must be sent as `application/json`; anything else gets a `415`. A cross-site form can’t send that without a CORS preflight. File uploads are the one exception, because their required custom header forces the same preflight.

## Security

- **Sign-in limits:** wrong codes are rate-limited. Five failures on one link, or ten from one IP address, lock sign-in for 15 minutes.
- **Personal codes:** each team member and each client person has their own 6-digit code. It keeps working (so a password manager can save it) until they ask for a new one by email, which stops the old one. Codes are unique across everyone, so the code alone says who is signing in. One address gets a new code at most every 30 seconds, one IP address at most 10 per 15 minutes, and asking gives the same answer whether or not the email is known. Sign-in with a code alone also pauses for everyone after 200 wrong codes in 15 minutes.
- **Session cookies** are `HttpOnly` and `SameSite=Lax`, and `Secure` when `COOKIE_SECURE=1`. The database stores only a hash of each cookie.
- **Uploaded files:**
  - Stored under random names, so nothing a user typed becomes a file path.
  - PDF, image, plain text, CSV and Markdown open in the browser, under a restrictive Content Security Policy.
  - Every other type, HTML and SVG included, is download-only.

Report security issues privately to the maintainers, not in a public issue.

## Inside the repo

```
server/            Express API (TypeScript, run directly by Node)
  app.ts             routes, sessions, live stream, files
  db.ts              SQLite schema and migrations
  rows.ts            the shape of each table's rows
  seed.ts            loads the initial project
  links.ts           client links from the command line
  app.test.ts        tests (node:test)
shared/api.ts      the API's data types, used by both the server and the web app
web/src/           React app (TypeScript): Client, Admin, shared UI
web/src/styles/    SCSS partials; main.scss lists them in order, _tokens.scss holds the design tokens
Dockerfile         two stages: build the app, then run with production dependencies only
compose.yaml       the sas container, on the shared edge network
sas.caddy          site block for project-manager's Caddy: HTTPS, compression, 26 MB limit
.github/workflows  test, image, deploy
docs/              operations: server, database, keys, costs
```

## Contributing

Maintained by [OGC Ltd](https://github.com/OGC-Ltd).

1. Branch from `main`.
2. Make your change, and add a test to `server/app.test.ts` when behaviour changes.
3. Check that `npm run typecheck`, `npm test` and `npm run build` pass. CI runs all three on every pull request.
4. Open a pull request. Merging to `main` deploys.

## License

[Apache-2.0](LICENSE) © OGC Ltd
