---
id: "017"
title: "Pagina Timeline: zi, spans, gaps, markers"
status: "To Do"
depends_on: ["011", "014"]
owner: null
started_at: null
completed_at: null
phase: "3 — Player"
estimate_days: 1.5
module: frontend-timeline
---

# 017 · Pagina Timeline: zi, spans, gaps, markers

## Obiectiv

O vedere pe zi a înregistrărilor: unde există video, unde sunt găuri și unde cad evenimentele. Este harta peste care se face review-ul multi-eveniment.

## Context

`GET /timeline?camera&from&to` întoarce `spans`, `timelines`, `markers`, `unavailable`. Marcajele sunt evenimente, colorate după label, cu lățime = durată. Găurile sunt hașurate. A se citi `IMPLEMENTATION_PLAN.md` §5.1, §7.4, §6.3.

## Criterii de acceptare

- [ ] Ruta `GET /timeline` → `Timeline/Index` cu props `camera`, `day`, `coverage`, `markers`, `recordingsSummary`.
- [ ] Selector de cameră și navigator de zi (ziua precedentă/următoare, calendar cu zile disponibile din `recordings/summary`).
- [ ] Timeline pe zi: `spans` verzi, găuri hașurate din `unavailable`, marcaje colorate după label.
- [ ] Zoom zi → oră; poziționare corectă la orice zoom (epoch seconds, nu index).
- [ ] Click pe marcaj → selectează evenimentul și cere seek (integrare cu 015/016).
- [ ] Marcajele au tooltip: oră, label, durată.
- [ ] Stare fără înregistrări: empty state clar, nu timeline gol.
- [ ] Teste: poziția matematică a unui marcaj, hașurarea găurilor, zoom, schimbare zi.

## Note de implementare

- Timpurile rămân epoch seconds; formatarea se face cu `Intl.DateTimeFormat` în timezone-ul browserului.
- Coverage se cache-uiește 10 s (014); nu se re-cere la fiecare hover.
- `requestAnimationFrame` pentru playhead (dacă e afișat aici), nu `timeupdate`.
- `recordings/summary` fără cameră dă doar zilele cu înregistrări — bun pentru calendar.

## Verificare

```sh
npx tsc --noEmit
npx vitest run resources/js/pages/Timeline
npx playwright test e2e/timeline.spec.ts
```

## Evidence

- **Comenzi:** _de completat la finalizare._
- **Rezultat:** _de completat._
- **Limitări:** _de completat._

## Referințe

- `IMPLEMENTATION_PLAN.md` §5.1, §6.3, §7.4
- `docs/frigate-api.md` §4.1, §4.2, §4.3
