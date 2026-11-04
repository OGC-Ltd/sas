# Project Review

[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

Work items across sites, reviewed one version at a time. The project team posts each item’s stage, progress and documents. Each client opens a private link, enters a six-digit code, and approves the item or asks for changes. Every decision is pinned to the version it was made on.

[How a review moves](#how-a-review-moves) · [Who sees what](#who-sees-what) · [Run it locally](#run-it-locally) · [Ship it](#ship-it) · [Settings](#settings) · [Client access](#client-access) · [API](#api) · [Security](#security) · [Inside the repo](#inside-the-repo)

## How a review moves

```
 draft · v0 ──submit──▶ awaiting · v1 ──client──▶ approved
                                     └──client──▶ changes ──resubmit──▶ awaiting · v2 ──▶ …
```

- An item is a draft (version 0) until the team submits it.
- A decision covers exactly one version. A decision sent against an older version is refused.
- “Request changes” needs a reason. Comments never change an item’s status.
- While an item is with the client, every saved edit shows on their page straight away.
- Once decided, an item changes only by going back to the client as a new version, with an optional “what changed” note.
- The client can undo their decision until the team resubmits. Undone decisions stay in the database for audit.
- The work estimate (% done) is the team’s measure of progress. It never counts as approval.

## Who sees what

| | Project team | Client |
| --- | --- | --- |
| Signs in with | the admin code at `/signin` | their link `/c/<token>` and its code `R-######` |
| Items | creates, edits, submits and resubmits them | reads them; approves or requests changes on submitted versions |
| Conversation | sees every client’s thread on an item and replies as “Project team” | sees only their own thread, never another client’s |
| Files | attaches PDF, image, CSV and text files (25 MB each, 30 per item) | previews them in the app or downloads them |
| Presence | sees each client as Online, Away or “Last active …” | sees whether the team is online |
| Access | issues, extends, revokes and reactivates client links | stays signed in until they log out, or until their link is revoked or expires |

The team can remove a conversation from its inbox and undo it; this does not delete messages from client histories. On the first production start with this release, existing team inbox conversations are hidden once, with a Restore option.

Changes, replies and typing indicators reach every open page over server-sent events, with no refresh. Desktop and phone have separate layouts.

The team can delete an item from the editor. Deleted items are hidden from clients and can be restored from the team page for 30 seconds; after that, their review history and attached files are permanently removed.

Each item also shows its creation date and the date it was last updated.

**Stack:** Node.js 22 (Express, built-in `node:sqlite`), React 18, TanStack Query and Vite. The database is a single SQLite file, so there is no database server to run.

## Run it locally

Needs Node.js 22.13 or newer.

```bash
git clone https://github.com/OGC-Ltd/project-manager.git
cd project-manager
npm install
npm run seed   # loads the 10 Oct 2026 multi-site update and prints a first client link and code
npm run dev    # API on :3100, app on http://localhost:5176
```

Open `/signin` and enter the admin code for the team view. Use the printed link and code for the client view.

```bash
npm test       # 18 server tests (node:test)
```

## Ship it

Every push to `main` goes live, but only if the tests pass:

```
push ─▶ test ─▶ image (ghcr.io/ogc-ltd/project-manager:sha-<commit>) ─▶ deploy over SSH ─▶ health check
```

- **The deploy job** copies `compose.yaml` and `Caddyfile` to the server, pulls that commit’s image, restarts the stack, and waits for `/api/health`.
- **Credentials:** it reads `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_KEY` and `DEPLOY_KNOWN_HOSTS` from the `production` environment. It logs in to the registry with the job’s own token, which expires when the job ends, so the server stores no GitHub credential.
- **Proxy:** Caddy terminates HTTPS and renews certificates itself.

The server, its firewall, the database, every key and the monthly cost are documented in [`docs/OPERATIONS.md`](docs/OPERATIONS.md).

**To run the stack on any Docker host:**

```bash
cp .env.example .env              # set DOMAIN, BASE_URL and ADMIN_CODE
docker compose up -d
docker compose exec app node server/seed.js     # first install only
```

The database and uploads live in the `pm-data` volume, mounted at `/data`. **Back it up, and never delete it on a redeploy.**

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
| `ADMIN_CODE` | built-in development code | Opens the team view. Set your own in production. |
| `PORT` | `3100` | HTTP port |
| `HOST` | `127.0.0.1` | Interface to bind (`0.0.0.0` in the container) |
| `DB_FILE` | `data/project-manager.db` | SQLite database file |
| `FILES_DIR` | `data/files` | Uploaded files |
| `BASE_URL` | `http://localhost:5176` | Public address used when links are printed |
| `COOKIE_SECURE` | off (`1` in Docker) | Send the session cookie over HTTPS only |
| `TRUST_PROXY` | off (`1` in Docker) | Proxy hops to trust for the client’s IP, so sign-in limits count each client separately |
| `DOMAIN` | — | Docker: the hostname or IP Caddy serves and certifies |
| `ACME_PROFILE` | `classic` | Docker: `shortlived` when `DOMAIN` is a bare IP address |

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

In Docker, run these as `docker compose exec app node server/links.js`.

## API

A JSON API under `/api`. Everything except health and sign-in needs the session cookie from `POST /api/auth/login`.

| Method | Path | Who | Does |
| --- | --- | --- | --- |
| `GET` | `/api/health` | anyone | Liveness check |
| `GET` | `/api/auth/session` | anyone | Current session, if any |
| `POST` | `/api/auth/login` | anyone | Sign in with `{ code }` (team) or `{ token, code }` (client) |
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
| `POST` | `/api/p/links`, `/api/p/links/:id/{expiry,revoke,reactivate,code}` | team | Manage client links |

Writes must be sent as `application/json`; anything else gets a `415`. A cross-site form can’t send that without a CORS preflight. File uploads are the one exception, because their required custom header forces the same preflight.

## Security

- **Sign-in limits:** wrong codes are rate-limited. Five failures on one link, or ten from one IP address, lock sign-in for 15 minutes.
- **Session cookies** are `HttpOnly` and `SameSite=Lax`, and `Secure` when `COOKIE_SECURE=1`. The database stores only a hash of each cookie.
- **Uploaded files:**
  - Stored under random names, so nothing a user typed becomes a file path.
  - PDF, image, plain text, CSV and Markdown open in the browser, under a restrictive Content Security Policy.
  - Every other type, HTML and SVG included, is download-only.

Report security issues privately to the maintainers, not in a public issue.

## Inside the repo

```
server/            Express API
  app.js             routes, sessions, live stream, files
  db.js              SQLite schema and migrations
  seed.js            loads the initial project
  links.js           client links from the command line
  app.test.js        tests (node:test)
web/src/           React app: Client, Admin, shared UI; styles.css holds the design tokens
Dockerfile         two stages: build the app, then run with production dependencies only
compose.yaml       app + Caddy
Caddyfile          HTTPS, compression, 26 MB request limit
.github/workflows  test, image, deploy
docs/              operations: server, database, keys, costs
```

## Contributing

Maintained by [OGC Ltd](https://github.com/OGC-Ltd).

1. Branch from `main`.
2. Make your change, and add a test to `server/app.test.js` when behaviour changes.
3. Check that `npm test` and `npm run build` pass. CI runs both on every pull request.
4. Open a pull request. Merging to `main` deploys.

## License

[Apache-2.0](LICENSE) © OGC Ltd
