---
id: "006"
title: "Auth: login local + login Frigate + cookie"
status: "Done"
depends_on: ["001", "004", "005"]
owner: "auth-006"
started_at: "2026-12-07T06:57:35.360Z"
completed_at: "2026-12-07T07:30:03.906Z"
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

- [x] Login local: `users` cu hash de parolă (Argon2id sau bcrypt), sesiune HttpOnly + CSRF pe rute mutante.
- [x] Handler `POST /login` validează credențialele locale, apoi cheamă Frigate `POST /api/login`.
- [x] JWT setat ca `frigate_token`: `HttpOnly`, `Path=/frigate`, `SameSite=Lax`, `Secure` (configurabil prin `FRIGATE_COOKIE_SECURE`, altfel derivat din `APP_URL`). **Verificat în teste** (wiremock, valoarea e JWT-ul verbatim), nu live — nu există credențiale Frigate salvate, deci pasul Frigate e sărit.
- [x] Credențialele Frigate criptate AES-256-GCM cu `APP_KEY` în `frigate_servers`; niciodată în props Inertia, JSON sau loguri (`#[serde(skip)]`, fără `Debug`/`Serialize`). **Limitare:** nu există încă UI/comandă care să le scrie — `save_credentials()` e API-ul, dar nimeni nu îl cheamă până la un PBI de settings.
- [x] `POST /logout` șterge sesiunea și `frigate_token` (același `Path`).
- [x] `POST /auth/refresh` reface login-ul Frigate și resetează cookie-ul; folosit la 401.
- [x] Rate limit login 5/min/IP: **Redis primar**, cu fallback pe cache-ul de proces dacă Redis e jos (nu fail-open), și mesaje generice, fără user enumeration. Verificat live: `302,302,302,302,429,429`.
- [x] Rutele protejate redirecționează la `/login`; pagina `Auth/Login` este Inertia.
- [x] Teste: login ok, parolă greșită, cookie flags, rate limit, refresh, logout.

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

- **Comenzi:** `cargo fmt --all --check` (0) · `cargo clippy --all-targets -- -D warnings` (0) · `cargo test` (**117 teste**, din care 11 auth) · `npx tsc --noEmit` (0) · `npm run build` (0). HTTP real (server pe `:8096`, oprit după): vizitator `GET /events` → **302** `Location: /login`; `GET /login` → 200; login corect → **302 `/events`**, iar `/events` ca utilizator → **200** cu 9 carduri; parola greșită → rămâne pe `/login` cu mesaj de eroare; 6 încercări greșite → `302,302,302,302,**429,429**`; `POST /logout` fără token CSRF → **419** (CSRF e activ). Cookie de sesiune observat în browser: `frigate_monitor_session` HttpOnly, `SameSite=Lax`, fără `Secure` pe HTTP. Cu Redis pe un port închis: login corect tot **302 /events**, a 6-a încercare greșită tot **429**, cu warning-ul `login rate limiting fell back to the in-memory cache`. Detalii în `pbis/evidence/006.json`.
- **Rezultat:** `src/auth/` conține criptarea AES-256-GCM a credențialelor (encrypter dedicat, `Cipher::Aes256Gcm`, aceeași `APP_KEY`; blob `v1:` în `password_enc bytea`, `#[serde(skip)]`, fără `Debug`/`Serialize`), proba `auth.enabled` de la Frigate și `POST /api/login` cu extragerea JWT, limiter-ul de login și handler-ele `show_login`/`login`/`logout`/`refresh`. Hash-ul e **bcrypt** (cost 12), pentru că laravel-rust 0.1.6 nu oferă altceva — `Auth::attempt` regenerează sesiunea, rehash-uiește la schimbarea costului și folosește `check_login` pentru timp constant pe utilizator inexistent. Detectarea „Frigate fără auth" se face pe `GET /api/config` → `auth.enabled`, plus 404/405 sau 200 fără JWT la `/api/login`; dacă Frigate e unreachable și există credențiale, se încearcă login-ul. Sesiunea locală se stabilește **prima**, deci o cădere a Frigate doar înseamnă lipsa cookie-ului, nu login eșuat. Rutele aplicației sunt într-un grup `Authenticate`; `POST /logout` șterge sesiunea și `frigate_token` cu același `Path`. `src/app.rs` a primit o linie necesară: `EncryptCookies::except(["frigate_token"])`, altfel framework-ul ar cripta valoarea cookie-ului și nginx ar trimite text cifrat către Frigate.
- **Limitări:** (1) **Nu s-a putut verifica un `POST /api/login` reușit pe NVR-ul real** — nu există credențiale de viewer valide; proba live întoarce 401, iar `/api/config` confirmă `auth.enabled: true`. Calea e acoperită cu wiremock. (2) **Nimic nu scrie încă credențiale Frigate** — `save_credentials()` există, dar niciun UI/comandă nu îl cheamă; până atunci login-ul sare pasul Frigate (fallback-ul documentat pentru LAN). (3) `Secure` pe cookie nu e exercitat live (dev rulează pe HTTP); ramura e verificată prin cod și prin regula derivată din `APP_URL`. (4) `laravel db:seed` a creat în DB-ul de dev utilizatorul `test@example.com` / `password` — e stare locală, nu se commit-ează, dar **un deployment real nu trebuie să ruleze seeder-ul implicit**. (5) Verificarea `auth.enabled` se face pe fiecare login, nu e cache-uită — un request în plus, acceptabil la frecvența asta.

## Referințe

- `IMPLEMENTATION_PLAN.md` §3.2, §9, §15
- `docs/frigate-api.md` §1
