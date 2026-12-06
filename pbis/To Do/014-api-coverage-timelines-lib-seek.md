---
id: "014"
title: "API coverage/timelines + lib seek (manifestTime/wallTime)"
status: "To Do"
depends_on: ["004", "005"]
owner: null
started_at: null
completed_at: null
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

- [ ] `GET /api/events/:id/playback` → `{ hlsUrl, clipUrl, posterUrl, snapshotUrl, range, timelines, codecsCompatible, stream }`.
- [ ] `GET /api/timeline?camera&from&to` → `{ spans, timelines, markers, unavailable }`, cu ferestre de maximum 2 h.
- [ ] `hlsUrl` construit **server-side** prin proxy: `/frigate/vod/...`; niciodată `/api/vod/.../master.m3u8`.
- [ ] Alegere rută: pinned `/frigate/vod/{camera}/main/...` când `spans` arată acoperire `main`; `auto` doar fallback.
- [ ] Împărțire fereastră: peste 2 h sau risc de >1080 clips → se taie pe `spans`/buckets înainte de a cere manifestul.
- [ ] `vod::manifest_time(t, &timelines)` și `vod::wall_time(ms, &timelines)` în Rust, cu guard `duration <= 0`.
- [ ] Marcaje (`markers`) din evenimentele din interval, cu `start_time`/`end_time` și label.
- [ ] Cache Redis pentru coverage: TTL 10 s, cheie pe cameră+interval.
- [ ] Teste: fixture `timelines.auto` vs `durations` din `/api/vod/...` (trebuie identice); `duration: 0` sărit; gap; granițe; `wallTime(manifestTime(t)) ≈ t`; split fereastră; URL builder.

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

- **Comenzi:** _de completat la finalizare._
- **Rezultat:** _de completat._
- **Limitări:** _de completat._

## Referințe

- `IMPLEMENTATION_PLAN.md` §7.2, §7.3, §7.4, §10.1
- `docs/frigate-api.md` §4.1, §4.3, §4.5
