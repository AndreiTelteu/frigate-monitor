---
id: "018"
title: "Scrubber cu thumbnails (coadă, LRU, prefetch)"
status: "Done"
depends_on: ["014", "015"]
owner: "ui-018"
started_at: "2026-12-07T09:16:38.446Z"
completed_at: "2026-12-07T10:00:27.330Z"
phase: "3 — Player"
estimate_days: 1.5
module: player
---

# 018 · Scrubber cu thumbnails (coadă, LRU, prefetch)

## Obiectiv

Scrubber fluid cu previzualizare la drag, fără să topească CPU-ul Frigate. Fiecare thumbnail pornește un ffmpeg pe Frigate, deci cererile trebuie limitate, prioritizate și cache-uite.

## Context

Frame istoric: `GET /api/{camera}/recordings/{ts}/snapshot.jpg?height=160`. Strategia: debounce 120 ms, max 2 concurente, coadă cu prioritate pe ultima poziție, LRU 300, `AbortController`, prefetch `playhead ± 10 s` la 2 s. A se citi `IMPLEMENTATION_PLAN.md` §7.4, §7.5.

## Criterii de acceptare

- [x] Scrubber afișează poziția în timp real prin `requestAnimationFrame`, nu `timeupdate`.
- [x] Thumbnail la drag: debounce 120 ms, max 2 request-uri concurente, restul în coadă cu prioritate pe poziția curentă.
- [x] LRU client 300 imagini; `AbortController` anulează cererile depășite.
- [x] Prefetch `playhead ± 10 s` din 2 în 2 secunde, în `requestIdleCallback`.
- [x] 404/500 (înregistrare expirată) → thumbnail-ul celui mai apropiat eveniment, fără eroare vizibilă.
- [x] Afișare `HH:MM:SS` + delta față de evenimentul curent („−12 s / +37 s").
- [x] Click/drag pe scrubber → seek exact prin `manifestTime`.
- [x] Teste: coada nu depășește 2 concurente, LRU evictează, abort la drag rapid, fallback 404.

## Note de implementare

- Nu se cere un thumbnail la fiecare pixel de drag; debounce-ul e obligatoriu.
- Imaginile se păstrează cu dimensiuni fixe, fără CLS.
- Alternativa `preview_frames` (necesită indexare) rămâne opțională, doar dacă snapshot-urile se dovedesc prea scumpe.
- `height=160` ține costul mic; nu se cere rezoluție mare pentru scrub.

## Verificare

```sh
npx tsc --noEmit
npx vitest run resources/js/components/player/scrubber
npx playwright test e2e/scrubber.spec.ts
```

## Evidence

- **Comenzi:** `npx tsc --noEmit` (0) · `npx vitest run` (0, **22 fișiere / 251 teste**, 38 noi pentru scrubber) · `npm run build` (0) · `cargo test` (0, 132 teste). Browser real prin nginx: scrubber-ul e prezent (`role="slider"`), iar la drag preview-ul apare cu imagine reală din **`/api/curte/recordings/{ts}/snapshot.jpg?height=160`** — 3 cereri, toate **200**, pe secunde distincte (`…544`, `…548`, `…551`), deci bucketing-ul pe secundă funcționează și nu se inundă NVR-ul. Detalii în `pbis/evidence/018.json`.
- **Rezultat:** `resources/js/lib/scrubber.ts` ține politica fără DOM: URL-ul de snapshot, bucket pe secundă, `ThumbnailQueue` cu **maximum 2 cereri concurente**, prioritate pe poziția curentă, `AbortController` care anulează cererile depășite, **LRU 300** imagini și fallback pe thumbnail-ul celui mai apropiat eveniment la 404/500. `Scrubber.tsx` desenează playhead-ul cu **`requestAnimationFrame`** (nu `timeupdate`), arată preview-ul doar în timpul drag-ului, cu debounce **120 ms**, scrie `currentTime` doar la pointer-down și pointer-up (seek continuu ar re-bufferiza HLS la fiecare pixel), și prefetch-uiește `playhead ± 10 s` la 2 s în `requestIdleCallback`. Eticheta arată `HH:MM:SS` plus delta față de granițele evenimentului („−12 s / +37 s"), cu o singură latură la marginile intervalului. Endpoint-ul a fost verificat pe NVR-ul real: `snapshot.jpg?height=160` → 200 `image/jpeg` în 0,59–0,67 s (`snapshot.webp` e servit tot ca `image/jpeg` pe acest build), iar un timestamp expirat → 404. Un bug real a fost găsit de teste și reparat: timeout-ul de idle de 2 s se lovea de intervalul de 2 s și anula fiecare callback exact la termen.
- **Limitări:** (1) **Nicio verificare Playwright în repo** — proba reală a rulat din `%TEMP%` cu Chromium headless, deci nu e reproductibilă prin `npm test`. (2) Layout-ul popup-ului la marginile șinei e gândit, nu văzut randat. (3) `snapshot.webp` nu poate fi folosit ca format pe 0.18.4 (serverul răspunde `image/jpeg`), deci rămâne `.jpg`. (4) Preview-ul cere ~0,6 s per cadru; throttling-ul e obligatoriu, nu o optimizare. (5) Prefetch-ul rulează doar în `requestIdleCallback`, deci pe un tab foarte aglomerat poate fi amânat — acceptabil, nu corectitudine.

## Referințe

- `IMPLEMENTATION_PLAN.md` §7.4, §7.5
- `docs/frigate-api.md` §3 (snapshot la timestamp)
