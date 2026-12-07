---
id: "022"
title: "Sync worker: backfill + incremental + reconciliere"
status: "Done"
depends_on: ["004", "005"]
owner: "sync-022"
started_at: "2026-12-07T03:42:25.132Z"
completed_at: "2026-12-07T04:21:02.357Z"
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

- [x] Worker pornit la boot (`tokio::spawn`) sau prin `laravel sync:run`.
- [x] Ciclu: `refresh_config` 60 s (camere/zone/labels), `incremental_events` 15 s, `reconcile_last_24h` 1 h.
- [x] Backfill complet: paginare pe ferestre, `sort=date_asc`, `limit=100`, fără duplicate/omisiuni.
- [x] Upsert idempotent `ON CONFLICT (id) DO UPDATE`, batch 500–1000, o tranzacție per batch.
- [x] Leadership: `pg_try_advisory_lock(hash(server_id))`; opțional lock Redis TTL 60 s reînnoit; fast-fail dacă Redis e jos.
- [x] Backoff exponențial când Frigate e jos; starea ajunge în `/api/health` și în banner-ul UI.
- [x] O cameră care eșuează nu blochează restul.
- [x] `laravel sync:rebuild` reconstruiește cache-ul din Frigate.
- [x] Teste: upsert de două ori → un rând; al doilea worker nu scrie (lock); backfill complet pe fixture; izolare erori.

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

- **Comenzi:** `cargo fmt --all --check` (0) · `cargo clippy --all-targets -- -D warnings` (0) · `cargo test` (**52 teste**, 0 eșecuri: 11 unit + 1 api + 9 api_events + 5 database + 18 frigate_client + **7 sync** + 1 welcome). Live pe Frigate real: `sync:status` înainte → `0 rows`; `laravel sync:run --once` → `sync cycle finished server_id=1 cameras=1 failed=0 rows=224 duration_ms=4581`; `sync:status` după → `224 rows, 224 distinct ids, 0 still open`, `cameras enabled: 1, cursors: 1`; numărul independent de pe Frigate pentru aceeași fereastră de 30 zile → **224**, deci fără omisiuni și fără duplicate. `GET /api/health` → **200**. `GET /api/events?limit=2` → **200** cu evenimente reale normalizate, `nextOffset: 2`, `total: 224`. `sync:purge` → `Purged 224 events`. Detalii în `pbis/evidence/022.json`.
- **Rezultat:** Worker-ul rulează în trei cadențe (config 60 s, incremental 15 s, reconciliere 24 h la 1 h), pornit la boot prin tick-ul framework-ului (15 s, `immediately()`, doar pe host de server, dezactivat în `APP_ENV=testing`). Leadership prin `pg_try_advisory_lock` pe o conexiune **privată** (nu din pool): pool-ul de unu al harness-ului s-ar fi autoblocat, iar un pool care returnează o conexiune cu lock ar pierde lock-ul. Cheia include și numele bazei, pentru că lock-urile advisory sunt cluster-wide. Redis nu e pe calea critică — cu `REDIS_URL` pe un port închis, `sync:run --once` iese 0 și sincronizează normal. Backoff exponențial 15 s · 2^n, plafonat la 15 min, cu `nextAttemptAt` respectat fără a mai chema Frigate. Backfill paginat pe ferestre de 24 h cu `sort=date_asc`, `limit=100`, suprapunere de 1 ms la graniță (Frigate filtrează strict) și deduplicare după `id`. Scrieri în batch-uri de 1000, o tranzacție per batch, upsert idempotent. Izolarea pe cameră e **per cameră, nu per batch**: o pagină fără filtru amestecă camerele, deci o eroare n-ar putea fi atribuită; fiecare cameră e interogată separat și eroarea ei e înregistrată în `failed_cameras` fără să oprească restul. Comenzi: `sync:run` (`--once`, `--days`), `sync:rebuild` (`--days`, `--force`), `sync:purge`, `sync:status`.
- **Limitări:** (1) **ETag-ul /api/events se mișcă la fiecare ciclu** pe o cameră inactivă: suprapunerea de 60 s re-upsertuiește cel mai recent eveniment, iar `updated_at` se schimbă. Fixul corect e un upsert condiționat (`WHERE … IS DISTINCT FROM …`) în `src/models/event.rs`, lăsat pentru un PBI ulterior. (2) `/api/health` reflectă doar ciclurile din **procesul curent** (starea e în memorie), deci după `sync:run` dintr-un CLI separat arată `servers: []`; un health agregat din DB vine cu un PBI de observabilitate. (3) `sync_targets()` adoptă `FRIGATE_URL` când `frigate_servers` e gol — altfel un install proaspăt n-ar sincroniza nimic până la PBI 025 (settings); tabelul rămâne al aplicației, dar trebuie mutat acolo. (4) Excluderea a două procese simultane e dovedită cu o a doua sesiune de advisory lock în proces, nu cu două binare pornite. (5) Ctrl+C pe `sync:run` netratat în teste. (6) Frigate-down nu poate fi reprodus live (NVR-ul nu se oprește); e acoperit de testul wiremock. (7) În DB au rămas `frigate_servers` (1) și `cameras` (1) — configurație derivată legitimă pentru acest install, nu poluare de evenimente; toate rândurile din `events` au fost șterse.

## Referințe

- `IMPLEMENTATION_PLAN.md` §3.3, §8.1, §10.1
- `docs/frigate-api.md` §2.1, §7
