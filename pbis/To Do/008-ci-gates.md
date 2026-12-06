---
id: "008"
title: "CI: fmt, clippy, tsc, vitest, teste"
status: "To Do"
depends_on: ["001", "003"]
owner: null
started_at: null
completed_at: null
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

- [ ] Workflow CI (GitHub Actions sau echivalent) declanșat pe push/PR.
- [ ] Pași: `cargo fmt --check`, `cargo clippy -- -D warnings`, `cargo test`, `npm ci`, `npx tsc --noEmit`, `npx vitest run`, `npm run build`.
- [ ] Servicii Postgres 16 + Redis 7 în job-ul de teste Rust; migrări rulate înainte de teste.
- [ ] Cache pentru `~/.cargo` și `node_modules` (cheie pe lockfile).
- [ ] Fail pe warnings, nu doar pe erori.
- [ ] Documentat în `deploy/README.md` cum se rulează local aceleași gate-uri.
- [ ] Primul run verde pe branch-ul de integrare.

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

- **Comenzi:** _de completat la finalizare._
- **Rezultat:** _de completat._
- **Limitări:** _de completat._

## Referințe

- `IMPLEMENTATION_PLAN.md` §10, §11
