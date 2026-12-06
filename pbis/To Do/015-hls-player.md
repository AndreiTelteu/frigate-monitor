---
id: "015"
title: "Componentă HLS player (hls.js, startPosition, erori)"
status: "To Do"
depends_on: ["002", "007", "014"]
owner: null
started_at: null
completed_at: null
phase: "3 — Player"
estimate_days: 2
module: player
---

# 015 · Componentă HLS player (hls.js, startPosition, erori)

## Obiectiv

Un player Solid reutilizabil care pornește direct la poziția cerută, fără seek după load, și care tratează corect erorile de rețea/media. Este baza pentru review-ul rapid și pentru toate modurile din 019.

## Context

`startPosition` se pune în config-ul `Hls`, nu prin `startLoad()` după `MANIFEST_PARSED`. Schimbarea sursei = instanță nouă. Pe iOS se preferă hls.js când `Hls.isSupported()`; HLS nativ doar fallback. A se citi `IMPLEMENTATION_PLAN.md` §7.6, §7.8, §10.3.

## Criterii de acceptare

- [ ] Componentă `HlsPlayer` cu props `src`, `startAt`, `poster`, `onReady`.
- [ ] `createEffect` pe `src`/`startAt`: instanță nouă `Hls`, `destroy()` la cleanup; `playbackRate` și `muted` păstrate peste recreare.
- [ ] Config: `enableWorker: true`, `lowLatencyMode: false`, `backBufferLength: 90`, `maxBufferLength: 10`, `maxBufferSize: 20 MB`, `startPosition`, `abrEwmaDefaultEstimate: 5_000_000`.
- [ ] Erori: `NETWORK_ERROR` → `startLoad()` cu backoff (max 2); `MEDIA_ERROR` → `recoverMediaError()` o dată; `BUFFER_INCOMPATIBLE_CODECS`/`BUFFER_ADD_CODEC` → fără retry, fallback `sub` sau eroare clară.
- [ ] Fallback: dacă `Hls.isSupported()` e false → `video.src = src` (HLS nativ); niciodată `clip.mp4`.
- [ ] UI: poster până la primul frame, spinner, mesaj de eroare cu retry.
- [ ] `playsinline`, `preload="metadata"`, controale proprii (nu `controls` brut, dacă design-ul cere).
- [ ] Teste: mock `Hls` pentru ciclu instanță/config/cleanup; Playwright: play pornește < 1 s, eroare de rețea se recuperează.

## Note de implementare

- Nu se reutilizează instanța `Hls` la schimbarea sursei: `startPosition` nu s-ar aplica.
- `video.playbackRate` 0.5–4× funcționează pe VOD.
- Player-ul primește URL-uri complete de la server; nu compune path-uri Frigate.
- Pe iOS < 17.1 seek-ul nativ e imprecis — se documentează ca limitare, nu se ascunde.

## Verificare

```sh
npx tsc --noEmit
npx vitest run resources/js/components/player
npx playwright test e2e/player.spec.ts
```

## Evidence

- **Comenzi:** _de completat la finalizare._
- **Rezultat:** _de completat._
- **Limitări:** _de completat._

## Referințe

- `IMPLEMENTATION_PLAN.md` §7.1, §7.6, §7.8, §10.3
- `docs/frigate-api.md` §3
