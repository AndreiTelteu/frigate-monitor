---
id: "009"
title: "API evenimente (filtre, sortare, paginare, ETag)"
status: "To Do"
depends_on: ["004", "005"]
owner: null
started_at: null
completed_at: null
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

- [ ] `GET /api/events` cu: `cameras[]`, `labels[]`, `sub_labels[]`, `zones[]`, `after`, `before`, `min_score`, `max_score`, `min_length`, `max_length`, `has_clip`, `in_progress`, `q`, `sort`, `limit`, `offset`.
- [ ] Validare: tipuri, limite (`limit` 1–200, default 50), `offset ≥ 0`, sort whitelist; parametri invalizi → `422` cu `{ error: { code, message, details } }`.
- [ ] Sortare: `date_asc|date_desc|score_asc|score_desc`, cu tiebreaker pe `id` (paginare stabilă).
- [ ] Răspuns `{ items, nextOffset, total? }`; `nextOffset` null la final.
- [ ] `ETag` + `If-None-Match` → `304` fără body.
- [ ] Interogări indexate; fără N+1.
- [ ] Teste: mapare filtru→SQL, paginare fără duplicate/omisiuni, rezultat gol, 422, ETag.
- [ ] Performanță: 100 rânduri p95 < 250 ms pe fixture de 10k evenimente; `EXPLAIN` arată index.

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

- **Comenzi:** _de completat la finalizare._
- **Rezultat:** _de completat._
- **Limitări:** _de completat._

## Referințe

- `IMPLEMENTATION_PLAN.md` §3.3, §5.2, §6.2
- `docs/frigate-api.md` §2.1, §2.2
