---
id: "002"
title: "Proxy nginx same-origin: HLS + WSS + cookie"
status: "To Do"
depends_on: []
owner: null
started_at: null
completed_at: null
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

- [ ] `deploy/nginx.conf` (dev) cu `map $http_upgrade $connection_upgrade`.
- [ ] `location /frigate/` → `proxy_pass http://frigate:5000/;`, `limit_except GET { deny all; }`, `proxy_http_version 1.1`, `Upgrade`/`Connection`, `proxy_buffering off`, `proxy_read_timeout 3600s`, `proxy_cache off`.
- [ ] `location = /frigate/api/go2rtc/webrtc` permite **doar** POST (WebRTC opțional, documentat ca off by default).
- [ ] `location /` → `app:8080`; `location /assets/` cu cache immutable.
- [ ] `location = /api/stream` fără buffering (poate fi stub până la 023).
- [ ] Contract cookie documentat: `frigate_token` HttpOnly, `Path=/frigate`, `SameSite=Lax`, `Secure`; nginx îl forwardează neatins.
- [ ] Smoke: `master.m3u8` 200 prin `/frigate/vod/...`; un segment `.ts` 200, inclusiv `Range`; un thumbnail 200; handshake WSS `101` pe `/frigate/live/mse/api/ws`.
- [ ] `/frigate/api/vod/.../master.m3u8` întoarce eroare (trap documentat, nu se „repară").
- [ ] POST pe `/frigate/api/events` → 403; doar GET/HEAD trec.
- [ ] Test negativ: path traversal (`/frigate/../`) nu iese din prefix.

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

- **Comenzi:** _de completat la finalizare._
- **Rezultat:** _de completat._
- **Limitări:** _de completat._

## Referințe

- `IMPLEMENTATION_PLAN.md` §3.2, §9, §11
- `docs/frigate-api.md` §3, §5, §8 (capcana 8: `/vod` vs `/api/vod`)
