---
id: "011"
title: "Events/Index: grid virtualizat + filtre + URL state"
status: "To Do"
depends_on: ["007", "009", "010"]
owner: null
started_at: null
completed_at: null
phase: "2 — Evenimente"
estimate_days: 2.5
module: frontend-events
---

# 011 · Events/Index: grid virtualizat + filtre + URL state

## Obiectiv

Pagina principală de revizuire: grid dens de evenimente, filtre rapide, scroll infinit și URL care reflectă starea (back/forward/share). Primul render vine din props Inertia, restul din JSON.

## Context

Grid virtualizat cu `@tanstack/solid-virtual`, carduri 16:9. Filtrele sunt în URL (`?camera=...&label=...&from=...`). Paginarea cere pagina următoare la 400 px de final, cu `AbortController` și debounce 250 ms. A se citi `IMPLEMENTATION_PLAN.md` §3.4, §5.1, §6.2, §6.6.

## Criterii de acceptare

- [ ] Ruta Inertia `GET /events` → `Events/Index` cu props `filters`, `cameras`, `labels`, `firstPage`, `counts`, `serverStatus`.
- [ ] URL este sursa de adevăr pentru filtre; back/forward și share funcționează.
- [ ] Bară de filtre: cameră (multi), label, sub-label, zonă, interval, scor min/max, `has_clip`, `in_progress`, căutare.
- [ ] Grid virtualizat 16:9, fără layout shift; imagini cu dimensiuni fixe.
- [ ] Scroll infinit la 400 px de final; `AbortController` la schimbarea filtrelor; debounce 250 ms.
- [ ] Skeletons, empty state și error state (Frigate jos → date din cache + banner).
- [ ] Click pe card → `/events/:id` cu `preserveState` (poziția în listă).
- [ ] Navigare cu tastatura în grid (săgeți, Enter) — focus management corect.
- [ ] Teste Vitest: sinteza URL din filtre, reset, virtual list; Playwright: listă → detaliu → back păstrează poziția.
- [ ] Performanță: filtrare server 100 rânduri p95 < 250 ms; scroll 60 fps pe 10k evenimente.

## Note de implementare

- Datele dinamice: `createResource` cu `source` = obiectul de filtre; cache LRU în memorie (20 intrări).
- Nu se folosește `Deferred`/`InfiniteScroll` din adapterul Solid.
- Nu se destructurează props.
- Hover preview video este opțional și vine în 012; aici doar thumbnail.

## Verificare

```sh
npx tsc --noEmit
npx vitest run resources/js/pages/Events
npx playwright test e2e/events.spec.ts
```

## Evidence

- **Comenzi:** _de completat la finalizare._
- **Rezultat:** _de completat._
- **Limitări:** _de completat._

## Referințe

- `IMPLEMENTATION_PLAN.md` §3.4, §5.1, §6.2, §6.4, §6.6
- `docs/frigate-api.md` §2.1 (sensul filtrelor)
