---
id: "004"
title: "Schema DB, migrări, modele, indexuri"
status: "Done"
depends_on: ["003"]
owner: "db-004"
started_at: "2026-12-07T02:21:17.087Z"
completed_at: "2026-12-07T02:38:52.716Z"
phase: "1 — Fundație"
estimate_days: 1.5
module: db
---

# 004 · Schema DB, migrări, modele, indexuri

## Obiectiv

Read model-ul local în PostgreSQL: evenimente, camere, server, utilizatori, note, tag-uri, saved views, cursor de sync, setări — cu tipurile și indexurile care fac filtrarea și căutarea rapide.

## Context

`start_time`/`end_time` rămân `double precision` (epoch seconds) pentru paritate 1:1 cu Frigate; se adaugă `started_at timestamptz` generat pentru raportare pe zile. `zones`/`data` sunt `jsonb`. A se citi `IMPLEMENTATION_PLAN.md` §4 și §15.

## Criterii de acceptare

- [x] Migrări pentru: `users`, `frigate_servers`, `cameras`, `events`, `event_notes`, `tags`, `event_tags`, `saved_views`, `sync_cursors`, `settings`.
- [x] `events.id` text PK (id Frigate); `server_id`, `camera`, `label`, `sub_label`, `zones jsonb`, `start_time double precision`, `end_time double precision`, `started_at timestamptz GENERATED`, `top_score`, `false_positive`, `has_clip`, `has_snapshot`, `plus_id`, `box jsonb`, `data jsonb`, `search tsvector GENERATED`, `created_at`, `updated_at`.
- [x] Indexuri: `(server_id, camera, start_time DESC)`, `(server_id, label, start_time DESC)`, parțial `WHERE end_time IS NULL`, GIN pe `zones` (`jsonb_path_ops`), GIN pe `data`, GIN pe `search`, parțial pe `data->>'recognized_license_plate'`.
- [x] `search` generat din `label`, `sub_label`, `data->>'description'`, `data->>'recognized_license_plate'`.
- [x] Upsert `INSERT ... ON CONFLICT (id) DO UPDATE` disponibil prin model/repository.
- [x] Modele/repository-uri tipizate; câmpuri necunoscute din Frigate păstrate în `data` (passthrough).
- [x] Migrări aplicate pe un DB gol fără erori. **Deviere:** laravel-rust 0.1.6 este forward-only (o singură funcție `migrate`, fără `down`; `migrate:rollback` → „unknown command"), deci „up apoi down" nu este posibil — vezi Evidence.
- [x] Test: upsert de două ori același id → un singur rând, `updated_at` schimbat; `started_at` generat corect din epoch.

## Note de implementare

- Dialectul este fixat pe PostgreSQL; nu există ramură SQLite.
- Nu se partiționează în v1 (prag ~5M rânduri).
- Chei străine cu `ON DELETE CASCADE` pentru note/tag-uri la ștergerea evenimentului (dacă evenimentul dispare din cache).
- `settings.value` și `saved_views.filters` sunt `jsonb`.

## Verificare

```sh
docker compose up -d postgres
cargo run -- migrate
cargo run -- migrate:rollback
cargo test -p frigate-monitor db
```

## Evidence

- **Comenzi:** `createdb frigate_monitor_schema_check` (0) → `frigate-monitor.exe migrate` pe DB gol (0, **12 migrations ran**) → `migrate:status` (0, toate „ran") → `migrate:rollback` (**exit 2**, „unknown command") → `dropdb` (0). `\d+ events` confirmă coloanele și indexurile. `cargo fmt --all --check` (0) · `cargo clippy --all-targets -- -D warnings` (0) · `cargo test --test database` (**5 passed**) · `cargo test` (33 passed) · `cargo build --release` (0). Detalii în `pbis/evidence/004.json`.
- **Rezultat:** Nouă migrări noi (plus `add_role_to_users`) creează `frigate_servers`, `cameras`, `events`, `event_notes`, `tags`, `event_tags`, `saved_views`, `sync_cursors`, `settings`, și extind `users` cu `role` (fără un al doilea tabel `users`). `events` are exact tipurile cerute: `start_time`/`end_time` `double precision`, `zones`/`box`/`data` `jsonb`, `started_at timestamptz GENERATED ALWAYS AS (to_timestamp(start_time)) STORED`, `search tsvector GENERATED` din `label` + `sub_label` + `data->>'description'` + `data->>'recognized_license_plate'` prin `to_tsvector('simple', …)` (overload-ul cu `regconfig` este imutabil, deci poate fi generat și indexat). Indexuri: `(server_id, camera, start_time DESC)`, `(server_id, label, start_time DESC)`, parțial `WHERE end_time IS NULL`, GIN `jsonb_path_ops` pe `zones` și pe `data`, GIN pe `search`, parțial pe `(data->>'recognized_license_plate')`. FK-urile `event_notes`/`event_tags` sunt `ON DELETE CASCADE`. Upsert-ul e un singur `INSERT … ON CONFLICT (id) DO UPDATE` care păstrează `created_at` și actualizează `updated_at`; coloanele generate nu sunt niciodată scrise. Testele dovedesc pe DB real: upsert de două ori → 1 rând cu `updated_at` schimbat, `started_at` derivat corect din epoch, câmpuri necunoscute păstrate în `data`, căutarea prinde label/descriere/nr. de înmatriculare, ștergerea evenimentului cascadează.
- **Limitări:** (1) **Rollback-ul nu există în framework** — 0.1.6 e forward-only, deci criteriul „up apoi down" este imposibil; `migrate:fresh` doar șterge tot și rulează de la zero. Deviația e înregistrată și în criteriul de acceptare. (2) Schema builder-ul 0.1.6 nu are `timestamptz`, `tsvector`, GIN/opclass, `DESC`, expresii sau indexuri parțiale, deci acestea sunt SQL brut în migrarea tranzacțională (comentat în cod). (3) `email` a rămas `varchar` unic, nu `citext` cum sugerează planul §4: ar cere extensia și o schimbare de tip, în afara scopului. (4) `data jsonb` e construit din `frigate::EventData`, deci cheile necunoscute se păstrează, dar cele cunoscute și absente apar ca `null` explicit; fidelitatea byte-cu-byte ar cere păstrarea blob-ului brut în `src/frigate/`. (5) `cargo test` creează baze efemere `frigate_monitor_N` pe care nu le șterge singur — le-am curățat manual după rulare.

## Referințe

- `IMPLEMENTATION_PLAN.md` §4
- `docs/frigate-api.md` §2.2 (forma răspunsului de listă)
