---
id: "024"
title: "Health, version-check, banners stare"
status: "To Do"
depends_on: ["002", "006", "022"]
owner: null
started_at: null
completed_at: null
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

- [ ] `GET /api/health` → `{ app, frigate: { ok, version, latencyMs }, redis: { ok }, go2rtc: { ok } }`.
- [ ] La boot: verificare `/api/version`; dacă nu e `0.18.x` → banner de incompatibilitate și dezactivare seek exact/timeline (restul rămâne funcțional).
- [ ] Banner „Frigate indisponibil — date din cache" când upstream-ul cade; dispare la revenire.
- [ ] Banner Redis jos (degradare, nu blocaj) și go2rtc jos (live indisponibil).
- [ ] Statusul e vizibil în layout, nu doar în Settings.
- [ ] Timeout-urile de health sunt scurte; endpoint-ul nu blochează pe Frigate lent.
- [ ] Teste: versiune mismatch, upstream down, Redis down, revenire.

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

- **Comenzi:** _de completat la finalizare._
- **Rezultat:** _de completat._
- **Limitări:** _de completat._

## Referințe

- `IMPLEMENTATION_PLAN.md` §8.1, §9
- `docs/frigate-api.md` §6, §10
