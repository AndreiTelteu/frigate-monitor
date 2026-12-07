---
id: "020"
title: "Live/Index: grilă + MSE prin video-rtc.js"
status: "In Progress"
depends_on: ["002", "007"]
owner: "ui-020"
started_at: "2026-12-07T07:31:18.329Z"
completed_at: null
phase: "4 — Live"
estimate_days: 3
module: frontend-live
---

# 020 · Live/Index: grilă + MSE prin video-rtc.js

## Obiectiv

Live view cu latență mică, fără media server nou: grilă de camere prin go2rtc, MSE implicit, WebRTC opțional. Fiecare tile pornește doar când e vizibil.

## Context

Frigate expune `/live/mse/api/ws` (WebSocket, ~0.3–1 s) și `/live/webrtc/api/ws` (~0.2 s, cere port 8555). Clientul folosește `video-rtc.js` din go2rtc (MIT) în modul MSE. Lista de stream-uri: `/api/go2rtc/streams`. A se citi `IMPLEMENTATION_PLAN.md` §3.5, §6.5, §9, §10.4.

## Criterii de acceptare

- [ ] Ruta `GET /live` → `Live/Index` cu props `cameras`, `streams`, `layout`, `go2rtcStatus`.
- [ ] `GET /api/live/cameras` → `{ cameras, streams, codecs, latencyMode }`.
- [ ] Grilă 1×1, 2×2, 3×3; layout persistat în preferințe.
- [ ] `useGo2rtc` wrapper peste `video-rtc.js` (MSE), attach/detach per tile; WS la `/frigate/live/mse/api/ws?src=<camera>`.
- [ ] Lazy mount cu `IntersectionObserver`; maximum 4 stream-uri simultan.
- [ ] Selector `main`/`sub` per cameră; un singur tile cu audio activ; dublu-click fullscreen.
- [ ] Fallback `latest.webp` la 1 fps + banner „live indisponibil" când MSE nu pornește.
- [ ] Detectare H.265: mesaj clar / stream transcodat, niciodată ecran negru.
- [ ] Eroare per tile cu retry exponențial, fără să afecteze celelalte camere.
- [ ] Teste Playwright: 4 camere 2×2 pornesc < 2 s, latență MSE < 1,5 s, tile invizibil nu pornește.

## Note de implementare

- WebRTC rămâne toggle opțional, doar LAN/VPN; fără TURN în v1.
- Se copiază `video-rtc.js` în `resources/js/vendor/` (vendorizat, versiune fixată).
- Nu se expune UI-ul go2rtc sau endpoint-uri de admin; proxy doar GET + WSS.
- Audio pornește mut (autoplay policy), unmute la gest.
- MSE necesită un singur port WSS; nu se adaugă TURN.

## Verificare

```sh
npx tsc --noEmit
npx playwright test e2e/live.spec.ts
# manual: 4 camere, latență, H.265
```

## Evidence

- **Comenzi:** _de completat la finalizare._
- **Rezultat:** _de completat._
- **Limitări:** _de completat._

## Referințe

- `IMPLEMENTATION_PLAN.md` §3.5, §6.5, §9, §10.4
- `docs/frigate-api.md` §5
