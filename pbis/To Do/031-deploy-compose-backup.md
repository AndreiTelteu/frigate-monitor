---
id: "031"
title: "Deploy: compose producție + backup + runbook"
status: "To Do"
depends_on: ["002", "003", "022"]
owner: null
started_at: null
completed_at: null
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

- [ ] `docker-compose.yml` producție: `app` (build), `nginx` (TLS, port 8443 sau 443), `postgres` (healthcheck, volum `pgdata`), `redis` (maxmemory, fără port public).
- [ ] `.env.example` complet; secretele nu se commit-ează.
- [ ] Migrări la startup sau pas explicit în deploy; healthchecks și `depends_on` corecte.
- [ ] Backup: `pg_dump` zilnic + retenție; opțional WAL archiving. Restore testat într-un scratch DB.
- [ ] Runbook `deploy/RUNBOOK.md`: install, upgrade, backup/restore, troubleshoot (proxy `/vod` vs `/api/vod`, limita 1080 clips, auth 401, WSS).
- [ ] Acces prin LAN/VPN; fără expunere publică în v1; HSTS și headere de securitate.
- [ ] Test: `docker compose config`, fresh `up`, restore din backup.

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

- **Comenzi:** _de completat la finalizare._
- **Rezultat:** _de completat._
- **Limitări:** _de completat._

## Referințe

- `IMPLEMENTATION_PLAN.md` §11, §14, §15
- `docs/frigate-api.md` §8 (capcane), §10
