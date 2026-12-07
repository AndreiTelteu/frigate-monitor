#!/bin/sh
# deploy/restore.sh — verificare și restaurare din dump (PBI 031).
#
#   ./deploy/restore.sh verify <dump>            # DOAR CITEȘTE: restore într-o bază scratch
#   ./deploy/restore.sh restore <dump> --yes     # DISTRUCTIV: înlocuiește baza live
#
# `verify` creează `frigate_monitor_restore_<timestamp>`, restaurează acolo, afișează
# numărul de rânduri din tabelele de business și șterge baza scratch la final. Nu atinge
# baza aplicației. Folosește-l după fiecare backup nou, ca să știi că backup-ul chiar
# se restaurează (un dump netestat nu e backup).
#
# `restore` oprește app+nginx, șterge baza, o recreează și restaurează. Cere `--yes`
# pentru că nu există undo. Înainte de el, fă un backup proaspăt: ./deploy/backup.sh
#
# Ieșire: 0 la succes, non-zero la orice eroare.

set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT"

DB_NAME=${DB_NAME:-frigate_monitor}
DB_USER=${DB_USER:-frigate_monitor}

log() {
    printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"
}

compose() {
    docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml "$@"
}

usage() {
    cat <<'EOF'
Usage:
  deploy/restore.sh verify <dump>
  deploy/restore.sh restore <dump> --yes

  <dump>   fișier produs de deploy/backup.sh (format custom, pg_dump -Fc)
EOF
}

counts() {
    database=$1
    compose exec -T postgres psql -U "$DB_USER" -d "$database" -At -v ON_ERROR_STOP=1 -c "
        SELECT 'users=' || count(*) FROM users
        UNION ALL SELECT 'settings=' || count(*) FROM settings
        UNION ALL SELECT 'tags=' || count(*) FROM tags
        UNION ALL SELECT 'saved_views=' || count(*) FROM saved_views
        UNION ALL SELECT 'event_notes=' || count(*) FROM event_notes
        UNION ALL SELECT 'events=' || count(*) FROM events
        UNION ALL SELECT 'frigate_servers=' || count(*) FROM frigate_servers;"
}

mode=${1:-}
if [ $# -lt 2 ]; then
    usage
    exit 2
fi
dump=$2

if [ ! -f "$dump" ]; then
    log "ERROR: dump-ul nu există: $dump"
    exit 2
fi

case "$mode" in
    verify)
        scratch="${DB_NAME}_restore_$(date -u +%Y%m%d%H%M%S)"

        cleanup_scratch() {
            compose exec -T postgres dropdb -U "$DB_USER" --if-exists "$scratch" >/dev/null 2>&1 || true
        }
        trap cleanup_scratch EXIT INT TERM

        log "Creez baza scratch $scratch"
        compose exec -T postgres createdb -U "$DB_USER" -O "$DB_USER" "$scratch"

        log "Restarez $dump în $scratch"
        compose exec -T postgres pg_restore \
            -U "$DB_USER" \
            -d "$scratch" \
            --no-owner \
            --no-privileges \
            --exit-on-error \
            < "$dump"

        log "Rânduri restaurate:"
        counts "$scratch"

        log "OK: backup-ul se restaurează. Baza scratch se șterge acum."
        ;;

    restore)
        if [ "${3:-}" != "--yes" ]; then
            log "REFUZ: 'restore' înlocuiește baza live. Rulează din nou cu --yes după un backup proaspăt."
            usage
            exit 2
        fi

        log "Opresc app și nginx (baza nu mai are clienți)"
        compose stop app nginx

        # Dacă restaurarea eșuează de aici încolo, baza live nu mai există. De aceea
        # backup-ul proaspăt e obligatoriu, nu opțional.
        log "Șterg și recreez baza $DB_NAME"
        compose exec -T postgres psql -U "$DB_USER" -d postgres -v ON_ERROR_STOP=1 \
            -c "DROP DATABASE IF EXISTS \"$DB_NAME\" WITH (FORCE);"
        compose exec -T postgres createdb -U "$DB_USER" -O "$DB_USER" "$DB_NAME"

        log "Restarez $dump în $DB_NAME"
        if ! compose exec -T postgres pg_restore \
            -U "$DB_USER" \
            -d "$DB_NAME" \
            --no-owner \
            --no-privileges \
            --exit-on-error \
            < "$dump"; then
            log "EȘEC: baza $DB_NAME e incompletă. Rulează din nou restore sau folosește backup-ul proaspăt; app/nginx rămân oprite."
            exit 1
        fi

        log "Rânduri după restore:"
        counts "$DB_NAME"

        log "Pornesc stack-ul"
        compose up -d

        log "OK. Dacă dump-ul e mai vechi decât codul, rulează acum:"
        log "  docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml run --rm app migrate --force"
        ;;

    *)
        usage
        exit 2
        ;;
esac
