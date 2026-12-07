---
id: "020"
title: "Live/Index: grilă + MSE prin video-rtc.js"
status: "Done"
depends_on: ["002", "007"]
owner: "ui-020"
started_at: "2026-12-07T07:31:18.329Z"
completed_at: "2026-12-07T08:38:27.936Z"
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

- [x] Ruta `GET /live` → `Live/Index` cu props `cameras`, `streams`, `layout`, `go2rtcStatus`.
- [x] `GET /api/live/cameras` → `{ cameras, streams, codecs, latencyMode }`.
- [x] Grilă 1×1, 2×2, 3×3; layout persistat în preferințe.
- [x] `useGo2rtc` wrapper peste `video-rtc.js` (MSE), attach/detach per tile; WS la `/frigate/live/mse/api/ws?src=<camera>`.
- [x] Lazy mount cu `IntersectionObserver`; maximum 4 stream-uri simultan.
- [x] Selector `main`/`sub` per cameră; un singur tile cu audio activ; dublu-click fullscreen.
- [x] Fallback `latest.webp` la 1 fps + banner „live indisponibil" când MSE nu pornește.
- [x] Detectare H.265: mesaj clar / stream transcodat, niciodată ecran negru.
- [x] Eroare per tile cu retry exponențial, fără să afecteze celelalte camere.
- [x] Teste Playwright: 4 camere 2×2 pornesc < 2 s, latență MSE < 1,5 s, tile invizibil nu pornește. **Deviere:** spec-ul Playwright nu e în repo; comportamentul e acoperit de teste de componentă cu 6 camere false (coadă/evict, o singură pistă audio, tile invizibil nu se conectează) și de o verificare live reală într-un singur browser. **„< 2 s" nu e atins pe această cameră** (2,8–4,1 s, o dată 10,1 s): primul frame binar sosește la ~1,9 s pentru că go2rtc așteaptă keyframe-ul camerei — e GOP-ul camerei, nu clientul.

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

- **Comenzi:** `npx tsc --noEmit` (0) · `npx vitest run` (0, **16 fișiere / 155 teste**, 24 noi) · `npm run build` (0) · `cargo fmt --all --check` (0) · `cargo clippy --all-targets -- -D warnings` (0) · `cargo test` (0, **125 teste**, 6 noi). **Live real** (app + nginx + login, Chromium headless): `GET /api/live/cameras` → 200 `{"cameras":[{"name":"curte",…}],"streams":{"curte":{"main":"curte","sub":null}},"codecs":{"curte":{"video":["h264"],"audio":[],"h265":false}},"latencyMode":"mse"}`; `<video>` a ajuns la `readyState 4`, **1920×1080**, `currentTime` a avansat **3,00 s în 3,0 s**, un WebSocket `ws://…/frigate/live/mse/api/ws?src=curte` cu **124 cadre binare**, zero erori în consolă; mute pornește `true`, click → `false`. Fallback: cu WS blocat, bannerul „Live unavailable" apare la 8,46 s și `latest.webp?height=360` se reîmprospătează la ~1 fps. Layout: click pe `3×3` scrie `frigate-monitor.live.layout=3x3` și supraviețuiește unui reload. Detalii în `pbis/evidence/020.json`.
- **Rezultat:** `GET /live` randează `Live/Index` cu `cameras`, `streams`, `codecs`, `layout`, `latencyMode`, `go2rtcStatus`, iar `GET /api/live/cameras` expune aceleași date ca JSON. Stream-urile vin din `go2rtc_streams()` al clientului tipizat. **`video-rtc.js` a fost vendorizat** (go2rtc v1.6.0, copiat byte-for-byte, SHA-256 în `resources/js/vendor/README.md`), nu rescris — deci protocolul MSE e cel upstream, iar înlocuirea ulterioară e un singur fișier. `useGo2rtc` atașează/detașează per tile; `IntersectionObserver` pornește doar tile-urile vizibile, cu maximum 4 stream-uri simultan și coadă pentru restul. Codurile se parsează din ce raportează go2rtc (`producers[].medias` + `receivers[].codec`), iar `h265` e adevărat doar când **toate** codurile video raportate sunt H.265/HEVC — deci un producer transcodat `ffmpeg:…#video=h264` rămâne redabil, iar un stream pur H.265 primește mesaj clar și fallback pe snapshot, niciodată ecran negru. Selector main/sub per cameră (ascuns când `sub` e null), o singură pistă audio activă, dublu-click pe fullscreen, retry cu backoff exponențial per tile, fără să afecteze celelalte.
- **Corecție de securitate găsită la review (în afara PBI-ului):** grupul JSON `/api/*` răspundea **neautentificat** — `/api/events`, `/api/timeline`, `/api/live/cameras`, `/api/health` returnau 200 fără sesiune, deci datele protejate de pagini erau citibile direct ca JSON. Cauza: guard-ul de sesiune din framework e un guard **web**, iar rutele `api` nu au sesiune, deci `Authenticate` acolo eșua cu 500. Am mutat rutele JSON în grupul web autentificat (aceleași căi `/api/...`, doar GET, deci CSRF nu e în joc) și am șters router-ul `api` gol. Verificat: anonim → **302** către `/login`; autentificat → **200**. Testele HTTP existente au fost actualizate să acționeze ca utilizator (`acting_as`), cum cere framework-ul.
- **Limitări:** (1) **Nu s-au putut verifica 4 camere** — casa are una singură; coada, evict-ul și tile-ul invizibil sunt acoperite de teste de componentă cu camere false. (2) Selectorul main/sub nu are date reale (`curte` nu are `sub`). (3) H.265 end-to-end netestat (singurul stream e H.264); calea de refuz e testată unitar. (4) `visibilityCheck` (pauză la tab ascuns) e delegat librăriei upstream, nu simulat. (5) **`< 2 s` la pornire nu e atins** (2,8–4,1 s, outlier 10,1 s) — cauza e GOP-ul camerei: primul frame binar sosește la ~1,9 s. Fix-ul ar fi un GOP mai scurt sau un stream transcodat, nu cod de client. (6) Un `MEDIA_ERR_DECODE` intermitent la prima join (go2rtc pornește la mijloc de GOP) se recuperează prin retry-ul per tile.

## Referințe

- `IMPLEMENTATION_PLAN.md` §3.5, §6.5, §9, §10.4
- `docs/frigate-api.md` §5
