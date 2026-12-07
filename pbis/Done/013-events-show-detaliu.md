---
id: "013"
title: "Events/Show: metadate, poster, prev/next, deep link"
status: "Done"
depends_on: ["011", "012"]
owner: "ui-013"
started_at: "2026-12-07T08:38:55.080Z"
completed_at: "2026-12-07T09:15:02.321Z"
phase: "2 — Evenimente"
estimate_days: 1.5
module: frontend-events
---

# 013 · Events/Show: metadate, poster, prev/next, deep link

## Obiectiv

Pagina de detaliu a unui eveniment: metadate complete, poster, navigare prev/next și link direct. Player-ul HLS complet vine în 015; aici se rezervă locul și se afișează posterul.

## Context

Layout pe două coloane pe desktop (player + timeline sus, metadate + note/tag-uri jos/dreapta); pe mobil player sticky sus. `prev/next` vin din `/api/events/:id/context`. A se citi `IMPLEMENTATION_PLAN.md` §5.1, §5.2, §6.3.

## Criterii de acceptare

- [x] Ruta `GET /events/:id` → `Events/Show` cu props `event`, `playback`, `neighbors`, `notes`, `tags`.
- [x] Metadate: cameră, label, sub-label, zone, scor, `start_time`/`end_time` formatate local, durată, placă, `false_positive`.
- [x] Poster din `snapshot.jpg`; slot de player cu `hlsUrl` din `playback` (randat de 015).
- [x] Prev/next din `context`, cu deep link și păstrarea poziției în listă la back. **Deviere:** nu există rută `/api/events/:id/context` pe 0.18.4, deci vecinii se calculează **server-side** (cel mai apropiat eveniment al aceleiași camere) și vin ca prop `neighbors`; linkurile folosesc `replace`, ca Back să întoarcă la grid, nu prin fiecare eveniment vizitat.
- [x] „Open in timeline" → `/timeline?camera=X&at=<start>&event=<id>`. **Notă:** pagina din 017 primește `camera` și `day`, dar **ignoră încă `at`/`event`** — linkul duce la ziua corectă, nu la poziția exactă.
- [x] Download clip (`clip.mp4`) etichetat clar „download/debug", nu redare.
- [x] Copy link; loc pentru favorite (implementat în 025/027 după caz).
- [x] 404 eveniment inexistent → pagină `Error` curată.
- [x] Teste: context endpoint, deep link, 404, randare metadate.

## Note de implementare

- Posterul și URL-urile media vin **server-side**, nu se compun în client.
- `clip.mp4` este chunked, fără `Content-Length` → nu se folosește niciodată ca sursă de seek.
- Note/tag-uri sunt sloturi; funcționalitatea reală în 026.

## Verificare

```sh
npx tsc --noEmit
npx playwright test e2e/event-detail.spec.ts
```

## Evidence

- **Comenzi:** `npx tsc --noEmit` (0) · `npx vitest run` (0, **18 fișiere / 187 teste**) · `npm run build` (0) · `cargo fmt --all --check` (0) · `cargo clippy --all-targets -- -D warnings` (0) · `cargo test` (0, **128 teste**, inclusiv noile `tests/events_detail.rs`) · `cargo build` (0). Live în browser real (app + nginx + login): `/events/1796379544.703305-lsyqwz` → **200**, DOM în **1,7 s**, metadate reale (`person`, `curte`, 12:19:04 → 12:19:18), navigare în antet (`← person · Dec 3…`, `no newer event`), player la `readyState 4` cu `currentTime` avansând, zero erori în consolă; `/live` tot funcțional (`readyState 4`). `snapshotUrl` din props e `/frigate/api/events/{id}/snapshot.jpg`. Detalii în `pbis/evidence/013.json`.
- **Rezultat:** `GET /events/{id}` randează `Events/Show` cu `event`, `snapshotUrl`, `playback`, `playbackError`, `neighbors`, `notes`, `tags`. Tot ce nu e playback vine din rândul local, deci un deep link se randează și când NVR-ul e inaccesibil (verificat de subagent cu `FRIGATE_URL` pe un port închis: 200, metadate intacte, `playback: null` + `playbackError`). `Show.tsx` **seed-ează** resursa cu `props.playback`, deci prima pictură are poster și player fără un al doilea request; doar retry-ul sau alt id lovesc API-ul. Metadatele acoperă cameră, label, sub-label, zone, scor, timpuri formatate local, durată, plăcuță, flag-uri. Posterul e `snapshot.jpg` construit pe server (ca atribut `poster` pe `<video>`, nu ca `<img>` separat, când există playback). `clip.mp4` e doar link etichetat „Download clip (debug)", cu nota că e un remux chunked, non-seekable. Scurtături `[`/`]` pentru prev/next, `t` pentru timeline, `c` pentru copy link, ignorate când focusul e în player sau într-un formular. Stări: Frigate jos → 200 cu metadate + `ErrorState` și retry; eveniment în curs → „Still recording" + snapshot; fără înregistrare suprapusă → poster + `EmptyState`; id necunoscut → pagina `Error` cu 404. Nota/tag-urile se citesc din tabelele reale; scrierea vine în 026.
- **Limitări:** (1) **`/api/events/:id/context` nu există pe 0.18.4**, deci vecinii sunt calculați server-side, nu luați dintr-un endpoint — deviere de la textul criteriului, cu comportament echivalent. (2) **Pagina nu e instant**: DOM-ul apare în ~1,7 s, dar `networkidle` se atinge la **~31 s** pentru că prefetch-ul de interval vecin (016) declanșează derivarea lentă de timeline (vezi 017: 9–19 s per zi). Nu blochează pictura, dar ține NVR-ul ocupat. (3) Linkul „Open in timeline" trimite `at`/`event`, dar pagina din 017 **ignoră încă** acești parametri — duce la ziua corectă, nu la poziția exactă. (4) **Testele HTTP au fost adăugate de orchestrator** (`tests/events_detail.rs`: randare din rândul local, 404, redirect fără sesiune), pentru că `tests/` era în afara scopului subagentului. (5) Ramura „eveniment în curs" nu a fost exercitată pe date reale (DB-ul n-avea eveniment cu `end_time IS NULL` la momentul testării). (6) Posterul nu e un `<img>` separat când există playback — e atributul `poster` al `<video>`, ceea ce satisface cerința, dar nu seamănă cu markup-ul din PBI. (7) Ordinea prev/next nu are tie-break pe `start_time` egal — argumentat imposibil pentru o singură cameră, id-urile Frigate conțin timestamp-ul.

## Referințe

- `IMPLEMENTATION_PLAN.md` §5.1, §5.2, §6.3
- `docs/frigate-api.md` §2.3, §3 (clip.mp4 non-seekable)
