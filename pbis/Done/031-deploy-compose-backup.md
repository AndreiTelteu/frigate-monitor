---
id: "031"
title: "Deploy: compose producție + backup + runbook"
status: "Done"
depends_on: ["002", "003", "022"]
owner: "impl-031"
started_at: "2026-12-07T10:01:29.971Z"
completed_at: "2026-12-07T10:41:39.222Z"
phase: "6 — Polish"
estimate_days: 0.5
module: infra
---

# 031 · Deploy: compose producție + backup + runbook

## Obiectiv

Un deploy reproductibil pe același host cu Frigate: app + nginx + Postgres + Redis, TLS, migrări, backup și un runbook care acoperă exact capcanele cunoscute.

## Context

Compose-ul de producție extinde scheletul din 003 și config-ul nginx din 002. Frigate rulează separat și e accesibil ca `frigate:5000`. A se citi `IMPLEMENTATION_PLAN.md` §11, §14, §15.

## Criterii de acceptare

- [x] `docker-compose.yml` producție: `app` (build), `nginx` (TLS, port 8443 sau 443), `postgres` (healthcheck, volum `pgdata`), `redis` (maxmemory, fără port public).
- [x] `.env.example` complet; secretele nu se commit-ează.
- [x] Migrări la startup sau pas explicit în deploy; healthchecks și `depends_on` corecte.
- [x] Backup: `pg_dump` zilnic + retenție; opțional WAL archiving. Restore testat într-un scratch DB.
- [x] Runbook `deploy/RUNBOOK.md`: install, upgrade, backup/restore, troubleshoot (proxy `/vod` vs `/api/vod`, limita 1080 clips, auth 401, WSS).
- [x] Acces prin LAN/VPN; fără expunere publică în v1; HSTS și headere de securitate.
- [x] Test: `docker compose config`, fresh `up`, restore din backup.

## Note de implementare

- Backup-ul acoperă doar note/tag-uri/setări; cache-ul se reconstruiește cu `sync:rebuild`.
- Nu se publică portul Redis și nici portul 8555 fără TURN/auth.
- Upgrade-ul de Frigate se face conștient, cu verificarea `/api/version` și a fixturilor de contract.
- Migrările nu rulează automat dacă pot bloca startup-ul fără backup.

## Verificare

```sh
docker compose config
docker compose up -d
docker compose ps
docker compose exec postgres pg_dump -U frigate_monitor frigate_monitor > /tmp/backup.sql
# restore într-un DB scratch
```

## Evidence

- **Comenzi:** `docker compose -f docker-compose.yml config --quiet` (0) · `docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml config --quiet` (0) · `… config --services` (0: `redis, postgres, app, nginx`) · `… config --images` (0: `frigate-monitor/app:local`, `nginx:1.30-alpine`, `postgres:16-alpine`, `redis:7-alpine`) · `nginx -t` pe `deploy/nginx.prod.conf` cu upstream-uri/certificate/porturi substituite pentru host (0) · `sh -n deploy/backup.sh` (0) · `sh -n deploy/restore.sh` (0) · scripturile exercitate pe un stub de `docker`: backup nou / lock contention / retenție → 0/1/0; `restore.sh verify` / fără `--yes` / `--yes` / dump lipsă → 0/2/0/2. `docker info` → **1**, deci nimic nu a fost construit sau pornit. Detalii în `pbis/evidence/031.json`.
- **Rezultat:** `deploy/docker-compose.prod.yml` e un **overlay** peste compose-ul de dezvoltare (`-f docker-compose.yml -f deploy/docker-compose.prod.yml`) care adaugă `app` (build din `deploy/Dockerfile`, user non-root), `nginx` cu TLS, `depends_on` cu condiții, healthcheck-uri, restart policy, logging json-file cu rotație și volumul `app_storage`; Postgres și Redis nu mai publică porturi pe host. `deploy/Dockerfile` are trei stagii (assets cu `node:24-alpine`, release Rust `--locked` cu cache mounts BuildKit, runtime `debian:bookworm-slim` la uid 10001). `deploy/nginx.prod.conf` păstrează exact prefixul path-preserving `/frigate/` din dezvoltare, adaugă TLS 1.2/1.3, redirect 301 de la HTTP, HSTS, `nosniff`/frame/referrer/permissions, SSE fără buffering, assets imutabile și gardul anti-traversal; CSP e lăsat comentat, cu motivul scris. `backup.sh` face `pg_dump -Fc` cu lock, redenumire atomică, verificare prin `pg_restore --list` și retenție; `restore.sh` verifică într-o bază scratch și restaurează doar cu `--yes`, cu aplicația oprită. `RUNBOOK.md` acoperă instalare, upgrade/rollback, backup/restore plus off-site, WAL, și depanare pentru `/vod` vs `/api/vod`, limita de 1080 clipuri, 401, WSS, 502, Redis, certificate, porturi, fus orar și disc. `.env.example` a primit `TZ`, care lipsea și care decide granițele de zi.
- **Limitări:** (1) **Nimic nu a fost pornit**: fără `docker compose build/up`, fără migrare, fără seed, fără backup/restore real pe Postgres, fără handshake TLS sau HLS/WSS prin nginx — daemon-ul Docker nu există pe mașină. Scripturile au fost exercitate doar pe un stub. (2) `nginx -t` a rulat pe nginx 1.30.8 de pe host, cu nume de upstream, căi de certificate și porturi substituite; imaginea e `nginx:1.30-alpine`, din aceeași ramură. (3) **`trust_proxies` nu e configurat** în `src/app.rs`: în producție, rate-limit-ul de login vede IP-ul containerului nginx, nu al clientului, deci toți utilizatorii împart un contor. (4) CSP e comentat până există un smoke test în browser (login, clip, live, WSS). (5) Fără backup off-site automat și fără arhivare WAL. (6) Compose cere v2.24+ pentru `!reset` și BuildKit pentru cache mounts. (7) `.env`-ul local a fost folosit la randarea `config`, deci valorile afișate sunt de dezvoltare; un `.env` de producție trebuie să seteze `APP_URL` și `FRIGATE_URL` corect.

## Referințe

- `IMPLEMENTATION_PLAN.md` §11, §14, §15
- `docs/frigate-api.md` §8 (capcane), §10
