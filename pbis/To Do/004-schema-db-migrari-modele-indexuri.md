---
id: "004"
title: "Schema DB, migrări, modele, indexuri"
status: "To Do"
depends_on: ["003"]
owner: null
started_at: null
completed_at: null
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

- [ ] Migrări pentru: `users`, `frigate_servers`, `cameras`, `events`, `event_notes`, `tags`, `event_tags`, `saved_views`, `sync_cursors`, `settings`.
- [ ] `events.id` text PK (id Frigate); `server_id`, `camera`, `label`, `sub_label`, `zones jsonb`, `start_time double precision`, `end_time double precision`, `started_at timestamptz GENERATED`, `top_score`, `false_positive`, `has_clip`, `has_snapshot`, `plus_id`, `box jsonb`, `data jsonb`, `search tsvector GENERATED`, `created_at`, `updated_at`.
- [ ] Indexuri: `(server_id, camera, start_time DESC)`, `(server_id, label, start_time DESC)`, parțial `WHERE end_time IS NULL`, GIN pe `zones` (`jsonb_path_ops`), GIN pe `data`, GIN pe `search`, parțial pe `data->>'recognized_license_plate'`.
- [ ] `search` generat din `label`, `sub_label`, `data->>'description'`, `data->>'recognized_license_plate'`.
- [ ] Upsert `INSERT ... ON CONFLICT (id) DO UPDATE` disponibil prin model/repository.
- [ ] Modele/repository-uri tipizate; câmpuri necunoscute din Frigate păstrate în `data` (passthrough).
- [ ] Migrări reversibile: `up` apoi `down` pe DB gol, fără erori.
- [ ] Test: upsert de două ori același id → un singur rând, `updated_at` schimbat; `started_at` generat corect din epoch.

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

- **Comenzi:** _de completat la finalizare._
- **Rezultat:** _de completat._
- **Limitări:** _de completat._

## Referințe

- `IMPLEMENTATION_PLAN.md` §4
- `docs/frigate-api.md` §2.2 (forma răspunsului de listă)
