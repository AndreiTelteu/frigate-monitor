---
id: "010"
title: "Căutare locală + filtrare zone (FTS/trgm, JSONB)"
status: "To Do"
depends_on: ["004", "009"]
owner: null
started_at: null
completed_at: null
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

- [ ] `q` folosește `search @@ websearch_to_tsquery('simple', $1)`; fallback `pg_trgm` (`similarity`/`%`) când FTS nu întoarce nimic.
- [ ] Câmpuri indexate în `search`: `label`, `sub_label`, `data->>'description'`, `data->>'recognized_license_plate'`.
- [ ] Filtru `zones[]` cu OR semantic: evenimentul se potrivește dacă are oricare zonă cerută; multi-zonă funcționează.
- [ ] Filtru `recognized_license_plate` folosește indexul parțial; regex doar când valoarea începe cu `^` sau conține metacaractere (ca la Frigate).
- [ ] Rezultatele combină `q` + restul filtrelor din 009 fără a rupe paginarea.
- [ ] Teste: potrivire pe descriere, pe număr, diacritice/normalizare, typo, zone OR, placă, zero rezultate.
- [ ] Performanță: `q` p95 < 250 ms pe 10k evenimente; `EXPLAIN` arată GIN.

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

- **Comenzi:** _de completat la finalizare._
- **Rezultat:** _de completat._
- **Limitări:** _de completat._

## Referințe

- `IMPLEMENTATION_PLAN.md` §3.3, §4, §6.2
- `docs/frigate-api.md` §2.1 (parametri), §2.6 (search semantic — nu se folosește)
