# Holdfast

[![CI](https://github.com/TejendraDharikar/holdfast/actions/workflows/ci.yml/badge.svg)](https://github.com/TejendraDharikar/holdfast/actions/workflows/ci.yml)

Holdfast deploys your apps to one server when you push to GitHub. If a new version breaks, it puts the last good one back by itself and records what went wrong.

It is a learning project, built to understand what happens inside tools like Vercel or Kubernetes. It runs on your own computer or on a small Ubuntu server.

![A release in progress: five of six stages reached, with live logs](docs/release.png)

## What happens when you push

1. GitHub sends a signed webhook. The API checks the signature and saves a queued deployment.
2. The worker fetches the branch's newest commit and builds its Dockerfile.
3. The new container starts **beside** the old one and must answer two health checks in a row.
4. Caddy sends visitors to the new version. The old one keeps running.
5. For five minutes, Holdfast checks the app the way a visitor reaches it.
6. If all is well, the new version is `live` and the old one is removed. If three checks fail in a row, visitors go back to the old version and an incident is saved.

With the normal settings, a broken version is replaced about 15 seconds after it starts failing, or within about 5 if it crashes.

![A rolled-back release, showing the reason and the app's last output](docs/rollback.png)

## Try it

You need Linux, Docker, Node.js 22.18 or newer, and [pnpm](https://pnpm.io/installation). Ports 4200, 4300, 5434, 6379 and 8080 must be free.

```bash
pnpm install
pnpm env:create     # creates .env with new secrets
pnpm services       # starts PostgreSQL, Redis and Caddy in Docker
pnpm db:migrate
```

Deploy any local repo that has a Dockerfile. This needs no GitHub setup:

```bash
pnpm deploy:local ../my-app --port 3000 --watch-seconds 20
```

The app is then at `http://my-app.localhost:8080`. Run a command without arguments to see all its options.

### Deploy from GitHub

Start each of these in its own terminal:

```bash
pnpm worker
pnpm api
pnpm web            # the dashboard, at http://localhost:4300
```

Sign in with `DASHBOARD_PASSWORD` from `.env`, then add a repo. Its first deployment starts within a minute:

```bash
pnpm app:add owner/my-app --port 3000
```

To deploy on every push, add a webhook in the repo's settings on GitHub:

| Setting | Value |
|---|---|
| Payload URL | `https://<your public address>/webhooks/github` |
| Content type | `application/json` |
| Secret | `GITHUB_WEBHOOK_SECRET` from `.env` |
| Events | Just the push event |

GitHub can't reach `localhost`, so on a development machine you need a tunnel to port 4200. Private repos also need a `GITHUB_TOKEN` in `.env`.

## Run it on a server

You need a new Ubuntu 24.04 server that is used for nothing else, preferably with 4 GB of memory or more, and a domain with two DNS records that point to it:

| Type | Name | Value |
|---|---|---|
| A | `holdfast.example.com` | the server's IP address |
| A | `*.example.com` | the server's IP address |

Sign in to the server with an SSH key, then run as root:

```bash
git clone https://github.com/TejendraDharikar/holdfast.git /opt/holdfast
/opt/holdfast/deploy/setup.sh example.com
```

This installs Docker and Node.js, turns on a firewall and automatic security updates, turns off SSH passwords if you have a key, creates the secrets, and starts everything. Then:

```bash
holdfast password                 # for https://holdfast.example.com
holdfast webhook-secret           # for the webhook on GitHub
holdfast add owner/my-app         # served at https://my-app.example.com
```

The webhook's address is `https://holdfast.example.com/webhooks/github`. To update Holdfast, run `cd /opt/holdfast && git pull && deploy/setup.sh`. Your apps keep running, but visitors can get errors for a few seconds if Caddy's settings changed.

The database is backed up every night to `/var/backups/holdfast`, and the newest 14 copies are kept. They are on the same server, so copy them somewhere else too. `holdfast restore <file>` goes back to one.

On every push, CI runs [`rehearse.sh`](deploy/rehearse.sh): it sets up a fresh Ubuntu machine, deploys an app, breaks it, and restores a backup.

## Monitoring

Optional, and off until you start it. Prometheus collects the numbers and Grafana shows them: whether each app is up, its traffic, errors and response times, how releases ended, and the server's disk, memory and processor.

```bash
pnpm monitoring                   # on your own computer: http://localhost:4400
holdfast monitoring on            # on a server. It prints how to open Grafana from your computer
```

![The Grafana dashboard: an app whose newest release was rolled back after its requests started failing](docs/monitoring.png)

It uses about 350 MB of memory. Nothing of it can be reached from the internet, and none of it can use Docker. On a server, Grafana opens through an SSH tunnel, so it needs no password.

The alert rules are in [`alerts.yml`](infra/monitoring/prometheus/alerts.yml), with [their own tests](infra/monitoring/prometheus/alerts.test.yml) (`pnpm test:alerts`). Alerts show up on the dashboard but aren't sent anywhere yet.

If you started Caddy before monitoring existed, it doesn't count visitors yet. On your own computer, turn that on once:

```bash
curl -X PUT -H 'Content-Type: application/json' -d '{"per_host":true}' http://127.0.0.1:2019/config/apps/http/metrics
```

## How it fits together

```mermaid
flowchart LR
  GitHub -- signed webhook --> API
  Browser -- password --> Web[Dashboard] --> API
  API --> DB[(PostgreSQL)]
  API -. wake up .-> Redis -.-> Worker
  Worker --> DB
  Worker -- build, start, stop --> Docker
  Worker -- choose version --> Caddy
  Visitor --> Caddy --> App[App containers]
```

| Folder | What it does |
|---|---|
| `packages/core` | The rules: allowed states, health decisions, incidents. No dependencies |
| `packages/db` | PostgreSQL through Prisma, and the lock that allows only one worker |
| `packages/queue` | The wake-up message from the API to the worker, through BullMQ |
| `apps/api` | Webhooks, login, and the dashboard's data and live log stream |
| `apps/worker` | Builds, releases, health checks and rollbacks. The only part that uses Docker |
| `apps/web` | The dashboard, in Next.js |
| `deploy` | Server setup, system services and backups |
| `infra` | Settings for Caddy, Prometheus and Grafana |

To follow one release through the code, start at [`releaser.ts`](apps/worker/src/releaser.ts).

```mermaid
stateDiagram-v2
  direction LR
  [*] --> queued
  queued --> building
  building --> starting
  starting --> checking
  checking --> watching
  watching --> live
  live --> superseded
  queued --> superseded
  building --> build_failed
  starting --> release_failed
  checking --> release_failed
  watching --> rolled_back
  watching --> release_failed: no older version
```

## Decisions

**`live` means proven, not just running.** A version that gets traffic is only `watching`. So the version to go back to is always the app's current `live` one.

**Stopping the worker at any moment is safe.** Every step is saved before the next one starts, and a new worker finishes or undoes whatever was left. A normal shutdown works the same way as a crash.

**The queue is in PostgreSQL. Redis only wakes the worker.** The worker also looks for work every minute, so a push survives Redis being down.

**A push is only a hint.** GitHub can deliver webhooks late or out of order, so the worker asks which commit the branch is on now and releases that one.

**Caddy's routes are replaced as a whole list.** Caddy can change one route by its ID, but it turns the ID into a position first. When two apps changed routes at the same moment, one could overwrite the other. Now a change is refused if anything else changed since the list was read.

## Security

- Only the worker uses the Docker socket. Whoever controls that socket is root on the server.
- The API, databases, app containers and Caddy's admin API listen on `127.0.0.1` only.
- On a server, only SSH, HTTP and HTTPS are open. Only names of apps you added get a certificate.
- Webhooks need a valid GitHub signature. The dashboard needs a password of at least 16 characters.
- App containers have limits on memory, processes and log size, and can't gain new privileges.
- An app's environment values are hidden in logs and incidents. This matches exact values of six characters or more, so short or encoded secrets still get through.

Holdfast builds and runs the code you give it. Only use it with **repos you trust**.

## Limits

- **Rollback restores code, not data.** If a release changes the database, the old version must still work with the new structure.
- **Switching isn't perfectly lossless.** Caddy closes open connections when its settings change. In a load test with about 20,000 requests on new connections, 12 failed across 30 switches.
- **An app that fails every second check passes**, because it never fails three times in a row.
- **If the server restarts during the five-minute watch**, the new version is rolled back, because it was never proven. Press "Deploy again" on the dashboard to retry it.
- **After a release is live**, Docker restarts it if it crashes, but Holdfast no longer rolls it back. Monitoring shows when it is down.
- **Monitoring runs on the server it watches**, so it can't tell you that the whole server is down.
- **On your own computer, visits from a browser are counted under `_other`**, because the address contains a port.
- **Release logs** stop at 5,000 lines each, and old ones are never deleted.
- One server, one user, and apps with a Dockerfile only.

## Tests

```bash
pnpm check          # types and fast tests, with no services needed
pnpm test:docker    # real releases, rollbacks and a killed worker. Needs `pnpm services`
```

The fast tests run whole releases on a simulated server and clock, so a five-minute watch takes no time. The Docker tests repeat the important cases with real containers, including killing the worker in the middle of a release. Stop your own worker before running them, because both use the same Caddy.
