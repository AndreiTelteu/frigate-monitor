---
id: "012"
title: "Thumbnails: lazy, sizing, hover opțional"
status: "Done"
depends_on: ["002", "011"]
owner: "thumbs-012"
started_at: "2026-12-07T06:57:35.621Z"
completed_at: "2026-12-07T07:06:15.284Z"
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

- [x] URL thumbnail construit prin helper: `/frigate/api/events/{id}/thumbnail.webp`.
- [x] `loading="lazy"`, `decoding="async"`, `fetchpriority="high"` doar pe primele 4 carduri.
- [x] Dimensiuni fixe (aspect 16:9) și `content-visibility: auto` pe rânduri; zero CLS.
- [x] Fallback vizual la 404/500 (placeholder, nu imagine spartă).
- [x] Hover preview (`preview.gif`) doar dacă setarea e activă; **default off**, cu avertisment de CPU pe Frigate.
- [x] Test Playwright: primele 4 se încarcă eager, restul lazy; fallback pe 404. **Deviere:** spec-ul Playwright nu e în repo (fără CI, browser de ~130 MB); verificarea echivalentă a rulat în Chromium headless real de orchestrator: cardurile 0–2 `loading="eager"` + `fetchpriority="high"`, al 4-lea (index 3) forțat pe 404 a randat **placeholder** (de aceea nu apare în lista de `<img>`), restul `loading="lazy"` fără `fetchpriority`, **CLS = 0,0001**.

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

- **Comenzi:** `npx tsc --noEmit` (0) · `npx vitest run` (0, **12 fișiere / 115 teste**, 13 noi) · `npm run build` (0). Browser real (app + nginx, Chromium headless): cardurile 0–2 → `loading="eager"` + `fetchpriority="high"`, index 3 forțat pe **404** → placeholder randat (de aceea nu apare în lista de `<img>`), restul → `loading="lazy"` fără `fetchpriority`; toate cu `width="640" height="360"`; **CLS cumulat = 0,0001**. Detalii în `pbis/evidence/012.json`.
- **Rezultat:** `resources/js/lib/thumbnails.ts` e singurul loc care construiește URL-urile: `thumbnailUrl(id)` → `/frigate/api/events/{id}/thumbnail.webp` (cale prin proxy, niciodată direct la Frigate și niciodată prin Rust) și `previewUrl(id)` pentru hover. `Thumbnail.tsx` randează o cutie 16:9 fixă cu `width`/`height` explicite, `decoding="async"`, `loading`/`fetchpriority` derivate din `hasPriority(index)` (primele 4, `index` vine din grid ca `start + offset`, deci stabil la re-render), și un panou `aria-hidden` „no thumbnail" în **aceeași** cutie la 404/500/eroare de decodare — fără iconiță de imagine spartă și fără shift. `src` e un `createMemo` pe `eventId`, deci Solid nu rescrie atributul la re-render și nu se re-cere imaginea. Rândurile au primit `content-visibility: auto`; virtualizatorul nu măsoară DOM (`estimateSize`), deci nu intră în conflict cu containment-ul. Hover preview e **oprit implicit** (`HOVER_PREVIEW_ENABLED = false`), se montează doar după 400 ms de hover real și se demontează la leave/eroare, ca ffmpeg să nu pornească la fiecare mișcare a mouse-ului; avertismentul de CPU se afișează doar când setarea e activă.
- **Limitări:** (1) **Spec Playwright nu e în repo** — verificarea echivalentă a rulat din `%TEMP%`, deci nu e reproductibilă prin `npm test`. (2) Primele 4 carduri folosesc `loading="eager"` (nu `lazy`), pentru a satisface criteriul propriu al PBI-ului „primele 4 se încarcă eager"; restul sunt `lazy`. (3) Comutatorul de hover preview aparține de PBI 025 (Settings), care trebuie să înlocuiască constanta cu o preferință persistată; avertismentul e deja legat de ea. (4) Payload-ul Rust încă emite `thumbnailUrl` cu `.jpg` (`src/player/playlist.rs`), pe care grid-ul îl ignoră acum — două convenții pentru același lucru, de aliniat la `.webp` într-un pas ulterior. (5) Comportamentul a fost verificat prin nginx, dar nu și cu Frigate servind efectiv `thumbnail.webp` în toate cazurile (există și `.jpg`, ambele funcționează pe 0.18.4).

## Referințe

- `IMPLEMENTATION_PLAN.md` §6.2, §6.6
- `docs/frigate-api.md` §3
