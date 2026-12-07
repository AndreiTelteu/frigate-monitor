#!/usr/bin/env bash
# deploy/update.sh — actualizare automată, sigură, pentru cron.
#
#   deploy/update.sh            # face treaba doar dacă upstream are un commit nou
#   deploy/update.sh --check    # spune doar dacă există ceva nou (exit 0/1)
#
# Instalare în crontab (zilnic la 04:10):
#   10 4 * * * /home/andrei/frigate-monitor/deploy/update.sh >> /home/andrei/frigate-monitor/deploy/updates.log 2>&1
#
# Regulile jocului:
#   * nu face nimic dacă HEAD local e deja la fel cu upstream — deci „doar dacă găsește
#     o versiune nouă" e chiar condiția de rulare;
#   * rămâne pe un branch: un HEAD detașat n-are upstream, iar următoarea rulare ar muri;
#   * imaginea curentă e etichetată `previous` înainte de rebuild;
#   * dacă stack-ul nu e sănătos după update, revine la commit-ul și imaginea anterioară;
#   * orice eșec se vede în log și lasă sistemul în starea de dinainte.

set -euo pipefail

COMPOSE_FILES=(-f docker-compose.yml -f deploy/docker-compose.prod.yml -f deploy/docker-compose.vpn.yml)
HTTP_PORT="${HTTP_PORT:-8088}"
IMAGE="frigate-monitor/app:local"

cd "$(dirname "$0")/.."

if [ ! -d .git ]; then
    echo "$(date -Is) update: nu sunt într-un checkout git" >&2
    exit 1
fi

compose() { docker compose "${COMPOSE_FILES[@]}" "$@"; }

healthy() {
    for _ in $(seq 1 40); do
        if curl -fsS -m 2 "http://127.0.0.1:${HTTP_PORT}/up" >/dev/null 2>&1; then
            return 0
        fi
        sleep 3
    done
    return 1
}

# Un checkout detașat nu are upstream: îl readucem pe branch înainte de orice comparație.
if [ "$(git rev-parse --abbrev-ref HEAD)" = "HEAD" ]; then
    git checkout --quiet main
fi

git fetch --quiet origin
local_rev="$(git rev-parse HEAD)"
remote_rev="$(git rev-parse origin/main)"

if [ "$local_rev" = "$remote_rev" ]; then
    if [ "${1:-}" = "--check" ]; then
        echo "$(date -Is) update: nimic nou (${local_rev:0:8})"
        exit 1
    fi
    # Fără zgomot în cron: ieșire normală când nu e nimic de făcut.
    exit 0
fi

if [ "${1:-}" = "--check" ]; then
    echo "$(date -Is) update: disponibil ${remote_rev:0:8} (local ${local_rev:0:8})"
    exit 0
fi

echo "$(date -Is) update: ${local_rev:0:8} -> ${remote_rev:0:8}"

# Imaginea de dinainte, ca să existe o cale de întoarcere fără rebuild.
if docker image inspect "$IMAGE" >/dev/null 2>&1; then
    docker tag "$IMAGE" "${IMAGE%:*}:previous"
    had_previous=1
else
    had_previous=0
fi

rollback() {
    echo "$(date -Is) update: ROLLBACK la ${local_rev:0:8}" >&2
    git reset --hard --quiet "$local_rev"
    if [ "$had_previous" -eq 1 ]; then
        docker tag "${IMAGE%:*}:previous" "$IMAGE"
    fi
    compose up -d >/dev/null
    compose logs --tail 30 app >&2 || true
    exit 1
}

# `merge --ff-only`, nu `checkout <sha>`: altfel HEAD se detașează și următoarea rulare
# nu mai are upstream cu care să se compare.
git merge --ff-only --quiet "$remote_rev"

# Un fișier de config montat cu bind într-un container leagă inodul, nu calea: după ce git
# rescrie `deploy/nginx.conf`, containerul vechi continuă să vadă conținutul vechi până e
# recreat. Fără asta, un update care schimbă nginx pare aplicat și nu e.
nginx_config_changed=0
if ! git diff --quiet "$local_rev" "$remote_rev" -- \
    deploy/nginx.conf deploy/nginx.prod.conf \
    deploy/docker-compose.prod.yml deploy/docker-compose.vpn.yml; then
    nginx_config_changed=1
fi

if ! compose build app; then
    echo "$(date -Is) update: build eșuat" >&2
    rollback
fi

compose up -d

if [ "$nginx_config_changed" -eq 1 ]; then
    echo "$(date -Is) update: configurația nginx s-a schimbat, recreez containerul"
    compose up -d --force-recreate nginx
fi

compose run --rm --no-deps app ./frigate-monitor migrate --force || rollback

if ! healthy; then
    echo "$(date -Is) update: aplicația nu e sănătoasă după update" >&2
    rollback
fi

echo "$(date -Is) update: ok, rulează ${remote_rev:0:8}"
compose ps
