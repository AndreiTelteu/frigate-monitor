---
id: "003"
title: "Servicii locale: PostgreSQL 16 + Redis 7"
status: "Done"
depends_on: []
owner: "infra-003"
started_at: "2026-12-07T01:19:28.701Z"
completed_at: "2026-12-07T01:23:16.182Z"
phase: "1 — Fundație"
estimate_days: 0.5
module: infra
---

# 003 · Servicii locale: PostgreSQL 16 + Redis 7

## Obiectiv

Infrastructura locală minimă, reproductibilă: Postgres pentru read model, Redis pentru cache/locks/rate limit. Redis nu este pe calea critică.

## Context

Postgres este ales pentru scalare (JSONB + FTS + advisory locks),Redis pentru operații efemere. Ambele rulează în compose lângă aplicație; Frigate rulează separat și e accesibil ca `frigate:5000`. A se citi `IMPLEMENTATION_PLAN.md` §3.3, §11 și §15.

## Criterii de acceptare

- [x] `docker-compose.yml` cu `postgres:16-alpine` (user/db `frigate_monitor`, volum numit `pgdata`, healthcheck `pg_isready`, interval 5 s, 10 retries).
- [x] `redis:7-alpine` cu `--maxmemory 256mb --maxmemory-policy allkeys-lru`, fără port public (doar `expose`).
- [x] `.env.example` cu `DB_URL`, `REDIS_URL`, `APP_KEY`; `.env` real nu se commit-ează.
- [x] Conexiune verificată: `laravel migrate` rulează pe DB gol; `redis-cli ping` → `PONG`.
- [x] Degradare documentată: dacă Redis e jos, aplicația continuă fără cache (fără sesiuni exclusiv în Redis).
- [x] Comenzi de start/stop/reset documentate în `deploy/README.md` (inclusiv `down -v` ca operație distructivă explicită).

## Note de implementare

- Nu se publică portul Redis pe host în afara rețelei compose.
- `APP_KEY` se generează o singură dată și se păstrează; el criptează credențialele Frigate (vezi 006).
- Volumul `pgdata` este singura stare persistentă de business (note/tag-uri/setări); cache-ul se poate reconstrui.

## Verificare

```sh
docker compose config
docker compose up -d postgres redis
docker compose ps
pg_isready -h localhost -U frigate_monitor
redis-cli -h localhost ping
```

## Evidence

- **Comenzi:** `docker compose config --quiet` (0) · `laravel migrate` pe o bază **goală** creată cu `createdb frigate_monitor_migrate_check` → `3 migrations ran` (0), 9 tabele, apoi `dropdb` (0) · `wsl -e redis-cli ping` → `PONG` (0). Detalii în `pbis/evidence/003.json`.
- **Rezultat:** `docker-compose.yml` definește `postgres:16-alpine` (user/db `frigate_monitor`, volum `pgdata`, healthcheck `pg_isready` 5s/5s/10, publicat doar pe `127.0.0.1:5432`) și `redis:7-alpine` (`--maxmemory 256mb --maxmemory-policy allkeys-lru`, doar `expose: 6379`, volum `redisdata`). `docker compose config` rezolvă corect variabilele din `.env` (parola reală, nu fallback-ul `CHANGE_ME`). Migrările rulează pe o bază complet goală, deci schema pornește de la zero. `.env.example` documentează `DATABASE_URL` (citit de aplicație) vs `DB_URL`/`DB_PASSWORD` (folosite de compose), plus `APP_KEY` generat o singură dată. `deploy/README.md` acoperă start/stop, `down -v` marcat explicit distructiv, contractul de degradare Redis și fallback-ul fără Docker.
- **Limitări:** (1) Daemon-ul Docker nu rulează pe acest calculator, deci `docker compose up -d`, `docker compose ps`, healthcheck-urile reale de container și ștergerea volumului prin `down -v` sunt documentate dar **neexecutate**; validarea compose este doar statică (`config`). (2) Serviciile reale folosite pentru verificare sunt native: Postgres 16.16 portabil pe `127.0.0.1:5432` și Redis 7.0.15 în WSL. (3) Postgres este publicat pe loopback ca uneltele de pe host să ajungă la el; pe această mașină portul 5432 e deja ocupat de Postgres-ul portabil, deci compose și fallback-ul nu pot rula simultan. (4) `REDIS_URL` rămâne fără sufix de bază, ca `REDIS_CACHE_DB=1` să fie respectat (un `/N` explicit ar fixa o singură bază pentru toate conexiunile).

## Referințe

- `IMPLEMENTATION_PLAN.md` §3.3, §11, §15
