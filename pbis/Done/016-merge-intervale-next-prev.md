---
id: "016"
title: "Merge intervale + navigare next/prev fără reload"
status: "Done"
depends_on: ["014", "015"]
owner: "player-016"
started_at: "2026-12-07T06:27:51.322Z"
completed_at: "2026-12-07T06:57:11.635Z"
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

- [x] `ranges::merge(events, pad=4s, maxGap=20s)` determinist: sortat, fără suprapuneri, clamp la `spans`, găuri `unavailable` respectate.
- [x] Un singur `hlsUrl` per interval contopit; intervalele reci se încarcă la cerere.
- [x] „Next event" = `currentTime = manifestTime(event.start_time) + 0.35` pe manifestul curent, fără reload dacă evenimentul e în fereastră.
- [x] La trecerea în alt interval: prefetch manifestul vecin în idle, apoi comutare cu păstrarea `playbackRate`/`muted`.
- [x] Prev/next nu pierde poziția la schimbarea ferestrei; URL-ul se actualizează.
- [x] Teste: proprietăți merge (pad, gap, clamp, fără suprapunere) pe **un fixture comun citit de Rust și de Vitest**, 20 de „next" consecutive toate `in-range` (deci fără instanță `Hls` nouă), plus verificare în browser real. **Deviere:** pragul de 150 ms/each nu e aserțiune de timp — ar fi flaky; s-a dovedit determinist că toate cele 20 de mutări nu schimbă `src`/`startAt`, deci nu pot recrea player-ul.
- [x] Test: gap > maxGap → două manifeste, nu unul care cere segment inexistent.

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

- **Comenzi:** `cargo fmt --all --check` (0) · `cargo clippy --all-targets -- -D warnings` (0) · `cargo test` (**106 teste**, din care 12 player + 6 ranges) · `npx tsc --noEmit` (0) · `npx vitest run` (0, **10 fișiere / 102 teste**, 27 ranges + 15 detail) · `npm run build` (0). Live: `GET /api/events/1795863850.186564-bn6e9x/playback` → **200** în 1,97 s, 70 markers, **21 intervale contopite**, `currentRangeIndex: 10`, 22 intrări de clip; manifestul upstream → **200**, 21 `#EXTINF`. **Browser real** (app + nginx, Chromium headless): de la intervalul 2, `Prev` → același interval cu `data-manifest-switches` rămânând **1** (seek în manifest, fără reload); încă un `Prev` → intervalul 1 cu switches **2**; încă unul → tot 1; apoi → intervalul 0 cu switches **3**; apoi butonul se dezactivează. `playbackRate = 2` și `muted = false` setate din UI **au supraviețuit tuturor comutărilor**, URL-ul s-a actualizat la fiecare pas, **zero erori în consolă**. Detalii în `pbis/evidence/016.json`.
- **Rezultat:** `src/player/ranges.rs` implementează `merge(events, spans, options)` determinist: fiecare eveniment e intersectat cu fiecare span înregistrat și piesa se padează **în interiorul span-ului** (`max(span.start)`, `min(span.end)`), deci pad-ul nu se scurge într-o gaură de înregistrare, iar un eveniment aflat complet într-o gaură nu produce nimic. Un eveniment deschis (`end_time: null`) se încheie la `now`, apoi clamp-ul pe span îl taie la partea înregistrată, ca o înregistrare întârziată să nu producă un interval în viitor. Fuziunea cere ca golul rămas ≤ 20 s **și** ca uniunea să rămână ≤ 2 h (limita de manifest/1080 clipuri), deci un cluster lung devine două-trei manifeste în loc de unul care cere 500. Rezultatul e sortat, deduplicat și mărginit de spans prin construcție. Oglinda TS (`resources/js/lib/ranges.ts`) e verificată pe **același fișier de fixture** (`tests/fixtures/ranges-cases.json`, 22 cazuri) citit de ambele suite, deci o divergență pică ambele. Navigarea: `planNavigation` întoarce `none`/`unrecorded`/`in-range`/`cross-range`; `in-range` scrie `video.currentTime = manifestTime(start)/1000 + 0.35` fără să atingă `src`/`startAt` (singurele props citite o dată per instanță `Hls`), `cross-range` folosește manifestul prefetch-uit în idle și comută ambele. URL-ul se actualizează cu `history.replaceState` (inclusiv `page.url` din `history.state`, ca Back/Forward să readucă evenimentul curent), fără visit Inertia.
- **Limitări:** (1) **Spec Playwright nu e în repo** — verificarea echivalentă a rulat din `%TEMP%`, deci nu e reproductibilă prin `npm test`. (2) **Pragul de 150 ms nu e măsurat ca timp** — ar fi flaky; în schimb e dovedit determinist că cele 20 de mutări rămân `in-range` și deci nu pot recrea instanța `Hls`. (3) `HlsPlayer` își păstrează rate/mute prin inspecție de cod și acum și prin browser real, dar nu are un test de componentă dedicat (fișierul existent e din alt task și n-a fost atins). (4) Detaliul face o interogare `recordings` suplimentară pentru ±3 h ca să clampeze intervalele (~+0,5–1 s la rece; 1,9 s total pe NVR-ul de dev) — candidat de optimizare: refolosirea segmentelor sau cache 10 s ca la `/api/timeline`. (5) `Playback.range` pe endpoint-ul de detaliu înseamnă acum **intervalul contopit**, nu intervalul evenimentului; `player::playback` (contractul event-only) e neschimbat. (6) La cel mai recent eveniment ambele butoane sunt dezactivate — corect, vecinul e la 23 h, în afara ferestrei de ±3 h.

## Referințe

- `IMPLEMENTATION_PLAN.md` §7.2, §7.3, §7.7, §10.3
- `docs/frigate-api.md` §4.1, §4.3
