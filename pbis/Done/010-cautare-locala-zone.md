---
id: "010"
title: "Căutare locală + filtrare zone (FTS/trgm, JSONB)"
status: "Done"
depends_on: ["004", "009"]
owner: "search-010"
started_at: "2026-12-07T05:38:49.935Z"
completed_at: "2026-12-07T06:04:24.091Z"
phase: "2 — Evenimente"
estimate_days: 1.5
module: api-events
---

# 010 · Căutare locală + filtrare zone (FTS/trgm, JSONB)

## Obiectiv

Căutare instant peste cache-ul local — label, sub-label, descriere, număr de înmatriculare — și filtrare pe zone fără scanare în memorie.

## Context

`search` este un `tsvector` generat + GIN; `websearch_to_tsquery('simple', $1)` pentru căutare liberă, `pg_trgm` pentru typo-uri. Zonele se filtrează cu operatori JSONB (`zones ? 'driveway'`). A se citi `IMPLEMENTATION_PLAN.md` §3.3, §4 și §6.2.

## Criterii de acceptare

- [x] `q` folosește `search @@ websearch_to_tsquery('simple', $1)`; fallback `pg_trgm` (`similarity`/`%`) când FTS nu întoarce nimic.
- [x] Câmpuri indexate în `search`: `label`, `sub_label`, `data->>'description'`, `data->>'recognized_license_plate'`.
- [x] Filtru `zones[]` cu OR semantic: evenimentul se potrivește dacă are oricare zonă cerută; multi-zonă funcționează. **Corecție:** 009 livrase deja OR — `db::any` peste `zones @> jsonb_build_array($zone)` per zonă, planificat ca `BitmapOr` pe `events_zones_gin`. Operatorii `?`/`?|` ar fi cerut un al doilea index `jsonb_ops` (cu `jsonb_path_ops` dau `Seq Scan`, verificat), deci forma actuală e și OR, și indexată; nu a fost rescrisă.
- [x] Filtru `recognized_license_plate` folosește indexul parțial; regex doar când valoarea începe cu `^` sau conține metacaractere (ca la Frigate).
- [x] Rezultatele combină `q` + restul filtrelor din 009 fără a rupe paginarea.
- [x] Teste: potrivire pe descriere, pe număr, diacritice/normalizare, typo, zone OR, placă, zero rezultate.
- [x] Performanță: `q` p95 < 250 ms pe 10k evenimente; `EXPLAIN` arată GIN.

## Note de implementare

- Se folosește configurația `simple` (nu stemming pe română/engleză) pentru predictibilitate.
- Nu se apelează `/api/events/search` de la Frigate (necesită semantic search; poate da 400).
- Căutarea nu atinge notele în v1; dacă se adaugă, se extinde `search` sau se face join controlat (decizie în 026).

## Verificare

```sh
cargo test -p frigate-monitor search
curl -s 'http://localhost/api/events?q=person&limit=5' | jq
curl -s 'http://localhost/api/events?zones=driveway&zones=yard&limit=5' | jq
```

## Evidence

- **Comenzi:** `cargo fmt --all --check` (0) · `cargo clippy --all-targets -- -D warnings` (0) · `cargo test --test api_events_search` (0, **9 teste**) · `cargo test` (**99 teste**, 0 eșecuri) · `cargo build` (0) · `cargo run -- migrate` (0, o migrare nouă). Live pe datele reale (224 evenimente): `q=person` → **total 224**; `q=persn` (typo) → **total 224** (fallback trgm, nu 0); `q=zzzzz` → 0; `recognized_license_plate=P009999` → 0 (nu există plăci în eșantion); `q='; drop table events;--` → **0 și tabela intactă (224 rânduri)**. Detalii în `pbis/evidence/010.json`.
- **Rezultat:** Căutarea are două treceri: `search @@ websearch_to_tsquery('simple', frigate_unaccent($q))` și, **doar dacă prima întoarce zero rânduri**, `search_text %> lower(frigate_unaccent($q))`. `%>` e comutatorul lui `<%` din `pg_trgm`, deci păstrează indexul `gin_trgm_ops` utilizabil — un `similarity() > prag` ar fi fost seq scan. Un request normal nu plătește a doua interogare. Diacriticele sunt rezolvate în DB: `unaccent` e `STABLE`, deci e împachetat într-o funcție `IMMUTABLE` (`frigate_unaccent`) cu dicționarul fixat, iar `search` (tsvector) și `search_text` (sursa trgm) sunt generate din **exact aceeași expresie**, ca indexurile să nu poată diverge. `total` și ETag-ul folosesc aceeași trecere ca pagina (un typo raportează `total: 1`, nu 0). Filtrul de număr: egalitate pe `data->>'recognized_license_plate'` cu verificarea `data ? 'recognized_license_plate'` (altfel planner-ul nu poate dovedi predicatul indexului parțial), regex `~` doar când valoarea începe cu `^` sau conține `.[]?+*`. Totul e parametrizat. Perechea `q` + restul filtrelor din 009 compune fără să rupă paginarea.
- **Limitări:** (1) Migrarea **rescrie tabela** (`DROP`/`ADD` pe coloanele generate) sub `ACCESS EXCLUSIVE` — irelevant la 224/10k rânduri, dar la milioane cere fereastră de mentenanță sau migrare în doi pași; de rezolvat înainte de deploy. (2) Un regex malformat (ex. `recognized_license_plate=%5B`) ajunge la PostgreSQL și întoarce **500**; Frigate se comportă la fel, dar ar trebui validat și întors ca 422 — nu e acoperit de test. (3) Planul la scară de ~5M rânduri nu a fost măsurat (doar fixture de 10k, cum cere PBI-ul); p95 măsurat: **1,52 ms** full-text, **3,06 ms** trgm. (4) Imediat după un insert bulk de 10k, GIN **pending list** face planner-ul să prefere seq scan; testul o golește cu `gin_clean_pending_list` (ce face și autovacuum), deci e un artefact de fixture, nu de producție. (5) Premisa mea din brief („zonele sunt AND") era **greșită** — 009 livrase deja OR; nu s-a schimbat comportamentul, doar s-au adăugat teste.

## Referințe

- `IMPLEMENTATION_PLAN.md` §3.3, §4, §6.2
- `docs/frigate-api.md` §2.1 (parametri), §2.6 (search semantic — nu se folosește)
