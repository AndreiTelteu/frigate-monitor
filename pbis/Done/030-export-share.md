---
id: "030"
title: "Export + share link"
status: "Done"
depends_on: ["013", "015"]
owner: "impl-030"
started_at: "2026-12-07T10:41:57.104Z"
completed_at: "2026-12-07T11:20:32.798Z"
phase: "6 — Polish"
estimate_days: 0.5
module: frontend-events
---

# 030 · Export + share link

## Obiectiv

Ieșirea din aplicație: descărcare clip, export JSON al metadatelor și link direct către un eveniment sau o poziție din timeline.

## Context

`clip.mp4` este chunked, fără `Content-Length` → **nu e seekable**, doar download/debug. Share-ul folosește deep link-uri deja existente. A se citi `IMPLEMENTATION_PLAN.md` §6.3, §7.1 și `docs/frigate-api.md` §3.

## Criterii de acceptare

- [x] Download clip prin `/frigate/api/events/{id}/clip.mp4?padding=3`, cu nume de fișier clar (`<camera>_<timestamp>.mp4`).
- [x] Export JSON cu metadatele evenimentului (inclusiv note/tag-uri, dacă există).
- [x] Share link: copiere URL cu poziția curentă (`?at=<epoch>&event=<id>`), funcțional la deschidere.
- [x] UI marchează explicit că `clip.mp4` este pentru download, nu pentru redare/seek.
- [x] Teste: `Content-Type` la export, URL round-trip, nume fișier sigur (fără path traversal).

## Note de implementare

- Exportul JSON nu include credențiale sau URL-uri interne semnificative.
- Share link-ul nu expune token-ul; cookie-ul rămâne necesar.
- Nu se adaugă export video transcodat în v1.

## Verificare

```sh
npx playwright test e2e/export-share.spec.ts
curl -sI http://localhost/frigate/api/events/<id>/clip.mp4
```

## Evidence

- **Comenzi:** `cargo fmt --check` (0) · `cargo check --all-targets` (0) · `cargo test --test export` (0, 4 teste) · `cargo test --test events_detail` (0) · `cargo clippy --all-targets` (0) · `npm run types:check` (0) · `npx vitest run` (0, **27 fișiere / 317 teste**) · live pe app `:8097` + nginx `:8098` (oprite după): login `302 /events`; `GET /api/events/{id}/export` → **200**, `content-type: application/json`, `content-disposition: attachment; filename="curte_1796379544.json"`, `cache-control: private, no-store`; export ca vizitator → **302 `/login`**; pagina de detaliu cu `?at=1796379547&event=<id>` → **200**; `HEAD /frigate/api/events/{id}/clip.mp4?padding=3` prin nginx → **200**, `video/mp4`, **fără `Content-Length`**. Detalii în `pbis/evidence/030.json`.
- **Rezultat:** Exportul e un **document JSON versionat** (`schemaVersion`), descărcat cu `Content-Disposition: attachment`, construit **doar din date locale**: metadatele evenimentului, notele, tag-urile și un link relativ către eveniment. Exclude deliberat `server_id`, URL-urile de bază, căile HLS/proxy, URL-ul de clip, host-urile și tokenii — dar păstrează `data`-ul Frigate per detecție (plăcuțe, scoruri), care e metadată de eveniment, nu infrastructură. Numele de fișier e igienizat **pe ambele laturi** (Rust pentru `Content-Disposition`, TS pentru numele de descărcare): doar `[A-Za-z0-9_-]`, plafonat, cu fallback, verificat cu `../evil/..\cam`. Share-ul e conștient de poziție (`?at=<epoch>&event=<id>`) dar **nu poartă credențiale**: `at` e consumat o singură dată ca `startPosition` inițial, deci Prev/Next sau o comutare de interval nu te mai trag înapoi. Sesiunea aplicației rămâne necesară, dar nu e nevoie de cont sau token Frigate, pentru că media rămâne în spatele proxy-ului. `clip.mp4` rămâne ruta corectă, cu nume de descărcare `<camera>_<epoch>.mp4` și text explicit că e un remux chunked, pentru salvare, nu pentru seek.
- **Limitări:** (1) **Spec Playwright nu există în repo**; fluxul real (copy link la poziție → tab nou pornește acolo, download cu numele corect, imposibil de dat seek în fișier) e verificat doar prin teste unitare + HTTP, nu prin browser automat. (2) **`EventGrid.tsx` a rămas neatins**: cardurile sunt deja ancore, deci un link/buton înăuntru ar fi markup invalid; acțiunile stau pe pagina de detaliu, unde există și poziția. (3) Clipul a fost verificat cu `HEAD`, nu cu `GET` — un `GET` ar declanșa un remux ffmpeg complet, inutil pentru a demonstra antetul. (4) Exportul include `data`-ul brut Frigate: dacă cineva distribuie fișierul, plăcuțele și scorurile pleacă împreună cu el — intenționat, dar merită știut.

## Referințe

- `IMPLEMENTATION_PLAN.md` §6.3, §7.1
- `docs/frigate-api.md` §3
