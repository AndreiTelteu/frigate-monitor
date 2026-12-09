#!/usr/bin/env bash
# deploy/bootstrap.sh — primul deploy pe un host nou, idempotent.
#
#   ADMIN_EMAIL=... ADMIN_PASSWORD=... bash deploy/bootstrap.sh
#
# Presupune că repo-ul e deja clonat și că directorul curent e rădăcina lui. Nu atinge
# Frigate: îi vorbește doar prin `frigate:5000` (host-gateway) și prin nimic altceva.
#
# Ce face, în ordine:
#   1. scrie .env dacă nu există, cu APP_KEY și DB_PASSWORD generate local;
#   2. construiește imaginea aplicației;
#   3. pornește stack-ul (postgres, redis, app, nginx);
#   4. așteaptă ca app-ul să fie sănătos;
#   5. rulează migrările;
#   6. creează primul cont, doar dacă nu există niciunul.

set -euo pipefail

COMPOSE_FILES=(-f docker-compose.yml -f deploy/docker-compose.prod.yml -f deploy/docker-compose.vpn.yml)
HTTP_PORT="${HTTP_PORT:-8088}"

cd "$(dirname "$0")/.."

if [ ! -f Cargo.toml ] || [ ! -f deploy/docker-compose.prod.yml ]; then
    echo "bootstrap: rulează din rădăcina repo-ului frigate-monitor" >&2
    exit 1
fi

compose() { docker compose "${COMPOSE_FILES[@]}" "$@"; }

# ── 1. .env ────────────────────────────────────────────────────────────────────────────
if [ -f .env ]; then
    echo "bootstrap: .env există, îl păstrez neatins"
else
    echo "bootstrap: generez .env"

    if [ -z "${ADMIN_EMAIL:-}" ] || [ -z "${ADMIN_PASSWORD:-}" ]; then
        echo "bootstrap: ADMIN_EMAIL și ADMIN_PASSWORD sunt obligatorii la primul deploy" >&2
        exit 1
    fi

    app_key="base64:$(openssl rand -base64 32 | tr -d '\n')"
    db_password="$(openssl rand -hex 16)"

    umask 077
    cat > .env <<EOF
APP_NAME="Frigate Monitor"
APP_ENV=production
APP_KEY=${app_key}
APP_DEBUG=false
APP_URL=http://${APP_URL_HOST:-localhost}:${HTTP_PORT}
# Hosturi suplimentare acceptate in productie, separate prin virgula. Lista le inlocuieste
# pe cele implicite, deci include si hostul din APP_URL: nvr,nvr.lan,monitor.exemplu.ro
TRUSTED_HOSTS=${TRUSTED_HOSTS:-}
# Proxy-uri de incredere (CIDR sau `*`). Gol = nimic nu e de incredere.
TRUSTED_PROXIES=${TRUSTED_PROXIES:-}
SERVER_HOST=0.0.0.0
SERVER_PORT=8080
LOG_CHANNEL=stderr
LOG_LEVEL=info
TZ=Europe/Bucharest

DB_CONNECTION=postgres
DB_PASSWORD=${db_password}
DATABASE_URL=postgres://frigate_monitor:${db_password}@postgres:5432/frigate_monitor
DB_URL=postgres://frigate_monitor:${db_password}@postgres:5432/frigate_monitor

SESSION_DRIVER=cookie
SESSION_LIFETIME=259200
CACHE_STORE=redis
REDIS_URL=redis://redis:6379
QUEUE_CONNECTION=sync
FILESYSTEM_DISK=local
MAIL_MAILER=log
INERTIA_SSR=false

FRIGATE_URL=http://frigate:5000
FRIGATE_TOKEN=
FRIGATE_COOKIE=

HTTP_PORT=${HTTP_PORT}
BIND_ADDR=${BIND_ADDR:-0.0.0.0}

ADMIN_NAME=${ADMIN_NAME:-Admin}
ADMIN_EMAIL=${ADMIN_EMAIL}
ADMIN_PASSWORD=${ADMIN_PASSWORD}
EOF
    echo "bootstrap: .env scris (0600)"
fi

# ── 2. data first, so the worker never meets an empty schema ───────────────────────────
echo "bootstrap: construiesc imaginea (poate dura câteva minute)"
compose build app

echo "bootstrap: pornesc baza și cache-ul"
compose up -d postgres redis

echo -n "bootstrap: aștept baza "
db_ready=0
for _ in $(seq 1 40); do
    if compose exec -T postgres pg_isready -U frigate_monitor -d frigate_monitor >/dev/null 2>&1; then
        db_ready=1
        break
    fi
    echo -n "."
    sleep 2
done
echo

if [ "$db_ready" -ne 1 ]; then
    echo "bootstrap: baza nu a pornit" >&2
    compose logs --tail 30 postgres >&2
    exit 1
fi

echo "bootstrap: rulez migrările"
compose run --rm --no-deps app ./frigate-monitor migrate --force

users="$(compose exec -T postgres psql -U frigate_monitor -d frigate_monitor -tAc 'select count(*) from users' | tr -d '[:space:]')"
if [ "$users" = "0" ]; then
    echo "bootstrap: creez primul cont din ADMIN_*"
    compose run --rm --no-deps app ./frigate-monitor db:seed --force
else
    echo "bootstrap: există deja $users cont(uri), nu rulez seeder-ul"
fi

# ── 3. aplicația, după ce schema există ────────────────────────────────────────────────
echo "bootstrap: pornesc aplicația"
compose up -d

# ── 4. sănătate ────────────────────────────────────────────────────────────────────────
echo -n "bootstrap: aștept aplicația "
healthy=0
for _ in $(seq 1 60); do
    if curl -fsS -m 2 "http://127.0.0.1:${HTTP_PORT}/up" >/dev/null 2>&1; then
        healthy=1
        break
    fi
    echo -n "."
    sleep 3
done
echo

if [ "$healthy" -ne 1 ]; then
    echo "bootstrap: aplicația nu a răspuns pe :${HTTP_PORT}/up; logurile:" >&2
    compose logs --tail 40 app >&2
    exit 1
fi

echo
echo "bootstrap: gata"
compose ps
echo
echo "  aplicația:  http://<host>:${HTTP_PORT}  (login: ${ADMIN_EMAIL:-vezi .env})"
echo "  următorul pas: expune portul ${HTTP_PORT} prin VPN (Netbird) și verifică /up"
