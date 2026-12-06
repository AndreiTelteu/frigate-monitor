---
id: "023"
title: "SSE /api/stream + store client + fallback polling"
status: "To Do"
depends_on: ["011", "022"]
owner: null
started_at: null
completed_at: null
phase: "5 — Sync"
estimate_days: 1.5
module: sync
---

# 023 · SSE /api/stream + store client + fallback polling

## Obiectiv

Evenimentele noi și cele încheiate apar în UI fără refetch de listă. SSE este canalul principal; polling-ul rămâne fallback.

## Context

`GET /api/stream` → `text/event-stream`, produs din `tokio::sync::broadcast`. Evenimente: `event.upsert`, `event.end`, `sync.status`. Keep-alive `: ping` la 15 s. nginx fără buffering. A se citi `IMPLEMENTATION_PLAN.md` §8.2, §3.4, §5.2.

## Criterii de acceptare

- [ ] `GET /api/stream` cu `Content-Type: text/event-stream`, `Cache-Control: no-cache`, `X-Accel-Buffering: no`.
- [ ] Evenimente: `event.upsert`, `event.end`, `sync.status`, cu payload JSON identic cu modelul din API.
- [ ] Keep-alive `: ping` la 15 s.
- [ ] Client `EventSource` care actualizează store-ul local fără refetch; reconectare automată.
- [ ] Fallback `usePoll(10000)` când SSE nu e disponibil; comutare automată.
- [ ] Badge „LIVE" pe evenimentele în curs + refresh thumbnail periodic.
- [ ] Redis pub/sub doar dacă rulează >1 instanță; altfel broadcast local.
- [ ] Teste: forma evenimentelor, reconectare, fallback polling, update fără refetch.

## Note de implementare

- SSE-ul aplicației este `/api/stream`, nu `/frigate/live/` (care e go2rtc).
- `proxy_buffering off` și timeout lung sunt deja în config-ul nginx din 002.
- Nu se ține o conexiune SSE per componentă; una per tab, distribuită prin store.
- Evenimentele duplicate sunt inofensive (upsert în store după `id`).

## Verificare

```sh
cargo test -p frigate-monitor sse
curl -N -H 'Accept: text/event-stream' http://localhost/api/stream
npx vitest run resources/js/lib/events-store.test.ts
```

## Evidence

- **Comenzi:** _de completat la finalizare._
- **Rezultat:** _de completat._
- **Limitări:** _de completat._

## Referințe

- `IMPLEMENTATION_PLAN.md` §8.2, §3.4, §5.2
- `docs/frigate-api.md` §7
