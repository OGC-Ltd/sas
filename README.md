# Project Review

[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![standard-readme compliant](https://img.shields.io/badge/readme%20style-standard-brightgreen.svg)](https://github.com/RichardLitt/standard-readme)

> A client review portal: the project team posts work items across sites, and each client approves or requests changes through a private, code-protected link.

## Table of Contents

- [Background](#background)
- [Install](#install)
- [Usage](#usage)
  - [Development](#development)
  - [Production with Docker](#production-with-docker)
  - [Managing client links](#managing-client-links)
  - [Configuration](#configuration)
- [Review rules](#review-rules)
- [API](#api)
- [Project layout](#project-layout)
- [Security](#security)
- [Contributing](#contributing)
- [License](#license)

## Background

Status reports sent by email go stale, and nobody can tell which version a client agreed to. Project Review keeps a single live list of work items. Each item carries its stage, progress and attached documents. Every client decision is tied to the exact version it was made on.

**Features**

- **Versioned review.** An item goes to the client as a numbered version. The client approves it or requests changes, and a later edit means a new version.
- **Private conversations.** Each client has their own thread per item. No client sees another client's messages. Team replies are signed "Project team".
- **Files for review.** The team attaches PDFs, images, CSV and text files, up to 25 MB each and 30 per item. Clients can preview them in the app or download them.
- **Live updates.** Changes, replies and typing indicators reach every open page instantly over server-sent events. Presence shows each person as Online, Away or Last active.
- **Access control without accounts.**
  - Clients sign in with their link plus a 6-digit code (`R-######`).
  - The team signs in with the admin code.
  - Links expire after 30 days by default and can be extended, revoked or reactivated.
- **Responsive.** Separate layouts for desktop and phone.

**Built with:** Node.js (Express, built-in `node:sqlite`), React 18, TanStack Query and Vite. There is no external database to run.

## Install

Requires **Node.js 22.13 or newer** (for `node:sqlite`) and npm.

```bash
git clone https://github.com/OGC-Ltd/project-manager.git
cd project-manager
npm install
```

## Usage

### Development

```bash
npm run seed    # load the initial project (10 Oct 2026 multi-site update) and a first client link
npm run dev     # API on http://localhost:3100, web app on http://localhost:5176
```

`npm run seed` prints a client link and its code. To open the admin view, go to `/signin` and enter the admin code.

Run the test suite:

```bash
npm test
```

### Production with Docker

The provided `compose.yaml` runs the app behind [Caddy](https://caddyserver.com), which obtains and renews the HTTPS certificate automatically.

1. Point your domain's DNS at the server.
2. Create the environment file and set at least `DOMAIN`, `BASE_URL` and `ADMIN_CODE`:

   ```bash
   cp .env.example .env
   ```

3. Start the stack:

   ```bash
   docker compose up -d
   ```

4. On a fresh install, load the initial project and print the links:

   ```bash
   docker compose exec app node server/seed.js
   docker compose exec app node server/links.js
   ```

**Continuous deployment.** Every push to `main` deploys automatically, once the tests pass and the image is published. The `deploy` job connects over SSH, copies `compose.yaml` and `Caddyfile`, pulls the image for that exact commit and restarts the stack. It uses the `production` environment secrets `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_KEY` and `DEPLOY_KNOWN_HOSTS`. The registry login uses the job's own short-lived token, so the server stores no GitHub credential.

To update by hand to the latest image:

```bash
docker compose pull && docker compose up -d
```

The database and uploaded files are stored in the `pm-data` volume, mounted at `/data`. **Back up this volume and keep it across redeploys.**

Without Docker, build the web app and start the server. It serves both the API and the app on `PORT`:

```bash
npm run build
npm start
```

### Managing client links

Most link management happens in the admin view: create, extend, revoke, reactivate and change codes. From the command line:

```bash
npm run links                          # list every client link with its code and status
npm run links -- --new "Client name"   # add a link valid for 30 days
```

In Docker, prefix these with `docker compose exec app node server/links.js`.

### Configuration

All settings are environment variables. In Docker they are read from `.env` (see [`.env.example`](.env.example)).

| Variable        | Default                     | Description |
| --------------- | --------------------------- | ----------- |
| `ADMIN_CODE`    | built-in development code   | Code that opens the admin view. **Always set this in production.** |
| `PORT`          | `3100`                      | HTTP port. |
| `HOST`          | `127.0.0.1`                 | Interface to bind (`0.0.0.0` in the container). |
| `DB_FILE`       | `data/project-manager.db`   | SQLite database path. |
| `FILES_DIR`     | `data/files`                | Directory for uploaded files. |
| `BASE_URL`      | `http://localhost:5176`     | Public address used when printing links. |
| `COOKIE_SECURE` | unset (`1` in Docker)       | `1` sends the session cookie over HTTPS only. |
| `TRUST_PROXY`   | unset (`1` in Docker)       | Proxy hops to trust for the client IP. Needed for correct sign-in rate limiting behind a proxy. |
| `DOMAIN`        | —                           | Docker only: hostname Caddy serves and certifies. |

## Review rules

- A new item starts as a draft (version 0). Submitting it makes it version 1, awaiting the client.
- A decision applies to exactly one version. A decision made against an older version is refused.
- Requesting changes requires a reason. Comments never change an item's status.
- While an item is with the client, saved edits appear on the client's view immediately.
- A decided item changes only by going back to the client as a new version, with an optional "what changed" note.
- A client can undo their decision until the team resubmits.
- Undone decisions are kept for audit. The work estimate never implies approval.

## API

The web app talks to a JSON API under `/api`. Every route except health and authentication needs a session cookie, obtained from `POST /api/auth/login`.

| Method | Path | Who | Purpose |
| ------ | ---- | --- | ------- |
| `GET`  | `/api/health` | anyone | Liveness check |
| `GET`  | `/api/auth/session` | anyone | Current session, if any |
| `POST` | `/api/auth/login` | anyone | Sign in with `{ code }` (admin) or `{ token, code }` (client) |
| `POST` | `/api/auth/logout` | signed in | End the session |
| `GET`  | `/api/p/` | signed in | Project snapshot for the current viewer |
| `GET`  | `/api/p/stream` | signed in | Server-sent events: changes, typing, presence |
| `POST` | `/api/p/items/:no/comments` | signed in | Post a message on an item |
| `POST` | `/api/p/items/:no/decision` | client | Approve or request changes |
| `POST` | `/api/p/items/:no/undo` | client | Undo the last decision |
| `POST` | `/api/p/items` | admin | Create an item |
| `PATCH`| `/api/p/items/:no` | admin | Edit an item |
| `POST` | `/api/p/items/:no/submit` · `/resubmit` | admin | Send an item to the client |
| `POST` | `/api/p/items/:no/files` | admin | Upload a file (raw body, `X-File-Name` header) |
| `GET`  | `/api/p/files/:id` | signed in | Open a file (`?download=1` to download) |
| `POST` | `/api/p/links` and `/api/p/links/:id/{expiry,revoke,reactivate,code}` | admin | Manage client links |

Writes must be sent as `application/json`; anything else is rejected with `415`. File uploads are the one exception, since their required custom header already forces a CORS preflight.

## Project layout

```
server/         Express API
  app.js          routes, sessions, live stream, file handling
  db.js           SQLite schema and migrations
  seed.js         initial project loader
  links.js        command-line link management
  app.test.js     test suite (node:test)
web/            React app (Vite root)
  src/            Client, Admin and shared UI; styles.css holds the design tokens
Dockerfile      multi-stage image: build the app, run with production deps only
compose.yaml    app + Caddy reverse proxy
Caddyfile       HTTPS, compression, upload size limit
.github/        CI: test, build, publish image to GHCR
```

## Security

- Wrong codes are rate-limited:
  - 5 failures on one link, or 10 from one IP, lock sign-in for 15 minutes.
  - Behind a proxy, set `TRUST_PROXY` so each client is counted by their own IP.
- Session cookies are `HttpOnly` and `SameSite=Lax`, and `Secure` when `COOKIE_SECURE=1`.
- Uploaded files are stored under random names.
  - Only safe types are shown inline, under a restrictive Content Security Policy.
  - HTML, SVG and all other types are download-only.

Please report security issues privately to the maintainers rather than opening a public issue.

## Contributing

Maintained by [OGC Ltd](https://github.com/OGC-Ltd).

1. Create a branch from `main`.
2. Make your change and add tests to `server/app.test.js` where behaviour changes.
3. Check that `npm test` and `npm run build` pass. CI runs both on every pull request.
4. Open a pull request.

## License

[Apache-2.0](LICENSE) © OGC Ltd
