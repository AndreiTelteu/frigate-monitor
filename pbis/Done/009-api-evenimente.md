---
id: "009"
title: "API evenimente (filtre, sortare, paginare, ETag)"
status: "Done"
depends_on: ["004", "005"]
owner: "api-009"
started_at: "2026-12-07T03:14:12.003Z"
completed_at: "2026-12-07T03:41:58.460Z"
phase: "2 — Evenimente"
estimate_days: 2
module: api-events
---

# 009 · API evenimente (filtre, sortare, paginare, ETag)

## Obiectiv

`GET /api/events` peste read model-ul local: filtre identice cu UI-ul, sortare stabilă, paginare prin offset și cache condiționat. Acesta este contractul pe care se sprijină grid-ul din 011.

## Context

Frigate paginează doar cu `offset` și nu are căutare text; de aceea filtrarea se face local. Răspunsul aplicației: `{ items, nextOffset, total? }`. A se citi `IMPLEMENTATION_PLAN.md` §3.3, §5.2, §6.2 și `docs/frigate-api.md` §2.1.

## Criterii de acceptare

- [x] `GET /api/events` cu: `cameras[]`, `labels[]`, `sub_labels[]`, `zones[]`, `after`, `before`, `min_score`, `max_score`, `min_length`, `max_length`, `has_clip`, `in_progress`, `q`, `sort`, `limit`, `offset`.
- [x] Validare: tipuri, limite (`limit` 1–200, default 50), `offset ≥ 0`, sort whitelist; parametri invalizi → `422` cu `{ error: { code, message, details } }`.
- [x] Sortare: `date_asc|date_desc|score_asc|score_desc`, cu tiebreaker pe `id` (paginare stabilă).
- [x] Răspuns `{ items, nextOffset, total? }`; `nextOffset` null la final.
- [x] `ETag` + `If-None-Match` → `304` fără body.
- [x] Interogări indexate; fără N+1.
- [x] Teste: mapare filtru→SQL, paginare fără duplicate/omisiuni, rezultat gol, 422, ETag.
- [x] Performanță: 100 rânduri p95 < 250 ms pe fixture de 10k evenimente; `EXPLAIN` arată index.

## Note de implementare

- Timpurile sunt epoch seconds (number) în JSON.
- Nu se expune `include_thumbnails`; thumbnail-ul are endpoint propriu (012).
- `total` este opțional și poate fi omis dacă numărarea e scumpă; UI-ul folosește `nextOffset`.
- Filtrele legacy `camera`/`label`/`zone` nu se expun în API-ul nostru.

## Verificare

```sh
cargo test -p frigate-monitor events_api
curl -s 'http://localhost/api/events?labels=person&limit=2&sort=date_desc' | jq
curl -sI 'http://localhost/api/events?limit=2'   # ETag
```

## Evidence

- **Comenzi:** `cargo fmt --all --check` (0) · `cargo clippy --all-targets -- -D warnings` (0) · `cargo test --test api_events` (**9 passed**) · `cargo test` (42 teste, toate verzi) · `cargo run -- migrate` (0, 13 migrări după indexul adăugat mai jos). Live check pe binarul real: `GET /api/events?limit=2` → **200**, `etag: "0920696e3824ecfd"`, `{"items":[],"nextOffset":null,"total":0}`; aceeași cerere cu `If-None-Match` → **304** cu body gol; `?limit=500`, `?camera=front`, `?after=10&before=5` → **422** `{"error":{"code":"invalid_query",…}}`; `?cameras[]=front&cameras[]=back&sort=score_desc` → **200**; `/` și `/events` → **200** (pagina Inertia intactă). Detalii în `pbis/evidence/009.json`.
- **Rezultat:** `GET /api/events` cu toate filtrele cerute, parsare proprie a query-string-ului (nu `Query<T>`) care acceptă `a,b`, chei repetate, `a[]=` și `%5B%5D`, plus 422 cu envelope-ul documentat. Sortare `date_asc|date_desc|score_asc|score_desc` cu tiebreaker pe `id`, deci paginarea prin offset nu sare și nu duplică rânduri când timpii coincid. Răspuns `{items,nextOffset,total}` cu timpi epoch ca numere JSON. ETag derivat din setul normalizat de filtre + `count(*), max(updated_at)` peste rândurile filtrate, deci un 304 costă exact o interogare și evită pagina. Interogări indexate, fără N+1. Am adăugat migrarea `2026_12_07_000010_add_events_server_start_time_index` pentru `(server_id, start_time DESC)`: fără ea, feed-ul implicit (toate camerele, sortat după timp) citea toate rândurile serverului și sorta. `EXPLAIN ANALYZE` pe 10k rânduri: `Index Scan using events_server_id_start_time_index` + `Incremental Sort`, **0,134 ms**; filtrul pe cameră folosește în continuare `events_server_id_camera_start_time_index` (0,137 ms). Testul de performanță (100 cereri filtrate = agregat + pagină de 100) măsoară **p95 = 5,3 ms** față de bugetul de 250 ms.
- **Limitări:** (1) `Query<T>` din 0.1.6 nu putea satisface contractul: aruncă silențios un parametru invalid (`limit=500` → default), răspunde `400` în loc de `422` și păstrează doar ultima valoare a unei chei repetate — deci parserul e explicit, cu validare proprie. (2) `min_score`/`max_score` filtrează pe coloana `top_score`, nu pe `data.score` cum formulează `docs/frigate-api.md` §2.1: `top_score` e coloana denormalizată, mereu prezentă și comparabilă fără cast JSON per rând. Decizie pentru 011: contractul de score rămâne pe `top_score`. (3) `score_asc/desc` ordonează `(top_score is null), top_score, id` pentru că builder-ul nu poate emite `NULLS LAST`; nu există index pe `top_score`, deci sortarea după scor e un sort pe un singur tabel. (4) Zonele se caută cu `zones @> jsonb_build_array(...)` ca să rămână pe indexul GIN `jsonb_path_ops`; la 10k planner-ul preferă bitmap pe server + recheck. (5) ETag-ul și pagina sunt două interogări separate: o scriere între ele întoarce o pagină cu ETag-ul stării anterioare, corectată la revalidarea următoare. (6) Endpoint-ul citește read model-ul local, care e gol până când rulează sync worker-ul din 022.

## Referințe

- `IMPLEMENTATION_PLAN.md` §3.3, §5.2, §6.2
- `docs/frigate-api.md` §2.1, §2.2
