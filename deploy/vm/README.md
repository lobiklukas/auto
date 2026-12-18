# auto on a single VM

One Linux VM with Docker runs three containers from `compose.yml`:

| Service  | What                                                                                            |
| -------- | ----------------------------------------------------------------------------------------------- |
| `server` | The Bun server (`src/platform/bun/main.ts`): API, hooks, UI, SQLite at `/srv/auto/data/auto.db` |
| `worker` | An executor worker (`src/executor/main.ts`), 2 slots, pulling from `http://server:8080`         |
| `caddy`  | Ports 80/443, automatic TLS for `AUTO_DOMAIN`, security headers, proxies to the server          |

The server is reachable only through Caddy, which does not expose `/api/executor/*`: the worker reaches
the server directly. Both app containers run the image built from the repository's
`Dockerfile` (Bun 1.4.5, user `bun`, uid 1000). Host directories:

| Path              | Mounted in | Holds                                                          |
| ----------------- | ---------- | -------------------------------------------------------------- |
| `/srv/auto/data`  | server     | `auto.db` (+ `-wal`/`-shm` while running): all of auto's state |
| `/srv/auto/state` | worker     | Each run's `AUTO_STATE_DIR`, kept across attempts              |

The worker runs `process` workflows as its own child processes, so a workflow can read what the worker
container can: its state directory and `AUTO_EXECUTOR_TOKEN`.

## First deploy

On the VM (Docker Engine with the compose plugin, ports 80 and 443 open, `AUTO_DOMAIN` resolving to the VM;
with no DNS record, `<the VM's IP with dashes>.sslip.io` resolves to the IP, e.g. `35-210-199-209.sslip.io`):

```sh
git clone <this repository> /opt/auto && cd /opt/auto/deploy/vm
sudo install -d -o 1000 -g 1000 -m 700 /srv/auto/data /srv/auto/state

cp .env.example .env && chmod 600 .env
# Fill in .env: AUTO_DOMAIN, and
#   AUTO_ADMIN_TOKEN    openssl rand -hex 32
#   AUTO_EXECUTOR_TOKEN openssl rand -hex 32
#   AUTO_SECRET_KEY     openssl rand -base64 32

docker compose up -d --build
docker compose ps                                  # server healthy, worker and caddy up
. ./.env && curl https://$AUTO_DOMAIN/api/health  # {"name":"auto","status":"ok"}
```

The server applies `migrations/` at boot and records them in `auto_migrations`. Open the UI at
`https://$AUTO_DOMAIN` and sign in with `AUTO_ADMIN_TOKEN`.

Smoke test with the bundled example (`examples/` is in the image, next to the worker's working directory;
needs `jq`):

```sh
. ./.env && BASE=https://$AUTO_DOMAIN
ID=$(curl -s -X POST $BASE/api/automations -H "authorization: Bearer $AUTO_ADMIN_TOKEN" \
  -H 'content-type: application/json' \
  -d '{"name":"hello","repo":"examples/hello-auto","env":[{"key":"GREETING","value":"hola"}]}' | jq -r .id)
RUN=$(curl -s -X POST $BASE/hooks/$ID -H 'content-type: application/json' -d '{"name":"vm"}' | jq -r .run.id)
curl -s $BASE/api/runs/$RUN/logs -H "authorization: Bearer $AUTO_ADMIN_TOKEN" | jq -r '.chunks[].text'
```

## Update

```sh
cd /opt/auto && git pull
cd deploy/vm && docker compose up -d --build
```

Back up first (below): new migrations apply on the next boot and are not reversible. The server stops
taking requests on SIGTERM, gives in-flight ones 20 s and background work 10 s, then closes the database.
A restarted worker loses its running runs; they are requeued (`resume`, same attempt budget) once their
lease expires, `AUTO_LEASE_MS` (60 s) after the last heartbeat.

## Backup and restore

Everything is in one SQLite file. An online copy, consistent while the server runs:

```sh
docker compose exec server bun -e "new (require('node:sqlite').DatabaseSync)(process.env.AUTO_DB_PATH).exec(\"VACUUM INTO '/srv/auto/data/backup.db'\")"
sudo install -m 600 /srv/auto/data/backup.db /var/backups/auto-$(date +%F).db   # then copy it off the VM
sudo rm /srv/auto/data/backup.db
```

`VACUUM INTO` refuses to overwrite: move each backup away before taking the next. The database holds
webhook payloads and encrypted secrets, so neither it nor a backup is readable by other users (mode 600
in directories of mode 700). Stored secrets are encrypted with `AUTO_SECRET_KEY`, so keep `.env` (in a
password manager, not next to the backup).

Take copies with `VACUUM INTO` (or the sqlite3 shell's `.backup`), never by holding a write transaction
open in a shell: the server's SQLite driver is synchronous, so each of its writes waits for that lock
(at most 1 s, then fails) with every request blocked meanwhile.

To restore, stop the server, replace the file and drop the WAL files of the old one:

```sh
docker compose stop server worker
sudo install -o 1000 -g 1000 -m 600 /var/backups/auto-<date>.db /srv/auto/data/auto.db
sudo rm -f /srv/auto/data/auto.db-wal /srv/auto/data/auto.db-shm
docker compose up -d
```

## Rotating tokens

Edit `.env`, then recreate the containers that read the value:

| Value                 | Apply with                           | Effect                                                                                       |
| --------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------- |
| `AUTO_ADMIN_TOKEN`    | `docker compose up -d server`        | Every UI session ends (the cookie is derived from the token); API clients need the new token |
| `AUTO_EXECUTOR_TOKEN` | `docker compose up -d server worker` | Running runs are lost and requeued after their lease, as on an update                        |
| `AUTO_SECRET_KEY`     | `docker compose up -d server`        | Stored secrets become unreadable: re-enter every secret's value in the UI after the change   |

A secret's value (in the UI or `PATCH /api/secrets/:id`) is rotated independently of the key.

## Operations

```sh
docker compose logs -f server worker     # structured logs
docker compose restart worker            # a stuck worker; its runs are requeued after their lease
```

Caddy keeps its certificates in the `caddy-data` volume; do not delete it, or Let's Encrypt rate limits
may apply on the next start.
