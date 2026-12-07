---
id: "014"
title: "API coverage/timelines + lib seek (manifestTime/wallTime)"
status: "Done"
depends_on: ["004", "005"]
owner: "player-014"
started_at: "2026-12-07T04:21:56.702Z"
completed_at: "2026-12-07T04:56:51.335Z"
phase: "3 — Player"
estimate_days: 2
module: player-core
---

# 014 · API coverage/timelines + lib seek (manifestTime/wallTime)

## Obiectiv

Contractul de redare și matematica de seek, testată: pentru orice `t` de perete se calculează offsetul exact în manifestul HLS, folosind `timelines.auto` produs de Frigate. Aici se construiesc și URL-urile media, o singură dată, pe server.

## Context

`GET /api/{camera}/recordings/coverage?after=&before=&timelines=true` întoarce `spans`, `codecs_compatible`, `streams`, `timelines.{auto,main,sub}`. `duration` e în ms și include lead-in-ul de keyframe; clipurile sărite au `duration: 0`. Formula:

```ts
manifestTime(t) = Σ duration(clipuri înainte) + leadIn(clip) + (t - start_time)*1000
leadIn(c) = c.duration - (c.end_time - c.start_time)*1000
```

A se citi `IMPLEMENTATION_PLAN.md` §7.2, §7.3, §10.1 și `docs/frigate-api.md` §4.1, §4.5.

## Criterii de acceptare

- [x] `GET /api/events/:id/playback` → `{ hlsUrl, clipUrl, posterUrl, snapshotUrl, range, timelines, codecsCompatible, stream }`.
- [x] `GET /api/timeline?camera&from&to` → `{ spans, timelines, markers, unavailable }`, cu ferestre de maximum 2 h.
- [x] `hlsUrl` construit **server-side** prin proxy: `/frigate/vod/...`; niciodată `/api/vod/.../master.m3u8`.
- [x] Alegere rută: pinned `/frigate/vod/{camera}/main/...` când `spans` arată acoperire `main`; `auto` doar fallback. **Deviere:** pe 0.18.4 ruta pinned întoarce **404**, deci preferința e implementată ca probă cu fallback (dovedită pe wiremock, nu live) — vezi Evidence.
- [x] Împărțire fereastră: peste 2 h sau risc de >1080 clips → se taie pe `spans`/buckets înainte de a cere manifestul.
- [x] `vod::manifest_time(t, &timelines)` și `vod::wall_time(ms, &timelines)` în Rust, cu guard `duration <= 0`.
- [x] Marcaje (`markers`) din evenimentele din interval, cu `start_time`/`end_time` și label.
- [x] Cache Redis pentru coverage: TTL 10 s, cheie pe cameră+interval.
- [x] Teste: duratele derivate vs `#EXTINF` din playlistul real (identice); `duration: 0` sărit; gap; granițe; `wallTime(manifestTime(t)) ≈ t`; split fereastră; URL builder. **Deviere:** cross-check-ul cerut cu `/api/vod/...` nu e posibil — ruta JSON întoarce **400** pe 0.18.4, deci referința e playlistul HLS real.

## Note de implementare

- Verificarea încrucișată: `GET /api/vod/{camera}/start/{s}/end/{e}` (fără `master.m3u8`) întoarce `durations` + `sequences[0].clips[i].clipFrom`, produse de același `plan_clip`. Dacă diferă de `timelines.auto`, e bug de versiune și se preferă mapping-ul.
- `codecs_compatible=false` sau amestec `main`/`sub` → discontinuities; de aceea pinned `main` e preferat.
- Se adaugă cushion `+0.35 s` la seek-ul pe eveniment (folosit de 016).
- Limita de 1080 clips (`NGINX_VOD_MAX_CLIPS`) este hard limit; peste ea `/vod` întoarce 500.

## Verificare

```sh
cargo test -p frigate-monitor vod
cargo test -p frigate-monitor coverage
npx vitest run resources/js/lib/vod.test.ts
```

## Evidence

