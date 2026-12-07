---
id: "002"
title: "Proxy nginx same-origin: HLS + WSS + cookie"
status: "Done"
depends_on: []
owner: "infra-002"
started_at: "2026-12-07T01:23:46.771Z"
completed_at: "2026-12-07T02:01:14.715Z"
phase: "0 — Spike"
estimate_days: 1.5
module: infra
---

# 002 · Proxy nginx same-origin: HLS + WSS + cookie

## Obiectiv

Un singur origin pentru browser: aplicația Rust pe `/`, iar Frigate pe **un singur prefix path-preserving** `/frigate/`. HLS, thumbnails și WebSocket-ul de live trec prin nginx, nu prin Rust.

## Context

`/frigate/api/...` → `frigate:5000/api/...`, `/frigate/vod/...` → `frigate:5000/vod/...`, `/frigate/live/...` → `frigate:5000/live/...`. Playlist-urile HLS stau la `/vod/`, nu la `/api/vod/`; `/api/vod/...` e doar mapping JSON. Un prefix `/frigate-api/` + rewrite ar da 404 la `master.m3u8`. A se citi `IMPLEMENTATION_PLAN.md` §3.2, §9, §11 și `docs/frigate-api.md` §3, §8.8.

## Criterii de acceptare

- [x] `deploy/nginx.conf` (dev) cu `map $http_upgrade $connection_upgrade`.
- [x] `location /frigate/` → `proxy_pass http://frigate:5000/;`, `limit_except GET { deny all; }`, `proxy_http_version 1.1`, `Upgrade`/`Connection`, `proxy_buffering off`, `proxy_read_timeout 3600s`, `proxy_cache off`.
- [x] `location = /frigate/api/go2rtc/webrtc` permite **doar** POST (WebRTC opțional, documentat ca off by default).
- [x] `location /` → `app:8080`; `location /assets/` cu cache immutable.
- [x] `location = /api/stream` fără buffering (poate fi stub până la 023).
- [x] Contract cookie documentat: `frigate_token` HttpOnly, `Path=/frigate`, `SameSite=Lax`, `Secure`; nginx îl forwardează neatins.
- [x] Smoke: `master.m3u8` 200 prin `/frigate/vod/...`; un segment HLS real 200, inclusiv `Range`; un thumbnail (`GET`) 200; handshake WSS `101` pe `/frigate/live/mse/api/ws`. Pe 0.18 segmentele sunt fMP4 (`*.m4s`), nu `.ts`, iar Frigate răspunde `405` la `HEAD` pe thumbnail — ambele verificări s-au făcut pe varianta reală.
- [x] `/frigate/api/vod/.../master.m3u8` întoarce eroare (trap documentat, nu se „repară").
- [x] POST pe `/frigate/api/events` → 403; doar GET/HEAD trec.
- [x] Test negativ: path traversal (`/frigate/../`) nu iese din prefix.

## Note de implementare

- WebSocket handshake este tot GET, deci `limit_except GET` nu îl blochează.
- Nu se expune UI-ul go2rtc sau endpoint-uri de admin; rolul Frigate este `viewer`.
- `proxy_buffering off` este obligatoriu pentru HLS, thumbnails și SSE.
- Se documentează în `deploy/README.md` de ce media nu trece prin Rust (`sendfile`, zero-copy, CPU ~0).

## Verificare

```sh
docker compose up -d nginx
curl -sI http://localhost/frigate/vod/event/<id>/master.m3u8
curl -sI -H 'Range: bytes=0-1023' http://localhost/frigate/vod/<camera>/start/<s>/end/<e>/segment-0.ts
curl -sI http://localhost/frigate/api/events/<id>/thumbnail.webp
curl -s -o /dev/null -w '%{http_code}\n' -X POST http://localhost/frigate/api/events
# WSS: wscat -c ws://localhost/frigate/live/mse/api/ws?src=<camera>
```

## Evidence

- **Comenzi:** `nginx.exe -t` pe copia de smoke (0) · `cargo build --release` (0) · aplicația pe `SERVER_HOST=127.0.0.1 SERVER_PORT=8080` + nginx portabil 1.30.8 pe `:8088` (config din `deploy/nginx.conf` cu exact 3 substituții: `frigate:5000`→`cogealac.nvr:5000`, `app:8080`→`127.0.0.1:8080`, `listen 80`→`listen 8088`). Rezultate măsurate: `master.m3u8` **200** `application/vnd.apple.mpegurl`; segment real `seg-1-v1-x3.m4s` **200** `video/mp4` și cu `Range: bytes=0-1023` **206** + `Content-Range: bytes 0-1023/13388200`; thumbnail `GET` **200** `image/webp`; handshake WSS `/frigate/live/mse/api/ws?src=curte` → **101 Switching Protocols** (`Server: nginx/1.30.8`); `POST /frigate/api/events` → **403**; `GET /frigate/api/vod/event/<id>/master.m3u8` → **404** `{"detail":"Not Found"}` (capcana, nereparată); `/frigate/../` și `/frigate/../../` → **400**; `GET /` → **200**; `/frigate/api/version` → **200**; `GET /frigate/api/go2rtc/webrtc` → **403** (doar POST); asset `/build/assets/app-*.css` → **200** cu `Cache-Control: public, max-age=31536000, immutable`. Detalii în `pbis/evidence/002.json`.
- **Rezultat:** Un singur origin pentru browser. `deploy/nginx.conf` este un fragment stil *conf.d* (se montează ca `/etc/nginx/conf.d/default.conf`) cu `map $http_upgrade $connection_upgrade`, prefix path-preserving `/frigate/` → `frigate:5000/` (fără rewrite-uri), `limit_except GET { deny all; }`, `proxy_buffering off`, `proxy_cache off`, `proxy_read_timeout 3600s`, POST permis doar pe semnalizarea WebRTC, `/api/stream` fără buffering și cache immutable pe assets. Cookie-ul `frigate_token` (HttpOnly, `Path=/frigate`, `SameSite=Lax`, `Secure`) trece neatins: nu există `proxy_cookie_path`/`proxy_cookie_domain`. `deploy/README.md` §7 documentează topologia, de ce media nu trece prin Rust, capcana `/vod` vs `/api/vod`, gardul anti-traversal și procedura de rulare pe host.
- **Limitări:** (1) Daemon-ul Docker nu rulează, deci `docker compose up nginx` nu a fost executat; smoke-ul a rulat pe nginx 1.30.8 nativ, cu numele de servicii compose substituite (documentat mai sus). Serviciile `app` și `nginx` nu există încă în `docker-compose.yml` — vin în PBI-urile de deployment. (2) Pass-through-ul cookie-ului `frigate_token` e verificat doar static (Frigate are auth dezactivat, deci nu există un astfel de cookie de observat); pass-through-ul generic de cookie s-a observat cu `set-cookie` de la aplicație. (3) TLS/`Secure`/HSTS nu sunt acoperite — nu există certificate; `listen 443` aparține unui PBI de deployment. (4) Bugetul de performanță (CPU sub 3 stream-uri live + VOD + 10 thumbnails/s) nu a fost măsurat; cere stack-ul compose. (5) Două presupuneri din PBI s-au dovedit false pe build-ul real (Frigate 0.18.4, nu 0.18.3): segmentele sunt fMP4 `.m4s`, nu `.ts`, iar `HEAD` pe thumbnail întoarce `405` de la Frigate însuși (GET → 200) — criteriul a fost ajustat la varianta reală, nu la cea presupusă.

## Referințe

- `IMPLEMENTATION_PLAN.md` §3.2, §9, §11
- `docs/frigate-api.md` §3, §5, §8 (capcana 8: `/vod` vs `/api/vod`)
