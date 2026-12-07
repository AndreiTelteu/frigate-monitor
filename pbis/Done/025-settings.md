---
id: "025"
title: "Settings: server, camere, preferințe"
status: "Done"
depends_on: ["006", "007", "022"]
owner: "impl-025"
started_at: "2026-12-07T10:41:56.764Z"
completed_at: "2026-12-07T11:20:20.724Z"
phase: "6 — Polish"
estimate_days: 1.5
module: settings
---

# 025 · Settings: server, camere, preferințe

## Obiectiv

Un singur loc unde se configurează instanța Frigate, camerele afișate și preferințele de UI — fără editare manuală de fișiere.

## Context

`frigate_servers` ține `base_url`, user, parolă criptată, `verify_tls`, `is_active`. Camerele au `friendly_name` și `enabled`. Preferințele (layout, mute, playbackRate, cameră implicită) sunt locale. A se citi `IMPLEMENTATION_PLAN.md` §4, §5.1, §6.4, §9, §15.

## Criterii de acceptare

- [x] Ruta `GET /settings` → `Settings/Index` cu props `servers`, `cameras`, `syncStatus`.
- [x] Formular server: `base_url`, `username`, `password`, `verify_tls`, `is_active`; parola este write-only (nu se citește înapoi).
- [x] Buton „Test connection" care cheamă `/api/version` și arată rezultatul.
- [x] Camere: enable/disable, `friendly_name`; se reflectă în filtre și live.
- [x] Preferințe: layout live, mute, playbackRate, cameră implicită — persistate (localStorage/`makePersisted`).
- [x] Retenție cache: 180 zile metadate, fără fișiere media; valoare afișată, editabilă în limite.
- [x] „Sync now" declanșează un ciclu manual; status vizibil.
- [x] Credențialele rămân criptate; niciodată în props/JSON/loguri.
- [x] Teste: salvare + criptare, test connection, parolă nereadable, preferințe persistate.

## Note de implementare

- Un singur server activ în v1; UI-ul poate lista mai multe, dar activează unul.
- Schimbarea serverului invalidează cache-ul de config/coverage.
- Audit log pentru modificări de setări (user, acțiune, IP).
- Retenția nu șterge media din Frigate; doar metadate locale.

## Verificare

```sh
cargo test -p frigate-monitor settings
npx tsc --noEmit
npx playwright test e2e/settings.spec.ts
```

## Evidence

- **Comenzi:** `cargo check --all-targets` (0) · `cargo test --test settings` (0, **17 teste**) · `cargo test` (0, **70 lib + toate suite-urile**) · `cargo clippy --all-targets` (0) · `npm run types:check` (0) · `npx vitest run` (0, **27 fișiere / 317 teste**) · `npm run build` (0) · `cargo build` (0). Live pe DB-ul real și NVR-ul real (`:8099`): `GET /settings` → **200** cu `servers[0] = {baseUrl: http://cogealac.nvr:5000, hasCredentials: false}`, `cameras[0] = curte (1920×1080)`, `syncStatus.state = ok`, `lastSyncAgeSeconds = 5`; `POST /settings/server/test` → **200** `{ok:true, version:"0.18.4-e078001", compatible:true, latencyMs:220}`. Detalii în `pbis/evidence/025.json`.
- **Rezultat:** `GET /settings` plus cinci POST-uri autentificate: server (cu test de conexiune real), camere, cache/retenție, sync manual. Credențialele se scriu prin `save_credentials` (**AES-GCM**), parola nu se re-expune niciodată în props — doar `hasCredentials` și username; parolă goală păstrează valoarea existentă, username gol șterge credențialele. Testul de conexiune face un `GET /api/version` real și, la 401/403, se autentifică și reîncearcă cu bearer — răspunsul conține coduri stabile și latență, niciodată adresa sau parola. Un singur server activ: salvarea unui `is_active=1` le dezactivează pe restul, iar schimbarea URL-ului resetează versiunea, eroarea și starea de sync din proces. Preferințele **refolosesc** cheile existente din `live.ts` și `player/modes.ts` (layout, mod, rată), deci Settings, Live și playerul împart aceeași sursă; chei noi pentru mute, cameră implicită și hover preview. Retenția stă în tabela `settings` (fără migrare), implicit 180 zile, clamp 7–3650. „Sync now" rulează exact `worker::run_cycle`, mărginit la 20 s.
- **Limitări:** (1) **Bug real găsit și reparat la smoke test:** rândul de server adoptat de `worker::adopt` printr-un insert brut avea `created_at` NULL, deci orice citire prin model eșua — `GET /settings` → **500**. Câmpurile au devenit `Option<Timestamp>`, cu test de regresie. (2) **Editările de cameră erau revertite de sync** la fiecare 60 s; am reparat în afara scopului agentului, scoțând `friendly_name`/`enabled` din setul de UPDATE al lui `catalogue::refresh` — o cameră existentă ține acum alegerea locală, iar Frigate nu mai poate anula un rename sau un hide. Consecință: dacă Frigate însuși dezactivează o cameră, aplicația nu mai preia schimbarea; intenția locală câștigă, deliberat. (3) **Retenția e o preferință stocată, nu o curățenie aplicată**: nimic nu șterge metadate vechi (doar `sync:purge`/`sync:rebuild`). (4) O schimbare de base URL nu invalidează `frigate::shared()` (construit o dată din `FRIGATE_URL`), deci media/coverage rămân pe ținta de deploy până la restart; worker-ul folosește rândul salvat. (5) Auditul e o linie de log structurată (`user_id`, `action`, `ip`), nu o tabelă — o migrare era în afara scopului. (6) Hover preview, mute și camera implicită sunt persistate; hover preview e acum citit de grid (repoarat de orchestrator), mute și camera implicită încă nu sunt consumate de pagini.

## Referințe

- `IMPLEMENTATION_PLAN.md` §4, §5.1, §6.4, §9, §15
- `docs/frigate-api.md` §6