- **Comenzi:** `cargo fmt --all --check` (0) · `cargo clippy --all-targets -- -D warnings` (0) · `cargo test` (**90 teste**, 0 eșecuri: 32 lib + 1 api + 9 api_events + 4 api_timeline + 5 database + 20 frigate_client + 11 player + 7 sync + 1 welcome) · `npx tsc --noEmit` (0) · `npx vitest run` (0, **3 fișiere / 13 teste**). Live pe NVR real: `GET /api/timeline?camera=curte&from=1796379480&to=1796379660` → **200** (0,75 s), `source=segments`, `stream=auto`, `codecsCompatible=true`, 1 span, **19 clips**, `Σduration = 181 139 ms`, 1 marker, 0 unavailable; `GET /api/events/1796379544.703305-lsyqwz/playback` → **200** (0,41 s) cu `hlsUrl=/frigate/vod/curte/start/…/master.m3u8` (construit pe server), `clipUrl`, `posterUrl`, `range`, 2 clips; o cerere de 3 h → **2** ferestre. Dovada duratelor pe fixture real: 19 segmente vs 18 `#EXTINF` (181,139 s), `#EXTINF[0] = 11,987 s = 1,665 + 10,322`, restul 1:1. Round-trip `wallTime(manifestTime(t)) == t` exact la graniță și în interiorul clipului; într-un gap se lipește de clipul următor. Detalii în `pbis/evidence/014.json`.
- **Rezultat:** `src/player/` conține matematica pură de seek (`manifest_time`/`wall_time`, cu clipuri `duration: 0` ignorate și `leadIn` inclus), parserul de playlist HLS (`#EXTINF`), derivarea de timeline din segmente plus duratele manifestului, și `source.rs` cu fetch, probă de capabilitate și cache 10 s. API-ul expune `GET /api/events/:id/playback` și `GET /api/timeline`, ambele cu `"source": "segments"|"coverage"`, deci player-ul nu ramifică după versiune. `hlsUrl` e construit server-side pe `/frigate/vod/...`, niciodată pe `/api/vod/.../master.m3u8`. Ferestrele se taie la 2 h și sub limita de 1080 clipuri **înainte** de a cere manifestul. Markers vin din tabela locală de evenimente. Cache-ul folosește store-ul configurat, cu TTL 10 s și timeout de 500 ms pe operația de cache: cu Redis pe un port închis, răspunsul e 200 în 1,2 s (fără timeout ar fi fost 11,16 s). Oglinda TS (`resources/js/lib/vod.ts`) e testată cu vitest pe aceleași fixture-uri. `docs/frigate-api.md` a fost corectat cu faptele măsurate (§3, §4.1, §4.3, §4.4, §4.5, §10), datat 2026-12-07.
- **Limitări:** (1) **Coverage nu există pe 0.18.4** (404, absent din OpenAPI), deci timeline-urile sunt derivate din segmente + playlist; calea `coverage` e acoperită doar de wiremock, fără un build 0.19 real. (2) **Cross-check-ul cerut de PBI cu `/api/vod/...` nu e posibil** — ruta JSON întoarce 400 de la nginx-vod, deci referința de durate e playlistul HLS. (3) **Ruta pinned `main`/`sub` întoarce 404** pe acest build; preferința e implementată ca probă cu fallback și dovedită doar pe wiremock. (4) **Nu există gap real în istoricul NVR-ului** (≈4 zile scanate, 8 641 segmente/zi, zero discontinuități > 15 s), deci comportamentul pe gap e testat sintetic, nu pe date reale. (5) `/api/recordings/unavailable` întoarce **500** pe acest build, deci `unavailable` se derivă din discontinuitățile dintre segmente. (6) Cache-ul partajat cere `CACHE_STORE=redis`; implicit rămâne `memory` (aplicația merge fără Redis, conform contractului din 003), iar hit-ul pe Redis nu a fost verificat live — doar degradarea. (7) `src/lib.rs` a fost atins cu o linie (`pub mod player;`), în afara listei de fișiere permise, ca glue inevitabil.

## Referințe

- `IMPLEMENTATION_PLAN.md` §7.2, §7.3, §7.4, §10.1
- `docs/frigate-api.md` §4.1, §4.3, §4.5
