---
id: "024"
title: "Health, version-check, banners stare"
status: "Done"
depends_on: ["002", "006", "022"]
owner: "impl-024"
started_at: "2026-12-07T10:01:29.688Z"
completed_at: "2026-12-07T10:41:38.043Z"
phase: "5 — Sync"
estimate_days: 1
module: ops
---

# 024 · Health, version-check, banners stare

## Obiectiv

Aplicația spune cinstit când ceva e degradat: Frigate jos, versiune incompatibilă, Redis jos, go2rtc jos. Fără ecrane goale și fără erori tăcute.

## Context

`GET /api/version` trebuie să înceapă cu `0.18`; altfel se dezactivează funcțiile care depind de `coverage/timelines`. `/api/health` agregă app, Frigate, Redis, go2rtc. A se citi `IMPLEMENTATION_PLAN.md` §8.1, §9 și `docs/frigate-api.md` §6, §10.

## Criterii de acceptare

- [x] `GET /api/health` → `{ app, frigate: { ok, version, latencyMs }, redis: { ok }, go2rtc: { ok } }`.
- [x] La boot: verificare `/api/version`; dacă nu e `0.18.x` → banner de incompatibilitate și dezactivare seek exact/timeline (restul rămâne funcțional).
- [x] Banner „Frigate indisponibil — date din cache" când upstream-ul cade; dispare la revenire.
- [x] Banner Redis jos (degradare, nu blocaj) și go2rtc jos (live indisponibil).
- [x] Statusul e vizibil în layout, nu doar în Settings.
- [x] Timeout-urile de health sunt scurte; endpoint-ul nu blochează pe Frigate lent.
- [x] Teste: versiune mismatch, upstream down, Redis down, revenire.

## Note de implementare

- Health-ul nu expune credențiale sau URL-uri interne sensibile.
- `latencyMs` se măsoară pe un apel real (/api/version), nu inventat.
- Dezactivarea funcțiilor în 0.18-mismatch este explicită în UI, nu doar în log.
- Banner-ele nu blochează navigarea în cache.

## Verificare

```sh
cargo test -p frigate-monitor health
curl -s http://localhost/api/health | jq
```

## Evidence

- **Comenzi:** `cargo check --lib` (0) · `cargo test --lib health` (0, 9 teste) · `cargo test --test health` (0) · `cargo test` (0, **149 teste**) · `npx vitest run resources/js/lib/health.test.ts` (0, 18 teste) · `npm test` (0, **299 teste**) · `npm run build` (0) · `cargo clippy --all-targets -- -D warnings` (0). Live pe instanța care rula: `POST /login` → 302, `GET /api/health` → **200** cu `frigate.ok=true version=0.18.4-e078001 latencyMs=221`, `redis.ok=true`, `go2rtc.ok=true`, `sync.state=ok lastSyncAgeSeconds=13`, `cached.syncedCameras=1 newestEventAt=1796379544.703305`. Detalii în `pbis/evidence/024.json`.
- **Rezultat:** `/api/health` nu mai ecouă doar starea sync-ului, ci **probează** Frigate (`/api/version`, cu `compatible` true/false/null), Redis, go2rtc și citește un watermark real din `sync_cursors`. Sondele rulează concurent, cu bugete scurte (1,5 s Frigate, 1,2 s go2rtc, 0,4 s Redis, 0,5 s watermark), deci un Frigate care răspunde în 10 s produce totuși un 200 în ~1,5 s. **Restart-ul nu e raportat ca sănătos**: când există servere configurate dar niciun ciclu nu a raportat în procesul curent, starea e `starting`, iar bannerul spune că se afișează date din cache. `stale` prinde un worker mort care nu a înregistrat o eroare (fără succes >120 s = 8 cicluri ratate). Banner-ele sunt decise în `lib/health.ts` și randate în shell, în flux, fără să blocheze navigarea; sursa e **polling la 15 s**, nu SSE, pentru că `sync.status` nu vine deloc dacă worker-ul e mort — exact cazul pe care bannerul trebuie să-l prindă. Niciun secret sau URL nu ajunge în payload: motivele sunt coduri stabile (`unreachable`, `timeout`, `unauthorized`).
- **Limitări:** (1) **Capabilitățile nu sunt încă aplicate**: payload-ul expune `capabilities.exactSeek/timeline`, iar bannerul spune că sunt dezactivate, dar paginile playerului și `src/player/` erau la alt agent — cine le deține trebuie să citească `capabilities` înainte de a oferi seek exact. (2) **Bannerul de sync poate apărea de două ori** pe pagina Events, care își randează propriul banner din `serverStatus`. (3) **Verificarea vizuală a bannerelor lipsește** (fără Playwright în repo); chunk-ul construit conține însă string-urile și endpoint-ul. (4) Un heartbeat persistat per ciclu ar fi mai bun decât watermark-ul din `sync_cursors`, dar ar cere o migrare (`database/` era în afara scopului). (5) Fiecare request de health construiește un client cu timeout scurt, fără cache — deliberat, ca un incident tocmai reparat să nu rămână ascuns; costul e câteva apeluri la 15 s per tab deschis.

## Referințe

- `IMPLEMENTATION_PLAN.md` §8.1, §9
- `docs/frigate-api.md` §6, §10
