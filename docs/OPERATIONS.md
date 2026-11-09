# Operations: Project Review in production

> **SAS shipment tracker (7 November 2026):** this document was copied from project-manager and describes *that* app's server, which SAS now shares. SAS runs as its own `sas` container in `~/sas` (volume `sas-data`), served at https://sas.raioperations.com by project-manager's Caddy through `~/project-manager/sites/sas.caddy` and the `edge` Docker network. See the "Ship it" section of the README.

Everything about how Project Review runs in production: the server, its configuration, the database, the CI/CD pipeline, every key and secret involved, and what it costs. It covers the setup done on **14 October 2026**.

> **No secret values appear in this document.** For each key it records what the key is, where it lives, who uses it and its fingerprint. Private keys, tokens and codes stay where they are stored.

## Contents

1. [At a glance](#1-at-a-glance)
2. [EC2 instance](#2-ec2-instance)
3. [Server configuration](#3-server-configuration)
4. [Application stack](#4-application-stack)
5. [Database and file storage](#5-database-and-file-storage)
6. [CI/CD pipeline](#6-cicd-pipeline)
7. [Keys and secrets inventory](#7-keys-and-secrets-inventory)
8. [Budget projection](#8-budget-projection)
9. [Runbook](#9-runbook)
10. [Open items](#10-open-items)

---

## 1. At a glance

| | |
| --- | --- |
| Live URL | https://13.246.242.87 (no domain yet; HTTPS via Let's Encrypt IP certificate) |
| Cloud | AWS, region `af-south-1` (Cape Town), zone `af-south-1a` |
| Instance | `t3.micro` (2 vCPU, 1 GiB RAM), Ubuntu 26.04 LTS |
| Runtime | Docker Compose: `app` (Node 22 + SQLite) behind `caddy` (HTTPS) |
| Data | SQLite database and uploaded files in the Docker volume `project-manager_pm-data` |
| Deploys | Push to `main`, then GitHub Actions tests, builds, publishes to GHCR and deploys over SSH |
| Repository | https://github.com/OGC-Ltd/project-manager (private) |
| Image | `ghcr.io/ogc-ltd/project-manager` (private) |
| Baseline cost | about **US$14.85 per month**, about **US$178 per year** (see [§8](#8-budget-projection)) |

```
Browser ──HTTPS 443──► Caddy (container) ──HTTP 3100──► app (container) ──► /data (volume)
                         │ Let's Encrypt certs                     │ project-manager.db (SQLite, WAL)
                         └ caddy-data volume                       └ files/ (uploads)

GitHub push to main ─► Actions: test ─► image (GHCR) ─► deploy (SSH as admin) ─► compose pull + up
```

---

## 2. EC2 instance

Read from the instance metadata service on 14 Oct 2026.

| Property | Value |
| --- | --- |
| Instance ID | `i-0f11ada9903c45f98` |
| Instance type | `t3.micro`: 2 vCPU (Intel Xeon Platinum 8175M, 2.5 GHz), 1 GiB RAM (908 MiB usable), burstable |
| AMI | `ami-052c3f77bd3e4114d` (Ubuntu 26.04 LTS "resolute", kernel `7.0.0-1006-aws`) |
| Region / AZ | `af-south-1` / `af-south-1a` |
| Public IPv4 | `13.246.242.87` |
| Public DNS | `ec2-13-246-242-87.af-south-1.compute.amazonaws.com` |
| Private IPv4 | `172.31.4.116` (default VPC) |
| Root volume | 12 GiB EBS (`nvme0n1`), mounted as an 11 GB root filesystem |
| Security group | `launch-wizard-2` |
| EC2 key pair | `mradi` (see [§7](#7-keys-and-secrets-inventory)) |
| Time zone | UTC |

**Security group `launch-wizard-2`.** These ports were confirmed reachable from the internet: **22/tcp** (SSH, also used by GitHub Actions), **80/tcp** and **443/tcp**. 443/udp (HTTP/3) is optional: browsers fall back to TCP if it's closed.

> ⚠ **Keep port 22 open to `0.0.0.0/0`, or deploys will fail.** GitHub-hosted runners connect from changing addresses. If you restrict SSH to office IPs, you must switch to a self-hosted runner or another deploy method.

> ⚠ **Elastic IP: to confirm in the AWS console.** If `13.246.242.87` is not an Elastic IP, it changes whenever the instance is **stopped and started** (a reboot keeps it). That would break the URL, the TLS certificate, the `.env` settings and the `DEPLOY_HOST`/`DEPLOY_KNOWN_HOSTS` secrets. An Elastic IP that is attached to a running instance costs the same as any public IPv4 address (see [§8](#8-budget-projection)).

**Capacity on 14 Oct 2026:** about 450 MiB of RAM used by the whole system, with 2 GiB of swap available. The disk is 52% used (5.5 GB of 11 GB, 5.1 GB free). App data is 276 KB.

---

## 3. Server configuration

All of this was done over SSH on 14 Oct 2026, in this order.

### 3.1 Swap (2 GiB)

The instance has only 1 GiB of RAM. Swap stops memory spikes, such as pulling images or bursts of uploads, from triggering the out-of-memory killer.

| Item | Setting |
| --- | --- |
| Swap file | `/swapfile`, 2 GiB, mode `600`, owner root |
| Persistence | `/etc/fstab`: `/swapfile none swap sw 0 0` |
| Tuning | `/etc/sysctl.d/99-swap.conf`: `vm.swappiness=10` (use swap only under pressure), `vm.vfs_cache_pressure=50` |

### 3.2 Admin user

| Item | Setting |
| --- | --- |
| User | `admin` (uid 1001); primary group `admin` (Ubuntu's legacy admin group), also in `sudo` and `docker` |
| Login | SSH key only (no password). `~/.ssh/authorized_keys` is a copy of the `mradi` key |
| sudo | `/etc/sudoers.d/90-admin`: `admin ALL=(ALL) NOPASSWD:ALL` (mode 440; validated with `visudo -c`) |
| Docker | In the `docker` group, so it runs `docker` without sudo |

The default `ubuntu` user still exists and accepts the same key. It is kept for now as a fallback.

### 3.3 Firewall (UFW)

| Rule | Purpose |
| --- | --- |
| default deny incoming, allow outgoing | |
| `limit 22/tcp` | SSH. Blocks an address that opens 6 or more connections within 30 s |
| `allow 80/tcp` | HTTP (Caddy redirects to HTTPS and answers ACME challenges) |
| `allow 443/tcp`, `allow 443/udp` | HTTPS and HTTP/3 |

The firewall was enabled without risking a lockout:

1. A safety timer was set first: `systemd-run --unit=ufw-failsafe --on-active=5min ufw disable`.
2. The firewall was enabled and a **new** SSH login was tested.
3. The timer was then cancelled.

Use the same pattern for any future firewall change.

> ℹ Docker writes its own iptables rules, and ports it publishes **bypass UFW**. Only Caddy publishes ports (80 and 443), which are allowed anyway. The app's port 3100 is internal to the Compose network. Never add a `ports:` entry for `app`.

### 3.4 Docker

| Item | Setting |
| --- | --- |
| Engine | Docker CE 29.9 from `download.docker.com` (repo for `resolute`), keyring `/etc/apt/keyrings/docker.asc` |
| Plugins | Compose v5.6, Buildx |
| Logging | `/etc/docker/daemon.json`: `json-file`, `max-size 10m`, `max-file 3` (at most 30 MB of logs per container) |
| Services | `docker` and `containerd` enabled at boot |

### 3.5 Other

- `unattended-upgrades` is enabled, so security updates install automatically.
- The app lives in `/home/admin/project-manager`:

| File | Source | Notes |
| --- | --- | --- |
| `compose.yaml` | copied from the repo on every deploy | |
| `Caddyfile` | copied from the repo on every deploy | |
| `.env` | written once by hand, **never overwritten by deploys** | mode `600` |

`.env` keys:

| Key | Value / meaning |
| --- | --- |
| `DOMAIN` | `13.246.242.87`, the site Caddy serves |
| `ACME_PROFILE` | `shortlived`, needed for an IP certificate. Use `classic` once there is a domain |
| `BASE_URL` | `https://13.246.242.87`, used in printed links |
| `ADMIN_CODE` | backup sign-in code for the team view; the team signs in by email ([§7](#7-keys-and-secrets-inventory)) |
| `COOKIE_SECURE` | `1`, so the session cookie is sent over HTTPS only |
| `TRUST_PROXY` | `1`, trust Caddy's `X-Forwarded-For` (needed for per-IP sign-in limits) |
| `IMAGE` | `ghcr.io/ogc-ltd/project-manager:latest`, used for manual restarts. Deploys override it with the exact commit tag |

---

## 4. Application stack

Defined in `compose.yaml`, `Caddyfile` and `Dockerfile` in the repository.

### 4.1 `app`

- **Image:** `ghcr.io/ogc-ltd/project-manager:sha-<commit>`.
- **How the image is built:** multi-stage, on `node:22-alpine`.
  - Stage 1 runs `npm ci` and `vite build`.
  - Stage 2 installs production dependencies only (Express) and copies in `server/` and the built `dist/`.
- **Runtime:**
  - Runs as the unprivileged `node` user.
  - Listens on `0.0.0.0:3100`, reachable only on the Compose network.
  - Health check: `GET /api/health` every 30 s. Caddy starts only once the app is healthy, and deploys wait for it.
- **Environment:** `DB_FILE=/data/project-manager.db`, `FILES_DIR=/data/files`, plus the `.env` values above.
- **Volume:** `pm-data` mounted at `/data`.

### 4.2 `caddy`

- **Image:** `caddy:2-alpine`. **Ports:** 80, 443/tcp, 443/udp.
- **TLS:**
  - Let's Encrypt via ACME, using the `shortlived` profile because the site is a bare IP. Certificates last about 6 days and Caddy renews them automatically.
  - Global `default_sni {$DOMAIN}`. Browsers send no SNI to an IP address, so without it Caddy would have no certificate to offer and the handshake fails.
- **Proxy:** `reverse_proxy app:3100`, zstd/gzip compression, and request bodies up to 26 MB (the app caps uploads at 25 MB). Server-sent events (`/api/p/stream`) are flushed immediately by default.
- **Volumes:** `caddy-data` (certificates and the ACME account key) and `caddy-config`.

**Moving to a domain:**

1. Point an A record at the IP.
2. In `.env`, set `DOMAIN=<domain>`, `ACME_PROFILE=classic` and `BASE_URL=https://<domain>`.
3. Run `docker compose up -d`.

The old client links keep working, but they show the IP. Send clients new links.

---

## 5. Database and file storage

### 5.1 Engine

- **SQLite**, through Node's built-in `node:sqlite`. There is no separate database server to run, patch or pay for.
- **File:** `/data/project-manager.db` inside the `project-manager_pm-data` volume, with its `-wal` and `-shm` companions.
- **Pragmas** (set on every open): `journal_mode = WAL`, `foreign_keys = ON`, `busy_timeout = 5000`.
- **Schema:** created on start (`CREATE TABLE IF NOT EXISTS`). `migrate()` in `server/db.js` adds columns to existing databases, so deploys need no manual migration step.

### 5.2 Tables

| Table | Holds |
| --- | --- |
| `projects` | The project (one per deployment). Title, update label, `team_seen_at` |
| `items` | Work items: number, site, title, stage, % done, review status (`draft`, `awaiting`, `approved`, `changes`) and version |
| `events` | Comments, submissions and decisions per item and version. Undone decisions are kept for audit |
| `links` | Client links: random token, 6-digit code, label, expiry (30 days by default), revoked flag, last use |
| `sessions` | Signed-in browsers. **Only a hash** of the cookie value is stored. Ends at logout, or when the link is revoked or expires |
| `files` | Attachment metadata: original name, type, size, and a random stored name |
| `reads` | How far each viewer (`admin` or `link:<id>`) has read each item's thread |

### 5.3 Uploaded files

- **Location:** `/data/files/` in the same volume, each file under a random hex name.
- **Limits:** 25 MB per file, 30 files per item.
- **Preview types:** PDF, PNG, JPEG, GIF, WebP, plain text, CSV and Markdown preview inline, under a sandboxing CSP (except PDF). Every other type is download-only.

### 5.4 Current contents (14 Oct 2026)

One project with 27 items, loaded from the 10 Oct 2026 multi-site update by `server/seed.js`, plus one client link valid until 13 Nov 2026. Volume size: 276 KB.

### 5.5 Backups: not yet configured

> ⚠ **The database and uploads are not backed up yet.** They exist only in the `pm-data` volume on the instance's root disk. Losing the instance or its volume means losing every decision and file. See [§10](#10-open-items).

Copying `.db` files while the app is running is not safe. Take a consistent copy like this:

```bash
cd ~/project-manager
docker compose exec -T app node -e "const{DatabaseSync}=require('node:sqlite');new DatabaseSync('/data/project-manager.db').exec(\"VACUUM INTO '/data/backup.db'\")"
docker run --rm -v project-manager_pm-data:/d -v "$PWD":/out alpine tar czf /out/pm-backup-$(date +%F).tgz -C /d backup.db files
docker compose exec -T app rm /data/backup.db
```

---

## 6. CI/CD pipeline

Workflow: `.github/workflows/ci.yml`. Triggers: push to `main`, `v*` tags, pull requests, and manual runs. Concurrent runs on the same ref cancel each other, but **deploys never cancel each other** (concurrency group `deploy-production`).

| Job | Runs on | What it does |
| --- | --- | --- |
| `test` | every trigger | Node 22: `npm ci`, `npm test` (18 server tests), `npm run build` |
| `image` | not on PRs | Builds the Dockerfile with Buildx (cached in GitHub Actions) and pushes to `ghcr.io/ogc-ltd/project-manager` with tags `latest` (main), `sha-<7 chars>` and `<semver>` (tags). Uses `GITHUB_TOKEN` with `packages: write` |
| `deploy` | `main` only, after `image` | Uses the **`production` environment** and its secrets. Steps below |

**What `deploy` does:**

1. Writes the SSH key and the pinned host key (`DEPLOY_KNOWN_HOSTS`).
2. Copies `compose.yaml` and `Caddyfile` to `~/project-manager`.
3. Logs in to GHCR on the server with the job's own short-lived `GITHUB_TOKEN` (`packages: read`), passed through stdin.
4. Sets `IMAGE=…:sha-<commit>` and runs `docker compose pull app`, then `docker compose up -d --wait`, which waits for the health check.
5. Reloads Caddy, removes unused images (`docker image prune -af`) and logs out of GHCR.

**Why this design:**

- **No GitHub credential is stored on the server.** It is logged in to the registry only during a deploy.
- **The server never builds images.** That matters with 1 GiB of RAM.
- **Each deploy runs an exact commit's image, so you can roll back** ([§9](#9-runbook)).

**Deploy history (14 Oct 2026):**

| Commit | Change | Result |
| --- | --- | --- |
| `b1aaf3f` | App, Dockerfile, Compose, Caddy, CI | test and image passed. There was no deploy job yet |
| `15f721e` | Deploy job added | Deployed |
| `10bf573` | Bare-IP HTTPS (`default_sni`) and Caddy reload | Attempt 1: SSH timed out, never reached the server (network or security group). Attempt 2: deployed |

All commits are authored by `silaselisha`, with no tool attribution.

---

## 7. Keys and secrets inventory

| # | Key / secret | Type | Where it lives | Used by / for | Identifier |
| --- | --- | --- | --- | --- | --- |
| 1 | **`mradi` EC2 key pair** | RSA 2048 private key | `production/keys/mradi.pem` on the operator PC (read-only file). AWS holds the public half as key pair `mradi` | SSH as `ubuntu` and `admin` | `SHA256:LZQOHnyVmeG2ByrX9X/nkuAM862Hc0rrbXZTXSSSOZw` |
| 2 | **`DEPLOY_KEY`** | SSH private key, GitHub secret | GitHub › OGC-Ltd/project-manager › Environments › `production` | The `deploy` job's SSH login as `admin` | It must match a key in `admin`'s `authorized_keys`. The only one there is #1, so this secret **is the `mradi` key** |
| 3 | **`DEPLOY_KNOWN_HOSTS`** | Public host key (not secret) | `production` environment secret | Stops deploys connecting to an impostor server | Server ED25519 host key `SHA256:eVnA/q2bTedRWleQxbS7jBCkDlg3RTF4Qe3ZlOKgVyo` |
| 4 | **`DEPLOY_HOST`**, **`DEPLOY_USER`** | Config (not secret) | `production` environment secrets | Deploy target | `13.246.242.87`, `admin` |
| 5 | **`GITHUB_TOKEN`** | Automatic per-job token | Issued by GitHub per run, expires when the job ends | `image`: push to GHCR (`packages: write`). `deploy`: pull on the server (`packages: read`) | none to manage |
| 6 | **Operator's GitHub login** | HTTPS credential | Windows Credential Manager on the operator PC (used by `git`) | Pushing to the repository | account `silaselisha` |
| 7 | **`ADMIN_CODE`** | 6-digit access code (`R-######`) | Server: `/home/admin/project-manager/.env` (mode 600) | Opens the admin view at `/signin` | **Currently set to the built-in default from the source code**, at the operator's request. Anyone with repo access knows it |
| 8 | **Client link codes** | 6-digit codes, one per link | Database table `links.code` (plain text) | A client needs the link token **and** its code | Listed in the admin view's Links panel, or by `server/links.js` |
| 9 | **Client link tokens** | Random tokens in URLs `/c/<token>` | Database table `links.token` | Identify the client link | Revoke, extend or reactivate in the admin view |
| 10 | **Session cookies** (`pm_sid`) | Random, HttpOnly, Secure, SameSite=Lax | Browsers. The database stores **only a hash** | Keep users signed in until logout | none |
| 11 | **Let's Encrypt account key and certificates** | ECDSA keys | Docker volume `project-manager_caddy-data` | Caddy's TLS | Issuer `Let's Encrypt YE1`, about 6-day certificates |
| 12 | **Docker apt signing key** | GPG public key | Server: `/etc/apt/keyrings/docker.asc` | Verifies Docker packages | none |

**Other files in `production/keys/` not used by this project:** `dashboard.pem`, `fleet.pem`, `logistics.pem`, `server.pem`, `ustawi.pem` (+ `ustawi.zip`), `fleet-server-deploy` (+ `.pub`). They belong to other servers. Do not reuse them here.

**Gaps:**

- `DEPLOY_KEY` is the same key as the operator's own (`mradi`). If the GitHub secret leaks, the server is fully exposed. **Recommended:** create a dedicated deploy key, add its public half to `admin`'s `authorized_keys`, put it in `DEPLOY_KEY`, and keep `mradi.pem` for people only.
- `ADMIN_CODE` is the public default. Change it in `.env` and restart the app (§9) when convenient.
- `mradi.pem` is the only way into the server. Keep a second, offline copy somewhere safe. AWS cannot re-download it.

---

## 8. Budget projection

**Rates** are official AWS on-demand prices for `af-south-1`, from AWS's public pricing data on 14 Oct 2026, unless marked. They exclude tax. A month is 730 hours.

### 8.1 Monthly baseline

| Item | Rate | Quantity | Per month |
| --- | --- | --- | --- |
| EC2 `t3.micro`, Linux, on-demand | $0.0136 / hour | 730 h | **$9.93** |
| EBS root volume, gp3 ¹ | $0.1047 / GB-month | 12 GB | **$1.26** |
| Public IPv4 address ² | $0.005 / hour | 730 h | **$3.65** |
| Data transfer out to the internet ³ | first 100 GB/month free, then about $0.154 / GB | under 100 GB expected | **$0.00** |
| **Total** | | | **≈ $14.84 / month** |

That is about **$178 per year**.

¹ The volume type wasn't readable from the instance. If it is gp2, the volume costs $0.1309/GB, which is $1.57 per month.
² AWS charges for every public IPv4 address, Elastic or not, while it is in use.
³ The egress rate comes from secondary sources; confirm it on the AWS pricing page. A busy month for this app is far below 100 GB.

### 8.2 Possible extras

| Item | Rate | Estimate |
| --- | --- | --- |
| EBS snapshot backups (recommended) | $0.0595 / GB-month | 7 daily snapshots of a 5–6 GB disk are incremental: about **$0.40–1.00 / month** |
| T3 "unlimited" CPU credits | AWS standard $0.05 per vCPU-hour above baseline (confirm for af-south-1) | $0 at today's load. Only sustained high CPU incurs it. The instance can be switched to "standard" credits for a hard cap |
| Upgrade to `t3.small` (2 GiB RAM) | $0.0271 / hour | Instance becomes $19.78, total **≈ $24.70 / month** |
| Upgrade to `t3.medium` (4 GiB RAM) | $0.0542 / hour | Instance becomes $39.57, total **≈ $44.50 / month** |
| Domain name | registrar dependent | Optional |

### 8.3 GitHub (OGC-Ltd organisation)

- **Actions:** a full run (test, image and deploy) takes a few minutes. Private repositories use the organisation's included Actions minutes (2,000 per month on the Free plan).
- **GHCR:** each pushed image adds storage to the private package, about 100 MB compressed per image, though layers are shared between images. The Free plan includes 500 MB of package storage.
  - Delete old `sha-*` versions periodically (GitHub › Packages › project-manager › Versions), or add a cleanup action.
  - Check these against the organisation's actual plan.

### 8.4 When to scale

Signs that `t3.micro` is too small:

- Swap in steady use (`free -h` shows hundreds of MB used).
- Health check failures in `docker compose ps`.
- Slow page loads, or the CPU credit balance (in EC2 monitoring) falling steadily towards zero.

**Disk:** 5.1 GB is free. The image is about 250 MB and is replaced on each deploy. Uploads are the variable: 5 GB is about 200 files at the 25 MB maximum. Grow the EBS volume (online, about $0.10 per GB-month) before it passes 80%.

---

## 9. Runbook

Connect (from the folder that holds `mradi.pem`):

```bash
ssh -i "mradi.pem" admin@ec2-13-246-242-87.af-south-1.compute.amazonaws.com
cd ~/project-manager
```

| Task | Command |
| --- | --- |
| Status | `docker compose ps` |
| Logs | `docker compose logs -f app` / `docker compose logs -f caddy` |
| Restart the app after editing `.env` | `docker compose up -d --wait app` |
| List client links and codes | `docker compose exec -T app node --disable-warning=ExperimentalWarning server/links.js` |
| Add a client link | the same command with `--new "Client name"` |
| Roll back to an earlier commit | `IMAGE=ghcr.io/ogc-ltd/project-manager:sha-<commit> docker compose up -d --wait app`. The server must be logged in to GHCR for this, because deploys log out afterwards. Re-running an older workflow run from GitHub is simpler |
| Redeploy without code changes | GitHub › Actions › CI › Run workflow (on `main`) |
| Disk / memory | `df -h /` · `free -h` · `docker system df` |
| Firewall change | Use the failsafe timer pattern in §3.3 |

Note: `server/links.js` ends with a line saying the admin code defaults to the built-in one. On this server the code comes from `.env`.

---

## 10. Open items

| Priority | Item |
| --- | --- |
| High | **Backups:** schedule daily EBS snapshots (AWS Data Lifecycle Manager) or a nightly `VACUUM INTO` + tar copied off the box |
| High | **Confirm the Elastic IP** in the EC2 console. Allocate and associate one if the IP is not elastic |
| Medium | **Dedicated deploy key** to replace the `mradi` key in `DEPLOY_KEY` |
| Medium | **Change `ADMIN_CODE`** from the public default |
| Low | Disable or lock the `ubuntu` user once `admin` is the routine login |
| Low | Get a domain, then switch Caddy to the `classic` profile |
| Low | GPG commit signing for verified commits |
| Low | Prune old `sha-*` image versions in GHCR |
