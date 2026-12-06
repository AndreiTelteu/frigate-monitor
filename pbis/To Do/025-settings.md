---
id: "025"
title: "Settings: server, camere, preferințe"
status: "To Do"
depends_on: ["006", "007", "022"]
owner: null
started_at: null
completed_at: null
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

- [ ] Ruta `GET /settings` → `Settings/Index` cu props `servers`, `cameras`, `syncStatus`.
- [ ] Formular server: `base_url`, `username`, `password`, `verify_tls`, `is_active`; parola este write-only (nu se citește înapoi).
- [ ] Buton „Test connection" care cheamă `/api/version` și arată rezultatul.
- [ ] Camere: enable/disable, `friendly_name`; se reflectă în filtre și live.
- [ ] Preferințe: layout live, mute, playbackRate, cameră implicită — persistate (localStorage/`makePersisted`).
- [ ] Retenție cache: 180 zile metadate, fără fișiere media; valoare afișată, editabilă în limite.
- [ ] „Sync now" declanșează un ciclu manual; status vizibil.
- [ ] Credențialele rămân criptate; niciodată în props/JSON/loguri.
- [ ] Teste: salvare + criptare, test connection, parolă nereadable, preferințe persistate.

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

- **Comenzi:** _de completat la finalizare._
- **Rezultat:** _de completat._
- **Limitări:** _de completat._

## Referințe

- `IMPLEMENTATION_PLAN.md` §4, §5.1, §6.4, §9, §15
- `docs/frigate-api.md` §6
