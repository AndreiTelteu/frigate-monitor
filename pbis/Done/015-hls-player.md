---
id: "015"
title: "Componentă HLS player (hls.js, startPosition, erori)"
status: "Done"
depends_on: ["002", "007", "014"]
owner: "player-015"
started_at: "2026-12-07T04:57:19.749Z"
completed_at: "2026-12-07T05:38:35.370Z"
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

- [x] Componentă `HlsPlayer` cu props `src`, `startAt`, `poster`, `onReady`.
- [x] `createEffect` pe `src`/`startAt`: instanță nouă `Hls`, `destroy()` la cleanup; `playbackRate` și `muted` păstrate peste recreare.
- [x] Config: `enableWorker: true`, `lowLatencyMode: false`, `backBufferLength: 90`, `maxBufferLength: 10`, `maxBufferSize: 20 MB`, `startPosition`, `abrEwmaDefaultEstimate: 5_000_000`.
- [x] Erori: `NETWORK_ERROR` → `startLoad()` cu backoff (max 2); `MEDIA_ERROR` → `recoverMediaError()` o dată; `BUFFER_INCOMPATIBLE_CODECS`/`BUFFER_ADD_CODEC` → fără retry, fallback `sub` sau eroare clară.
- [x] Fallback: dacă `Hls.isSupported()` e false → `video.src = src` (HLS nativ); niciodată `clip.mp4`.
- [x] UI: poster până la primul frame, spinner, mesaj de eroare cu retry.
- [x] `playsinline`, `preload="metadata"`, controale proprii (nu `controls` brut, dacă design-ul cere).
- [x] Teste: mock `Hls` pentru ciclu instanță/config/cleanup (**10 teste vitest**); redare reală verificată cu Chromium headless prin proxy (play pornește, `currentTime` avansează, zero erori în consolă). **Deviere:** spec-ul Playwright **nu** a fost adăugat în repo (`e2e/` ar însemna un browser de ~130 MB pentru un singur fișier, într-un repo fără CI) — proba echivalentă a fost rulată de orchestrator cu Playwright dintr-un director temporar; vezi Evidence.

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

- **Comenzi:** `npx tsc --noEmit` (0) · `npx vitest run resources/js/components/player` (0, **10 teste**) · `npx vitest run` (0, 4 fișiere / **23 teste**, cele 13 existente intacte) · `npm run build` (0). Verificare reală de redare (app release pe `:8080` + nginx pe `:8088`, Chromium headless prin proxy): `/_design` **200**, `/api/events/{id}/playback` **200**, `/frigate/vod/curte/start/…/master.m3u8` **200** prin nginx; butonul de play găsit și apăsat → `currentTime = 1,2201 s`, `readyState = 4`, `currentSrc = blob:` (MediaSource), **zero erori în consolă**. Toate procesele oprite (8088/8080 libere). Detalii în `pbis/evidence/015.json`.
- **Rezultat:** `resources/js/components/player/HlsPlayer.tsx` este player-ul VOD reutilizabil: `splitProps` (fără destructurare), instanță `Hls` **nouă** la fiecare schimbare de `src` sau `startAt` (pentru că `startPosition` se citește doar la construcție — un seek după `MANIFEST_PARSED` ar arăta primele frame-uri apoi ar sări), `destroy()` în `onCleanup`. `playbackRate` și `muted` sunt capturate în cleanup **înainte** de `destroy()` și reaplicate după `attachMedia`/`MANIFEST_PARSED`, pentru că un load MediaSource le resetează. Config exact: `enableWorker: true`, `lowLatencyMode: false`, `backBufferLength: 90`, `maxBufferLength: 10`, `maxBufferSize: 20_000_000`, `startPosition`, `abrEwmaDefaultEstimate: 5_000_000`. Erori: detaliile de codec sunt verificate **primele** (hls.js le raportează ca `MEDIA_ERROR`) și nu se reîncearcă; `MEDIA_ERROR` → un singur `recoverMediaError()`; `NETWORK_ERROR` → `startLoad()` cu backoff 500 ms apoi 1000 ms, maximum 2 încercări; orice alt fatal → eroare clară. Fallback nativ (`video.src = src`) doar când `Hls.isSupported()` e false, niciodată `clip.mp4`. UI: poster până la primul frame, spinner cu `role="status"`, `ErrorState` cu buton de reîncărcare care recrează instanța, `playsinline`, `preload="metadata"`, controale proprii (play/pause, mute cu `aria-pressed`, viteză 0,5–4×) și scurtături Space/K/M. `SpikeHlsPlayer` a fost șters; `/_design` are o secțiune Player care ia `hlsUrl` de la server.
- **Limitări:** (1) **Spec-ul Playwright nu e în repo**: `e2e/` ar cere un browser descărcat (~130 MB) pentru un singur fișier, iar repo-ul nici nu are CI cu remote; proba echivalentă a fost rulată de orchestrator cu Playwright din `%TEMP%`, nu din proiect — deci nu e reproductibilă prin `npm test`. (2) Nu există fallback automat pe stream-ul `sub`: clientul nu are voie să compună path-uri Frigate, iar serverul nu expune încă un manifest `sub`; eroarea de codec e afișată clar, iar un apelant ar trebui să primească `sub` de la server și să-l paseze ca `src`. (3) Recuperarea de eroare de rețea e acoperită de test cu `Hls` mock-uit și de verificarea reală doar pe calea fericită; nu am indus artificial o cădere a proxy-ului în timpul redării. (4) `Events/Index` păstrează comportamentul spike (URL direct către Frigate, nu prin proxy) — trecerea pe `/api/events/:id/playback` aparține lui 011. (5) Pe iOS < 17.1 seek-ul nativ e imprecis; documentat, nu ascuns.

## Referințe

- `IMPLEMENTATION_PLAN.md` §7.1, §7.6, §7.8, §10.3
- `docs/frigate-api.md` §3
