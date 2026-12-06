---
id: "027"
title: "Saved views"
status: "To Do"
depends_on: ["011"]
owner: null
started_at: null
completed_at: null
phase: "6 — Polish"
estimate_days: 1
module: frontend-events
---

# 027 · Saved views

## Obiectiv

Filtrele folosite des („persoane pe driveway, noaptea") se salvează cu un nume și se reîncarcă dintr-un click.

## Context

`saved_views` ține `user_id`, `name`, `filters jsonb`. Aplicarea unei view setează URL-ul, deci back/forward și share funcționează identic. A se citi `IMPLEMENTATION_PLAN.md` §4, §6.2.

## Criterii de acceptare

- [ ] CRUD pe saved views (create, list, redenumire, ștergere) per utilizator.
- [ ] `filters` este exact obiectul de filtre din URL (aceeași schemă ca 011).
- [ ] Dropdown în `Events/Index` care aplică view-ul prin `router.get` cu filtrele salvate.
- [ ] Validare: nume obligatoriu, unic per user; filtre invalide respinse.
- [ ] Ștergerea unei view nu afectează evenimentele.
- [ ] Teste: CRUD, aplicare view → URL corect, duplicat respins.

## Note de implementare

- View-urile sunt locale (Postgres), nu se trimit la Frigate.
- Nu se salvează starea de scroll sau poziția; doar filtrele.
- Se poate salva și „toate evenimentele" (filtre goale), dar UI-ul cere confirmare la duplicat.

## Verificare

```sh
cargo test -p frigate-monitor saved_views
npx playwright test e2e/saved-views.spec.ts
```

## Evidence

- **Comenzi:** _de completat la finalizare._
- **Rezultat:** _de completat._
- **Limitări:** _de completat._

## Referințe

- `IMPLEMENTATION_PLAN.md` §4, §6.2
