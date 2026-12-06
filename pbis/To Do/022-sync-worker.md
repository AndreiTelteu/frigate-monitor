---
id: "022"
title: "Sync worker: backfill + incremental + reconciliere"
status: "To Do"
depends_on: ["004", "005"]
owner: null
started_at: null
completed_at: null
phase: "5 — Sync"
estimate_days: 2.5
module: sync
---

# 022 · Sync worker: backfill + incremental + reconciliere

## Obiectiv

Read model-ul local se umple și rămâne corect: backfill inițial, incremental la 15 s, reconciliere pe ultimele 24 h. Un singur writer, upsert idempotent, izolare per cameră.

## Context

Frigate paginează doar cu offset; backfill pe ferestre de timp (`after`/`before`, `sort=date_asc`, `limit=100`). Incremental: `after = last_seen - 60` + upsert după `id`. Reconciliere orară prinde evenimente modificate. A se citi `IMPLEMENTATION_PLAN.md` §3.3, §8.1, §10.1 și `docs/frigate-api.md` §7.

## Criterii de acceptare

- [ ] Worker pornit la boot (`tokio::spawn`) sau prin `laravel sync:run`.
- [ ] Ciclu: `refresh_config` 60 s (camere/zone/labels), `incremental_events` 15 s, `reconcile_last_24h` 1 h.
- [ ] Backfill complet: paginare pe ferestre, `sort=date_asc`, `limit=100`, fără duplicate/omisiuni.
- [ ] Upsert idempotent `ON CONFLICT (id) DO UPDATE`, batch 500–1000, o tranzacție per batch.
- [ ] Leadership: `pg_try_advisory_lock(hash(server_id))`; opțional lock Redis TTL 60 s reînnoit; fast-fail dacă Redis e jos.
- [ ] Backoff exponențial când Frigate e jos; starea ajunge în `/api/health` și în banner-ul UI.
- [ ] O cameră care eșuează nu blochează restul.
- [ ] `laravel sync:rebuild` reconstruiește cache-ul din Frigate.
- [ ] Teste: upsert de două ori → un rând; al doilea worker nu scrie (lock); backfill complet pe fixture; izolare erori.

## Note de implementare

- `start_time`/`end_time` se păstrează ca epoch seconds (float).
- Evenimentele în curs (`end_time: null`) se actualizează la fiecare ciclu; nu se șterg.
- MQTT `frigate/events` este opțional și poate veni mai târziu; polling + SSE acoperă v1.
- Se loghează numărul de rânduri upsert-uite, durata și eroarea, fără date sensibile.

## Verificare

```sh
cargo test -p frigate-monitor sync
cargo run -- sync:rebuild
curl -s http://localhost/api/health | jq
```

## Evidence

- **Comenzi:** _de completat la finalizare._
- **Rezultat:** _de completat._
- **Limitări:** _de completat._

## Referințe

- `IMPLEMENTATION_PLAN.md` §3.3, §8.1, §10.1
- `docs/frigate-api.md` §2.1, §7
