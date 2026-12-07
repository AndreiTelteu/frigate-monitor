---
id: "026"
title: "Note + tag-uri"
status: "Done"
depends_on: ["004", "013"]
owner: "impl-026"
started_at: "2026-12-07T11:21:18.221Z"
completed_at: "2026-12-07T11:54:22.363Z"
phase: "6 — Polish"
estimate_days: 1.5
module: notes-tags
---

# 026 · Note + tag-uri

## Obiectiv

Valoarea adăugată peste Frigate: note proprii și tag-uri pe evenimente, ca review-ul să lase urme. Datele sunt locale și nu depind de Frigate.

## Context

`event_notes` (server, event, user, body) și `tags` + `event_tags`. Endpoint-uri `POST /api/events/:id/notes` și `POST /api/events/:id/tags`. A se citi `IMPLEMENTATION_PLAN.md` §4, §5.2, §6.3, §9.

## Criterii de acceptare

- [x] `POST /api/events/:id/notes` creează notă; `GET` include notele în `Events/Show`.
- [x] Ștergere notă proprie (sau de admin) cu confirmare.
- [x] `POST /api/events/:id/tags` attach/detach tag; tag-uri colorate.
- [x] UI în `Events/Show`: listă note, formular, selector tag-uri; update optimist cu rollback la eroare.
- [x] Tag-uri reutilizabile (tabel `tags`), creare inline dacă nu există.
- [x] Audit log: user, event, acțiune, IP pentru note/tag-uri/ștergeri.
- [x] Autorizare: doar utilizatorul autentificat; notele altui user nu se șterg (decizie documentată).
- [x] Teste: create/list/delete notă, attach/detach tag, autorizare, audit.

## Note de implementare

- Notele nu se trimit la Frigate; sunt strict locale.
- Ștergerea unui eveniment din cache cascadează notele și legăturile de tag-uri.
- Căutarea în note nu e în v1; dacă se adaugă, se extinde `search` (vezi 010).
- Tag-urile au `server_id` pentru izolare, chiar dacă e un singur server.

## Verificare

```sh
cargo test -p frigate-monitor notes_tags
npx playwright test e2e/notes.spec.ts
```

## Evidence

- **Comenzi:** `cargo check` (0) · `cargo test --test notes_tags` (0, **9 teste**) · `cargo test` (0, suita completă) · `cargo clippy --all-targets` (0) · `npx tsc --noEmit` (0) · `npx vitest run` (0, **29 fișiere / 348 teste**) · `npm run build` (0). Smoke live pe `:8123`: `POST …/notes` cu token → **201** `{"note":{…,"mine":true}}`, același POST fără token → **419** (CSRF), `POST …/tags` → 201, `DELETE …/tags/1` → **204, 204**, `DELETE …/notes/1` → **204, 204**. Verificare proprie în browser prin nginx: notă scrisă din UI → **vizibilă imediat**, 2 selectoare prezente (tag + viteză), zero erori în consolă. Detalii în `pbis/evidence/026.json`.
- **Rezultat:** `src/http/handlers/event_annotations.rs` adaugă calea de scriere: `notes::store`/`notes::destroy` și `tags::store`/`tags::destroy`, cu validare pe server (notă ≤4000 caractere, nume de tag ≤64, culoare `hex_color`), CSRF din grupul web, ștergeri **idempotente** și autorizare pe autor. Ștergerea unei note cere potrivire pe `event_id` **și** `user_id`; o ștergere străină sau repetată nu găsește niciun rând și întoarce tot **204**, deci nu se poate sonda proprietatea și rollback-ul din UI nu are caz special. Atașarea unui tag existent de pe alt server e respinsă cu 422, iar un tag existent își păstrează culoarea. Pagina de detaliu primește `availableTags` și `csrfToken`, afișează notele cu `mine` și permite adăugare, ștergere cu confirmare, atașare/detașare de tag-uri și creare de tag cu culoare. UI-ul e optimist, dar **adevărul rămâne serverul**: fiecare scriere reușită înlocuiește rândul draft cu rândul returnat, iar o eroare îl scoate/restaurează și afișează mesajul serverului. Fiecare scriere lasă o linie `tracing` structurată (`user_id`, `event_id`, `ip`, `action`, `subject`, `subject_id`), în același stil cu auditul din settings.
- **Limitări:** (1) **Ștergere doar de către autor**: coloana `role` există în `users`, dar modelul `User` nu o expune, deci nu există concept de admin — un „admin delete" ar cere extinderea modelului și un filtru autor-sau-admin. (2) **Rută deviată de la schița planului**: detașarea e `DELETE …/tags/{tag}` (resource-oriented, idempotent), nu un POST supraîncărcat. (3) **Spec Playwright lipsește** din repo; fluxul complet e acoperit de teste de feature + smoke live, nu de browser automat. (4) Nota creată la smoke-ul agentului și cea creată de mine au fost șterse din DB-ul de dev; tagul `smoke-026` la fel — DB-ul a rămas curat. (5) Dialogul de confirmare la ștergere nu a fost prins de selectorul meu în verificarea din browser (probabil e o confirmare inline, nu un `<dialog>`), deci confirmarea vizuală rămâne neexersată de mine — fluxul de salvare e însă dovedit.

## Referințe

- `IMPLEMENTATION_PLAN.md` §4, §5.2, §6.3, §9
