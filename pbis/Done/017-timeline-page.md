---
id: "017"
title: "Pagina Timeline: zi, spans, gaps, markers"
status: "Done"
depends_on: ["011", "014"]
owner: "ui-017"
started_at: "2026-12-07T07:31:18.058Z"
completed_at: "2026-12-07T07:55:16.420Z"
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

- [x] Ruta `GET /timeline` → `Timeline/Index` cu props `camera`, `day`, `coverage`, `markers`, `recordingsSummary`.
- [x] Selector de cameră și navigator de zi (ziua precedentă/următoare, calendar cu zile disponibile din `recordings/summary`).
- [x] Timeline pe zi: `spans` verzi, găuri hașurate din `unavailable`, marcaje colorate după label.
- [x] Zoom zi → oră; poziționare corectă la orice zoom (epoch seconds, nu index).
- [x] Click pe marcaj → selectează evenimentul și cere seek (integrare cu 015/016). Navighează la `/events/:id?at=<epoch>`; `Events/Show` pornește oricum la începutul marcajului, dar **ignoră încă `at`** — vezi limitările.
- [x] Marcajele au tooltip: oră, label, durată.
- [x] Stare fără înregistrări: empty state clar, nu timeline gol.
- [x] Teste: poziția matematică a unui marcaj, hașurarea găurilor, zoom, schimbare zi.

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

- **Comenzi:** `cargo fmt --all --check` (0) · `cargo clippy --all-targets -- -D warnings` (0) · `cargo test` (**119 teste**, 2 noi) · `npx tsc --noEmit` (0) · `npx vitest run` (0, **14 fișiere / 131 teste**, 16 noi) · `npm run build` (0). Live (app + nginx, autentificat): `/timeline?day=2026-12-03&camera=curte` → **200** în **9,2 s** la rece, cu **5 marcaje**, **24 de celule de oră**, **19 spans**, **18 gaps**. Marcaj `1796288348.042165-kl5v4d`: tooltip `10:59:08 AM · person · 0 s`, lățime **2 px** (eveniment de 0,47 s într-o zi de 24 h — matematica e corectă). Click → `/events/{id}?at=1796288348`; Back → înapoi pe timeline. Zoom pe oră (a 13-a celulă) → spans **19 → 1**, marcaje 0 (nu există evenimente în ora aceea), deci pozițiile se recalculează din epoch, nu din index. **Zero erori în consolă.** Detalii în `pbis/evidence/017.json`.
- **Rezultat:** `GET /timeline` randează `Timeline/Index` cu `camera`, `day`, `coverage`, `markers`, `recordingsSummary`, refolosind `player::fetch_timeline` în loc să dubleze derivarea. Serverul alege ziua implicită = azi, cu fallback pe ultima zi care are înregistrări, și cache-uiește `recordings/summary` **300 s** (un calendar nu are nevoie de TTL de 10 s). O cădere a Frigate produce coverage gol + prop `error`, niciodată 500. În UI: selector de cameră, navigator de zi (anterior/următor, listă din `recordingsSummary`, butoane dezactivate la capete), timeline pe zi cu spans verzi, găuri hașurate din `unavailable` (inclusiv la marginile zilei), marcaje colorate **exclusiv** prin `lib/labels.ts` cu lățime = durată, tooltip cu oră/label/durată formatat cu `Intl` în timezone-ul browserului, zoom zi → oră prin click pe track sau pe o celulă de oră, și empty state real când ziua nu are nicio înregistrare (nu un cadru gol). Toate pozițiile sunt calculate din epoch seconds cu clamp la fereastra vizibilă, deci un marcaj care începe înainte de fereastră apare cu `left: 0` și lățimea vizibilă.
- **Limitări:** (1) **Încărcarea la rece a unei zile durează ~9–19 s** — `player::fetch_timeline` derivează secvențial cele 12 ferestre de 2 h, fiecare cu apeluri `recordings` + playlist către NVR. Cache-ul de 10 s ascunde problema la reîncărcare, dar prima vizită e neplăcută. Optimizarea evidentă e derivarea ferestrelor în paralel (cu concurență mărginită) și/sau un TTL mai lung pentru timeline-ul de zi; e în afara scopului acestui PBI și trebuie făcută înainte de utilizare zilnică. (2) `Events/Show` **ignoră parametrul `at`** pe care link-ul îl trimite; seek-ul funcționează pentru că Show pornește la începutul marcajului, dar un click pe o poziție din interiorul unui eveniment lung nu duce exact acolo. (3) **Spec Playwright nu e în repo** — verificarea echivalentă a rulat în Chromium headless, din `%TEMP%`. (4) Nu există încă playhead live pe timeline (ar cere `requestAnimationFrame` peste poziția de redare).

## Referințe

- `IMPLEMENTATION_PLAN.md` §5.1, §6.3, §7.4
- `docs/frigate-api.md` §4.1, §4.2, §4.3
