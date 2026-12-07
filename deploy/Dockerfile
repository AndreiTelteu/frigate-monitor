# syntax=docker/dockerfile:1.7
#
# deploy/Dockerfile — imaginea de producție (PBI 031).
#
# Construită din rădăcina repo-ului:
#   docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml build
#
# Trei stagii:
#   1. assets — `npm ci && npm run build` produce public/build/ (bundle-urile hash-uite).
#   2. build  — `cargo build --release --locked` produce binarul Rust.
#   3. runtime — doar binarul, public/ și resources/, ca utilizator fără privilegii.
#
# NU se copiază .cargo/config.toml sau rust-toolchain.toml: ambele sunt pin-uri pentru
# mașina de dezvoltare (target x86_64-pc-windows-gnu + linker MinGW) și ar rupe build-ul
# Linux. Compose-ul nu le pasează, iar COPY-urile de mai jos sunt explicite.

FROM node:24-alpine AS assets

WORKDIR /app

# Strat separat pentru dependențe: se reface doar când se schimbă package-lock.json.
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY tsconfig.json vite.config.ts ./
COPY resources ./resources
COPY public ./public
RUN npm run build

FROM rust:1.99-slim-bookworm AS build

# rust:slim nu garantizează un linker; `ring`/`mimalloc` au nevoie de un cc.
# ca-certificates acoperă descărcarea crates.io dacă imaginea nu le are deja.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates gcc libc6-dev \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY Cargo.toml Cargo.lock build.rs ./
COPY src ./src
COPY database ./database

# Cache mounts BuildKit: registry-ul și target/ supraviețuiesc între build-uri, dar nu
# ajung în imagine. `cp` rulează în același RUN ca să vadă target/ montat.
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,target=/app/target,sharing=locked \
    cargo build --release --locked \
    && cp target/release/frigate-monitor /usr/local/bin/frigate-monitor

FROM debian:bookworm-slim AS runtime

# TimeZone::system() decide granițele zilei în timeline; fără tzdata + TZ ar fi UTC.
ENV TZ=Europe/Bucharest

# curl e pentru healthcheck-ul din compose. ca-certificates pentru orice HTTPS ieșit.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl tzdata \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system --gid 10001 app \
    && useradd --system --uid 10001 --gid app --home-dir /app --shell /usr/sbin/nologin app

WORKDIR /app

COPY --from=build /usr/local/bin/frigate-monitor ./frigate-monitor
COPY --from=assets /app/public ./public
COPY resources ./resources

# storage/ e volum în compose; directorul trebuie să existe și să fie al utilizatorului.
# resources/views/ poate lipsi dintr-un clone proaspăt (git nu ține directoare goale),
# iar runtime-ul se așteaptă să existe lângă binar.
RUN mkdir -p \
        resources/views \
        storage/framework/cache/data \
        storage/framework/sessions \
        storage/framework/views \
        storage/logs \
    && chown -R app:app /app/storage

USER app

EXPOSE 8080

# Fără migrări aici: `docker compose run --rm app migrate --force` e un pas explicit
# în deploy (vezi deploy/RUNBOOK.md §5), ca un startup să nu blocheze fără backup.
CMD ["./frigate-monitor"]
