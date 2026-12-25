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

| Path                   | Mounted in | Holds                                                                         |
| ---------------------- | ---------- | ----------------------------------------------------------------------------- |
| `/srv/auto/data`       | server     | `auto.db` (+ `-wal`/`-shm` while running): all of auto's state                |
| `/srv/auto/state`      | worker     | Each run's `AUTO_STATE_DIR` and git checkout, kept for `AUTO_STATE_RETENTION` |
| `/srv/auto/mirrors`    | worker     | One bare git mirror per automation repository URL                             |
| `/var/run/docker.sock` | worker     | The host's Docker daemon, for `runtime: "container"`                          |

The worker runs `process` workflows as its own child processes, with its groups, so a `process` workflow
can do what the worker container can: read its state directory and `AUTO_EXECUTOR_TOKEN`, and use the
Docker socket, which makes it root on the VM. Use `runtime: "container"` (without `docker: true`) for
anything else: each attempt runs in a container of its own (`auto-<runId>-<attempt>`), started through the
host's daemon as uid 1000 with only the run's checkout and state dir mounted read-write and its
repository's mirror read-only. A run container is on Docker's default bridge, where `AUTO_URL`
(`http://server:8080`) does not resolve: a workflow that calls auto's API goes through `AUTO_DOMAIN`.

### Container runs: same paths, and the socket is root

- **Same-path mounts.** The worker starts run containers through the host's daemon, which resolves every
  bind mount on the host. So `/srv/auto/state` and `/srv/auto/mirrors` are mounted into the worker at
  the same paths as on the host, and a run sees its checkout and state dir at those host paths too. A
  workflow that drives Docker itself (`docker: true`, e.g. `docker compose` with bind mounts) can then
  pass its own paths to the daemon unchanged. Do not remap these directories in `compose.yml`.
- **The Docker socket is root on the VM.** The worker needs it (`group_add: DOCKER_GID`), and so do a
  run with `docker: true`, which gets the socket and its group, and every `process` run, which inherits
  the worker's groups: such a workflow can do anything root can on the VM, and so can anyone who can
  change its repository or steer it through its input (an event payload, such as a Sentry issue's text,
  that the workflow hands to an agent). Keep `process` and `docker: true` to trusted repositories on a
  VM that runs nothing else, and give their tokens the narrowest scopes.
- **The network is not isolated.** Every container, a run's or the worker's, has unrestricted egress and
  can reach the ports of other runs' containers. On a cloud VM it can also reach the metadata server
  (`169.254.169.254`), which on GCP hands any caller a token of the VM's service account. Create the VM
  without a service account (`gcloud compute instances create … --no-service-account --no-scopes`), and
  block the metadata server for containers (the `DOCKER-USER` chain filters container traffic only):

  ```sh
  sudo tee /etc/systemd/system/auto-block-metadata.service >/dev/null <<'UNIT'
  [Unit]
  Description=Block the cloud metadata server for containers
  After=docker.service
  Requires=docker.service

  [Service]
  Type=oneshot
  RemainAfterExit=yes
  ExecStart=/bin/sh -c 'iptables -C DOCKER-USER -d 169.254.169.254 -j DROP 2>/dev/null || iptables -I DOCKER-USER -d 169.254.169.254 -j DROP'

  [Install]
  WantedBy=multi-user.target
  UNIT
  sudo systemctl enable --now auto-block-metadata
  ```

- **One worker per `AUTO_WORKER_ID`.** The janitor takes a container labelled with its own worker id but
  not held by it for an orphan and removes it, so two live workers with one id remove each other's
  running containers. Do not scale the `worker` service; a second worker needs a service of its own with
  another `AUTO_WORKER_ID`.
- **Cleanup.** When an attempt ends (finished, cancelled, timed out or its lease lost), the worker removes
  the run's containers and every compose project named `auto-<runId>` or `auto-<runId>-<suffix>`, with
  their volumes and networks. At start and every hour, it removes the containers of runs it no longer
  holds (labels `auto.run` and `auto.worker`, hence the fixed, unique `AUTO_WORKER_ID`). Anything else a
  `docker: true` workflow starts is its own to remove. A run's state dir, checkout and kept config are
  pruned `AUTO_STATE_RETENTION` (default 7 days) after the run ends. Named cache volumes
  (`auto-cache-<automationId>-<name>`) are kept; remove them with `docker volume rm` when unused. Images
  built from a `dockerfile` (`auto-image:<hash>`) pile up; remove them now and then with
  `docker image ls --quiet auto-image | xargs -r docker image rm` (images still in use stay). Mirrors are never garbage-collected (a
  checkout borrows their objects); they grow with their repositories.

## First deploy

On the VM (Docker Engine with the compose plugin, the metadata server blocked as above, ports 80 and 443
open, `AUTO_DOMAIN` resolving to the VM; with no DNS record, `<the VM's IP with dashes>.sslip.io` resolves
to the IP, e.g. `35-210-199-209.sslip.io`):

```sh
git clone <this repository> /opt/auto && cd /opt/auto/deploy/vm
sudo install -d -o 1000 -g 1000 -m 700 /srv/auto/data /srv/auto/state /srv/auto/mirrors

cp .env.example .env && chmod 600 .env
# Fill in .env: AUTO_DOMAIN, and
#   DOCKER_GID          getent group docker | cut -d: -f3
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

## Users

To let people sign in with their own account, fill in the sign-in values of `.env` (`AUTO_AUTH_SECRET`, then Google,
GitHub and/or Resend; `.env.example` lists the callback URLs) and run `docker compose up -d server`. Log in with
`AUTO_ADMIN_TOKEN`, open **Team**, invite yourself as an owner, and sign in with that address. Every member can use
every secret and, through a `process` workflow, the VM: invite only people you trust with both.

## Rotating tokens

Edit `.env`, then recreate the containers that read the value:

| Value                 | Apply with                           | Effect                                                                                          |
| --------------------- | ------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `AUTO_ADMIN_TOKEN`    | `docker compose up -d server`        | Every session opened with the token ends (users stay signed in); API clients need the new token |
| `AUTO_AUTH_SECRET`    | `docker compose up -d server`        | Every signed-in user has to sign in again                                                       |
| `AUTO_EXECUTOR_TOKEN` | `docker compose up -d server worker` | Running runs are lost and requeued after their lease, as on an update                           |
| `AUTO_SECRET_KEY`     | `docker compose up -d server`        | Stored secrets become unreadable: re-enter every secret's value in the UI after the change      |

A secret's value (in the UI or `PATCH /api/secrets/:id`) is rotated independently of the key.

## Operations

```sh
docker compose logs -f server worker     # structured logs
docker compose restart worker            # a stuck worker; its runs are requeued after their lease
```

Caddy keeps its certificates in the `caddy-data` volume; do not delete it, or Let's Encrypt rate limits
may apply on the next start.
