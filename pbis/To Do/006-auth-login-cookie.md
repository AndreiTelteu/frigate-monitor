---
id: "006"
title: "Auth: login local + login Frigate + cookie"
status: "To Do"
depends_on: ["001", "004", "005"]
owner: null
started_at: null
completed_at: null
phase: "1 — Fundație"
estimate_days: 1.5
module: auth
---

# 006 · Auth: login local + login Frigate + cookie

## Obiectiv

Un singur login pentru utilizator: sesiune locală pentru aplicație și JWT Frigate ținut **numai** într-un cookie HttpOnly. Browserul nu vede niciodată token-ul, iar un singur cookie acoperă `/frigate/api`, `/frigate/vod` și `/frigate/live`.

## Context

Flux: `POST /login` la noi → handler Rust cheamă `POST /api/login` la Frigate → primește JWT → îl resetează ca `frigate_token` cu `Path=/frigate`, `SameSite=Lax`, `Secure`, `HttpOnly`. La `401` se reface login-ul cu credențialele criptate. A se citi `IMPLEMENTATION_PLAN.md` §3.2, §9, §15 și `docs/frigate-api.md` §1.

## Criterii de acceptare

- [ ] Login local: `users` cu hash de parolă (Argon2id sau bcrypt), sesiune HttpOnly + CSRF pe rute mutante.
- [ ] Handler `POST /login` validează credențialele locale, apoi cheamă Frigate `POST /api/login`.
- [ ] JWT setat ca `frigate_token`: `HttpOnly`, `Path=/frigate`, `SameSite=Lax`, `Secure` (configurabil pentru dev pe HTTP, documentat).
- [ ] Credențialele Frigate criptate AES-GCM cu `APP_KEY` în `frigate_servers`; niciodată în props Inertia, JSON sau loguri.
- [ ] `POST /logout` șterge sesiunea și `frigate_token` (același `Path`).
- [ ] `POST /auth/refresh` reface login-ul Frigate și resetează cookie-ul; folosit la 401.
- [ ] Rate limit login 5/min/IP (Redis); mesaje generice, fără user enumeration.
- [ ] Rutele protejate redirecționează la `/login`; pagina `Auth/Login` este Inertia.
- [ ] Teste: login ok, parolă greșită, cookie flags, rate limit, refresh, logout.

## Note de implementare

- Fallback documentat: dacă Frigate rulează fără auth (LAN), pașii Frigate se sar; restul rămâne identic.
- Un singur `frigate_server` activ în v1 (single-household), dar schema permite mai multe.
- Nu se pun credențiale în query string și nu se loghează header-ele de auth.

## Verificare

```sh
cargo test -p frigate-monitor auth
curl -i -X POST http://localhost/login -d 'email=...&password=...'
curl -i http://localhost/frigate/api/events?limit=1   # 200 doar cu cookie valid
```

## Evidence

- **Comenzi:** _de completat la finalizare._
- **Rezultat:** _de completat._
- **Limitări:** _de completat._

## Referințe

- `IMPLEMENTATION_PLAN.md` §3.2, §9, §15
- `docs/frigate-api.md` §1
