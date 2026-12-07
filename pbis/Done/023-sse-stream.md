---
id: "023"
title: "SSE /api/stream + store client + fallback polling"
status: "Done"
depends_on: ["011", "022"]
owner: "ui-023"
started_at: "2026-12-07T09:16:38.741Z"
completed_at: "2026-12-07T10:01:04.511Z"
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

- [x] `GET /api/stream` cu `Content-Type: text/event-stream`, `Cache-Control: no-cache`, `X-Accel-Buffering: no`.
- [x] Evenimente: `event.upsert`, `event.end`, `sync.status`, cu payload JSON identic cu modelul din API.
- [x] Keep-alive la 15 s. **Deviere de text:** `KeepAlive` din framework trimite un comentariu `:` gol, nu literal `: ping`; intervalul și efectul sunt identice, iar builder-ul expune doar intervalul.
- [x] Client `EventSource` care actualizează store-ul local fără refetch; reconectare automată.
- [x] Fallback `usePoll(10000)` când SSE nu e disponibil; comutare automată.
- [x] Badge „LIVE" pe evenimentele în curs + refresh thumbnail periodic. Leagă `isLiveEvent`/`liveThumbnailUrl(id, tick)` în grid (scris de orchestrator, după ce PBI-ul a livrat primitivele), cu test pe sursă falsă.
- [x] Redis pub/sub doar dacă rulează >1 instanță; altfel broadcast local.
- [x] Teste: forma evenimentelor, reconectare, fallback polling, update fără refetch.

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

- **Comenzi:** `npx tsc --noEmit` (0) · `npx vitest run` (0, **22 fișiere / 251 teste**) · `npm run build` (0) · `cargo fmt --all --check` (0) · `cargo clippy --all-targets -- -D warnings` (0) · `cargo test --test sse_stream` (0, 4 teste) · `cargo test` (0, **132 teste**). Browser real prin nginx: `GET /api/stream` → frame-uri **`event.end`** (rândul real `1796379544.703305-lsyqwz`) și **`sync.status`** primite în ~20 s, zero erori în consolă; `/api/stream-not-there` → clientul trece pe `polling` după două eșecuri și reîncearcă. Detalii în `pbis/evidence/023.json`.
- **Rezultat:** `GET /api/stream` (în grupul autentificat, lângă celelalte `/api/*`) întoarce `text/event-stream` cu `cache-control: no-cache` și `X-Accel-Buffering: no`, prin `EventStream::channel` peste un `broadcast` de proces (`event.upsert`, `event.end`, `sync.status`). **Publisherul e calea de scriere**: `sync/store.rs` anunță după ce tranzacția commit-ează, deci o scriere rulată înapoi nu poate ajunge în browser. Payload-ul e construit explicit, nu prin serializarea `frigate::Event` (care are `data: null` și câmpuri extra) — un test citește rândurile înapoi prin feed și compară cu `EventItem`. Pe client, `events-store.ts` parsează cadrele strict, face merge fără refetch, se reconectează automat și cade pe polling la 10 s dacă SSE nu e disponibil, apoi revine la SSE. Filtrele se aplică la merge, nu în conexiune, ca o conexiune partajată pe tab să rămână fără politică. Grila montează store-ul o dată pe pagină, inserează evenimentele noi în ordinea sortării curente, actualizează în loc rândurile existente (ca `event.end` să nu miște rândul sub cursor) și afișează badge-ul **LIVE** cu thumbnail reîmprospătat prin `liveThumbnailUrl`. Un `EventSource` per tab, refcounted, dovedit prin test.
- **Limitări:** (1) **Keep-alive-ul e `:` gol, nu `: ping`** — framework-ul expune doar intervalul. (2) **Broadcast doar local**: fără Redis pub/sub, deci două instanțe nu împart stream-ul; pentru o casă e suficient, iar `sync:run` dintr-un CLI separat publică în alt proces (aceeași limitare ca `/api/health`). (3) Feature-ul `sync` al `tokio` e activat tranzitiv, nu explicit în `Cargo.toml`. (4) Stream-ul nu poartă `server_id`, deci cu mai multe servere Frigate ar anunța rânduri care nu sunt în feed-ul serverului activ; v1 are unul. (5) Fallback-ul pe polling a fost verificat că **nu** se activează când SSE e sănătos, dar `router.reload`-ul lui nu a fost exercitat end-to-end în browser. (6) Badge-ul LIVE nu a putut fi văzut pe date reale — în DB nu exista niciun eveniment în curs la momentul testării; e acoperit de testul cu sursă falsă.

## Referințe

- `IMPLEMENTATION_PLAN.md` §8.2, §3.4, §5.2
- `docs/frigate-api.md` §7
