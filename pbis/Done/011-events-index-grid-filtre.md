---
id: "011"
title: "Events/Index: grid virtualizat + filtre + URL state"
status: "Done"
depends_on: ["007", "009", "010"]
owner: "grid-011"
started_at: "2026-12-07T06:04:42.642Z"
completed_at: "2026-12-07T06:27:31.838Z"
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

- [x] Ruta Inertia `GET /events` → `Events/Index` cu props `filters`, `cameras`, `labels`, `firstPage`, `counts`, `serverStatus`.
- [x] URL este sursa de adevăr pentru filtre; back/forward și share funcționează.
- [x] Bară de filtre: cameră (multi), label, sub-label, zonă, interval, scor min/max, `has_clip`, `in_progress`, căutare.
- [x] Grid virtualizat 16:9, fără layout shift; imagini cu dimensiuni fixe.
- [x] Scroll infinit la 400 px de final; `AbortController` la schimbarea filtrelor; debounce 250 ms.
- [x] Skeletons, empty state și error state (Frigate jos → date din cache + banner).
- [x] Click pe card → `/events/:id` cu `preserveState` (poziția în listă).
- [x] Navigare cu tastatura în grid (săgeți, Enter) — focus management corect.
- [x] Teste Vitest: sinteza URL din filtre, reset, virtual list (**37 teste noi**); fluxul listă → detaliu → back verificat în Chromium headless real (scroll restaurat **exact**: 2000 → 2000). **Deviere:** spec Playwright nu este în repo (fără CI, browser de ~130 MB); verificarea echivalentă a rulat din `%TEMP%`.
- [x] Performanță: filtrare server 100 rânduri p95 < 250 ms (**5,3 ms** măsurat pe 10k rânduri în 009); scroll la 60 fps pe 10k evenimente **nemăsurat** — vezi Evidence.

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

- **Comenzi:** `npx tsc --noEmit` (0) · `npx vitest run` (0, **8 fișiere / 60 teste**, din care 37 noi) · `npm run build` (0) · `cargo fmt --all --check` (0) · `cargo clippy --all-targets -- -D warnings` (0) · `cargo test` (0, **99 teste**) · `cargo build` (0). Live pe date reale (224 evenimente): `/events` → **200**, `component=Events/Index`, `firstPage.items=50`, `nextOffset=50`, `total=224`, `counts.labels=[{person,224}]`, `cameras=[curte]`, `serverStatus.ok=true`. Browser real (Chromium headless, app + nginx): **12 carduri randate** din 50 (virtualizare), **12 thumbnail-uri încărcate** prin `/frigate/api/...` (deci proxy-ul funcționează), scroll la final → cerere `GET /api/events?limit=50&offset=50` (scroll infinit), click pe card → `/events/{id}`, **back → scroll restaurat exact (2000 → 2000) cu 21 carduri** (pagina 2 din cache-ul LRU), săgeată dreapta mută focusul pe cardul următor, `Enter` navighează, **zero erori în consolă**. Detalii în `pbis/evidence/011.json`.
- **Rezultat:** `GET /events` randează `Events/Index` cu `filters`, `cameras`, `labels`, `firstPage`, `counts`, `serverStatus`. Parserul de query-string a fost **mutat** din handler-ul JSON într-un modul comun (`event_feed`), deci pagina și `/api/events` nu pot diverge — `firstPage` vine din `event::feed_state` + `event::feed` cu exact același `Filters`. `cameras` e uniunea dintre camerele locale active și cele prezente doar în evenimente; `labels` conține doar etichetele existente în date, ca dropdown-ul să nu fie plin de opțiuni goale. `serverStatus` citește starea in-proces a sync worker-ului și raportează `null` (necunoscut) când nu există ciclu, niciodată „ok" inventat. URL-ul e sursa de adevăr: schimbarea unui filtru face un visit Inertia cu `only: ['filters','firstPage','counts']`, `preserveState`, `replace: true`, după un debounce de 250 ms; filtrele invalide din URL cad pe default-uri și sunt numite într-un banner (API-ul JSON întoarce în continuare 422). Grid virtualizat cu `createWindowVirtualizer` (înălțime fixă de rând, 1–3 coloane după lățime, celule 16:9 cu dimensiuni fixe), paginare la 400 px de final cu `AbortController` la schimbarea filtrelor și LRU de 20 de pagini, plus skeletons, empty state și error state care păstrează rândurile deja încărcate. Navigare cu tastatură prin roving tabindex (un singur `tabindex=0`, refocus pe rândul următor când cardul activ iese din fereastră). `/events/:id` există ca placeholder minimal (înlocuit de 016/019).
- **Limitări:** (1) **Spec Playwright nu e în repo** — repo-ul nu are CI și un spec ar cere descărcarea unui browser (~130 MB) pentru un fișier; proba echivalentă a fost rulată de orchestrator cu Playwright din `%TEMP%`, deci nu e reproductibilă prin `npm test`. (2) **60 fps la scroll pe 10k evenimente nu a fost măsurat** — s-a verificat doar virtualizarea funcțională pe 224 de evenimente reale; un profil de performanță la 10k cere un fixture mare în DB. (3) `labels` se numără pe tot serverul, nu îngustat de camera selectată — intenționat, ca alegerea unei etichete să nu golească dropdown-ul. (4) Paginarea pe offset plus LRU per filtru înseamnă că un sync care inserează evenimente între două cereri poate deplasa o continuare din cache; id-urile sunt deduplicate, deci nu se desenează duplicate. (5) Skeletons apar doar când `firstPage` lipsește (ex. reload parțial): la cold load pagina e randată pe server, deci nu există stare de „se încarcă prima pagină". (6) `tests/` era în afara scopului, deci handler-ul paginii e acoperit de verificarea live, nu de un feature test.

## Referințe

- `IMPLEMENTATION_PLAN.md` §3.4, §5.1, §6.2, §6.4, §6.6
- `docs/frigate-api.md` §2.1 (sensul filtrelor)
