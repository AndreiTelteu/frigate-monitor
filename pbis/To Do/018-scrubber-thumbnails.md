---
id: "018"
title: "Scrubber cu thumbnails (coadă, LRU, prefetch)"
status: "To Do"
depends_on: ["014", "015"]
owner: null
started_at: null
completed_at: null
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

- [ ] Scrubber afișează poziția în timp real prin `requestAnimationFrame`, nu `timeupdate`.
- [ ] Thumbnail la drag: debounce 120 ms, max 2 request-uri concurente, restul în coadă cu prioritate pe poziția curentă.
- [ ] LRU client 300 imagini; `AbortController` anulează cererile depășite.
- [ ] Prefetch `playhead ± 10 s` din 2 în 2 secunde, în `requestIdleCallback`.
- [ ] 404/500 (înregistrare expirată) → thumbnail-ul celui mai apropiat eveniment, fără eroare vizibilă.
- [ ] Afișare `HH:MM:SS` + delta față de evenimentul curent („−12 s / +37 s").
- [ ] Click/drag pe scrubber → seek exact prin `manifestTime`.
- [ ] Teste: coada nu depășește 2 concurente, LRU evictează, abort la drag rapid, fallback 404.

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

- **Comenzi:** _de completat la finalizare._
- **Rezultat:** _de completat._
- **Limitări:** _de completat._

## Referințe

- `IMPLEMENTATION_PLAN.md` §7.4, §7.5
- `docs/frigate-api.md` §3 (snapshot la timestamp)
