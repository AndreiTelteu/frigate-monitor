---
id: "016"
title: "Merge intervale + navigare next/prev fără reload"
status: "To Do"
depends_on: ["014", "015"]
owner: null
started_at: null
completed_at: null
phase: "3 — Player"
estimate_days: 2
module: player
---

# 016 · Merge intervale + navigare next/prev fără reload

## Obiectiv

Ideea-cheie a produsului: un singur manifest HLS pentru un interval continuu. „Next event" devine `video.currentTime = manifestTime(...)`, nu o reîncărcare de player.

## Context

Fiecare eveniment se extinde cu `pad = 4 s`; intervalele cu gol ≤ `maxGap = 20 s` se contopesc; rezultatul se taie la granițele de acoperire. Un manifest per interval (de regulă 1–3 pe zi). A se citi `IMPLEMENTATION_PLAN.md` §7.2, §7.3, §7.7, §10.3.

## Criterii de acceptare

- [ ] `ranges::merge(events, pad=4s, maxGap=20s)` determinist: sortat, fără suprapuneri, clamp la `spans`, găuri `unavailable` respectate.
- [ ] Un singur `hlsUrl` per interval contopit; intervalele reci se încarcă la cerere.
- [ ] „Next event" = `currentTime = manifestTime(event.start_time) + 0.35` pe manifestul curent, fără reload dacă evenimentul e în fereastră.
- [ ] La trecerea în alt interval: prefetch manifestul vecin în idle, apoi comutare cu păstrarea `playbackRate`/`muted`.
- [ ] Prev/next nu pierde poziția la schimbarea ferestrei; URL-ul se actualizează.
- [ ] Teste: proprietăți merge (pad, gap, clamp, fără suprapunere), 20 de „next" consecutive < 150 ms fiecare, fără reload de manifest în fereastră.
- [ ] Test: gap > maxGap → două manifeste, nu unul care cere segment inexistent.

## Note de implementare

- Tăierea la `spans` este obligatorie: un interval care depășește acoperirea cere segmente inexistente și dă erori.
- Ferestrele se limitează la 1–2 h din cauza limitei de 1080 clips (vezi 014).
- `pad`-ul nu se aplică peste granița unei găuri de înregistrare.
- Nu se face seek pe `clip.mp4`.

## Verificare

```sh
cargo test -p frigate-monitor ranges
npx vitest run resources/js/lib/ranges.test.ts
npx playwright test e2e/review-next.spec.ts
```

## Evidence

- **Comenzi:** _de completat la finalizare._
- **Rezultat:** _de completat._
- **Limitări:** _de completat._

## Referințe

- `IMPLEMENTATION_PLAN.md` §7.2, §7.3, §7.7, §10.3
- `docs/frigate-api.md` §4.1, §4.3
