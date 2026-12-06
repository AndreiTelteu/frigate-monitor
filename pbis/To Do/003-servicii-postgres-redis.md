---
id: "003"
title: "Servicii locale: PostgreSQL 16 + Redis 7"
status: "To Do"
depends_on: []
owner: null
started_at: null
completed_at: null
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

- [ ] `docker-compose.yml` cu `postgres:16-alpine` (user/db `frigate_monitor`, volum numit `pgdata`, healthcheck `pg_isready`, interval 5 s, 10 retries).
- [ ] `redis:7-alpine` cu `--maxmemory 256mb --maxmemory-policy allkeys-lru`, fără port public (doar `expose`).
- [ ] `.env.example` cu `DB_URL`, `REDIS_URL`, `APP_KEY`; `.env` real nu se commit-ează.
- [ ] Conexiune verificată: `laravel migrate` rulează pe DB gol; `redis-cli ping` → `PONG`.
- [ ] Degradare documentată: dacă Redis e jos, aplicația continuă fără cache (fără sesiuni exclusiv în Redis).
- [ ] Comenzi de start/stop/reset documentate în `deploy/README.md` (inclusiv `down -v` ca operație distructivă explicită).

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

- **Comenzi:** _de completat la finalizare._
- **Rezultat:** _de completat._
- **Limitări:** _de completat._

## Referințe

- `IMPLEMENTATION_PLAN.md` §3.3, §11, §15
