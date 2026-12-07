---
id: "008"
title: "CI: fmt, clippy, tsc, vitest, teste"
status: "Done"
depends_on: ["001", "003"]
owner: "ci-008"
started_at: "2026-12-07T02:59:15.343Z"
completed_at: "2026-12-07T03:13:49.277Z"
phase: "1 — Fundație"
estimate_days: 0.5
module: ci
---

# 008 · CI: fmt, clippy, tsc, vitest, teste

## Obiectiv

Gate-uri automate care prind regresiile înainte de review: formatare, lint Rust, typecheck TS, teste unitare și build de producție.

## Context

Fiecare PBI are secțiunea `Verificare`; CI-ul trebuie să ruleze aceleași comenzi. Testele de DB au nevoie de Postgres/Redis ca servicii. A se citi `IMPLEMENTATION_PLAN.md` §10, §11.

## Criterii de acceptare

- [x] Workflow CI (GitHub Actions sau echivalent) declanșat pe push/PR.
- [x] Pași: `cargo fmt --check`, `cargo clippy -- -D warnings`, `cargo test`, `npm ci`, `npx tsc --noEmit`, `npx vitest run`, `npm run build`.
- [x] Servicii Postgres 16 + Redis 7 în job-ul de teste Rust; migrări rulate înainte de teste.
- [x] Cache pentru `~/.cargo` și `node_modules` (cheie pe lockfile).
- [x] Fail pe warnings, nu doar pe erori.
- [x] Documentat în `deploy/README.md` cum se rulează local aceleași gate-uri.
- [x] Toate gate-urile trec local, cu exact env-ul din workflow. **Deviere:** „primul run verde pe branch-ul de integrare" nu poate fi bifat — repo-ul nu are remote, deci GitHub Actions nu poate fi declanșat; vezi Evidence.

## Note de implementare

- Nu se inventează validator extern; se folosesc comenzile reale ale proiectului.
- Dacă un test e flaky din cauza rețelei, se mock-uiește (wiremock), nu se sare.
- Secretele (DB password) sunt valori de CI, nu commit-uite.

## Verificare

```sh
cargo fmt --check
cargo clippy -- -D warnings
cargo test
npx tsc --noEmit
npx vitest run
npm run build
```

## Evidence

- **Comenzi:** `cargo fmt --all --check` (0) · `cargo clippy --all-targets -- -D warnings` (0, și cu `RUSTFLAGS=-D warnings`) · `cargo run --quiet -- migrate` pe DB proaspăt, fără `.env`, cu `APP_ENV=testing` (0, 12 migrări) · `cargo test` (0, 33 teste în 6 binare) · `npm ci` (0) · `npm run types:check` (0) · `npx vitest run` (0, 6 teste) · `npm run build` (0). YAML validat real: PyYAML `safe_load` (0), loader strict care respinge chei duplicate (0) și schema oficială SchemaStore pentru workflow-uri (`jsonschema` Draft7 → **0 erori**). Detalii în `pbis/evidence/008.json`.
- **Rezultat:** `.github/workflows/ci.yml` are două job-uri: **Rust** (checkout → toolchain → cache → `fmt --all --check` → `clippy --all-targets -D warnings` → `migrate` → `test`) și **Frontend** (`npm ci` → `types:check` → `vitest run` → `build`), pe push și PR, cu anularea run-urilor PR depășite. Servicii `postgres:16-alpine` și `redis:7-alpine` cu healthcheck-uri; migrările rulează **înainte** de teste, iar `DATABASE_URL` folosește superuserul `postgres` (are `CREATEDB`, necesar bazelor efemere ale harness-ului). Cache pentru `~/.cargo`, pentru artefactele mutare de `build-dir` (`~/.cargo/build/laravel-rust`) și pentru npm (cheie pe lockfile). `deploy/README.md` §8 documentează aceleași comenzi local, cu calea absolută a `cargo` pe această mașină.
- **Limitări:** (1) **Niciun run real de Actions** — repo-ul nu are remote, deci nu pot verifica un run verde, cache save/restore, comportamentul healthcheck-urilor de serviciu sau compilarea link pe Linux; override-urile de toolchain/target sunt verificate doar ca „env-ul are efect". (2) Două capcane reale găsite la rulare, nu în lista inițială: fără `.env` aplicația pornește implicit în `production` și `migrate` se anulează cu exit 1 (rezolvat cu `APP_ENV=testing`), iar `rust-cache` ar fi cache-uit directorul greșit pentru că `.cargo/config.toml` mută `build-dir` în `CARGO_HOME` (rezolvat cu un `actions/cache` explicit). (3) Pin-urile Windows din `rust-toolchain.toml` și `.cargo/config.toml` au fost păstrate intenționat (sunt corecte pentru mașina asta) și neutralizate doar prin variabile de env în CI. (4) Blocul „Verificare" al PBI-ului scrie `cargo fmt --check` / `cargo clippy -- -D warnings`; workflow-ul rulează formele mai stricte (`--all`, `--all-targets`), adică exact ce rulăm local.

## Referințe

- `IMPLEMENTATION_PLAN.md` §10, §11
