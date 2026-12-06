---
id: "012"
title: "Thumbnails: lazy, sizing, hover opțional"
status: "To Do"
depends_on: ["002", "011"]
owner: null
started_at: null
completed_at: null
phase: "2 — Evenimente"
estimate_days: 0.5
module: frontend-events
---

# 012 · Thumbnails: lazy, sizing, hover opțional

## Obiectiv

Thumbnail-uri rapide și ieftine în grid: încărcare lazy, dimensiuni fixe (fără CLS) și prioritate doar pentru primele carduri. Hover preview este opțional și dezactivat implicit.

## Context

Lista Frigate nu întoarce `thumbnail`; thumbnail-ul se cere separat la `/api/events/{id}/thumbnail.webp`. `include_thumbnails` este deprecat. A se citi `IMPLEMENTATION_PLAN.md` §6.2, §6.6 și `docs/frigate-api.md` §3.

## Criterii de acceptare

- [ ] URL thumbnail construit prin helper: `/frigate/api/events/{id}/thumbnail.webp`.
- [ ] `loading="lazy"`, `decoding="async"`, `fetchpriority="high"` doar pe primele 4 carduri.
- [ ] Dimensiuni fixe (aspect 16:9) și `content-visibility: auto` pe rânduri; zero CLS.
- [ ] Fallback vizual la 404/500 (placeholder, nu imagine spartă).
- [ ] Hover preview (`preview.gif`) doar dacă setarea e activă; **default off**, cu avertisment de CPU pe Frigate.
- [ ] Test Playwright: primele 4 se încarcă eager, restul lazy; fallback pe 404.

## Note de implementare

- Nu se cere thumbnail prin Rust; merge direct prin proxy (002).
- `preview.gif` pornește ffmpeg pe Frigate la fiecare hover — nu se activează implicit.
- Se evită re-request-ul la re-render (cheie stabilă pe `event.id`).

## Verificare

```sh
npx tsc --noEmit
npx playwright test e2e/thumbnails.spec.ts
```

## Evidence

- **Comenzi:** _de completat la finalizare._
- **Rezultat:** _de completat._
- **Limitări:** _de completat._

## Referințe

- `IMPLEMENTATION_PLAN.md` §6.2, §6.6
- `docs/frigate-api.md` §3
