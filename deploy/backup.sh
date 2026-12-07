#!/bin/sh
# deploy/backup.sh — backup logic zilnic pentru Postgres (PBI 031).
#
# Rulează pe hostul de deploy, din orice director (își găsește singur rădăcina
# repo-ului). Nu are nevoie de pg_dump/psql pe host: totul rulează în containerul
# `postgres`, prin `docker compose exec`.
#
#   ./deploy/backup.sh
#   BACKUP_DIR=/var/backups/frigate-monitor RETENTION_DAYS=30 ./deploy/backup.sh
#
# Ce face:
#   1. `pg_dump -Fc` (format custom, comprimat, restaurabil selectiv cu pg_restore);
#   2. verifică arhiva cu `pg_restore --list` — un fișier trunchiat nu trece;
#   3. șterge dump-urile mai vechi de RETENTION_DAYS zile (implicit 14).
#
# Un dump pe același disc NU protejează de un disc mort: copiază BACKUP_DIR periodic
# pe alt host (rsync/restic), vezi deploy/RUNBOOK.md §6.
#
# Ieșire: 0 la succes, non-zero la orice eroare (cronul vede eșecul).

set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT"

BACKUP_DIR=${BACKUP_DIR:-"$ROOT/deploy/backups"}
RETENTION_DAYS=${RETENTION_DAYS:-14}
DB_NAME=${DB_NAME:-frigate_monitor}
DB_USER=${DB_USER:-frigate_monitor}

log() {
    printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"
}

compose() {
    docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml "$@"
}

if ! command -v docker >/dev/null 2>&1; then
    log "ERROR: docker nu e în PATH."
    exit 1
fi

umask 077
mkdir -p "$BACKUP_DIR"

# Un singur backup o dată: două cron-uri suprapuse ar consuma I/O și spațiu degeaba.
lock_dir="$BACKUP_DIR/.backup.lock"
if ! mkdir "$lock_dir" 2>/dev/null; then
    log "ERROR: alt backup pare să ruleze deja ($lock_dir)."
    exit 1
fi

part=""
cleanup() {
    if [ -n "$part" ]; then
        rm -f "$part"
    fi
    rmdir "$lock_dir" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

stamp=$(date -u +%Y%m%dT%H%M%SZ)
file="$BACKUP_DIR/${DB_NAME}-${stamp}.dump"
part="$file.part"

log "pg_dump $DB_NAME -> $file"
compose exec -T postgres pg_dump \
    -U "$DB_USER" \
    -d "$DB_NAME" \
    -Fc \
    --no-owner \
    --no-privileges \
    > "$part"

# Atomic: un dump incomplet nu primește niciodată numele final.
mv "$part" "$file"
part=""

# Arhiva e validă doar dacă pg_restore îi poate citi cuprinsul.
compose exec -T postgres pg_restore --list < "$file" > /dev/null

log "OK: $(wc -c < "$file" | tr -d ' ') bytes, arhivă verificată"

# Retenție: șterge doar dump-urile acestei baze, mai vechi de N zile.
find "$BACKUP_DIR" -type f -name "${DB_NAME}-*.dump" -mtime +"$RETENTION_DAYS" -print |
    while IFS= read -r old; do
        rm -f "$old"
        log "pruned $old"
    done
