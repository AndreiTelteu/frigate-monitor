# Deploy local — Postgres 16 + Redis 7

Infrastructura minimă pentru dezvoltare: Postgres pentru read model, Redis pentru
cache / locks / rate limit. Ambele stau în `docker-compose.yml` (rădăcina repo-ului).

Redis **nu** este pe calea critică: dacă pică, aplicația merge în continuare fără cache.
Postgres este singura stare de business.

> Producția (app + nginx + Postgres + Redis, TLS, backup) stă în suprapunerea
> `deploy/docker-compose.prod.yml`; instalarea și operarea sunt în `deploy/RUNBOOK.md`.
> Acest fișier rămâne ghidul pentru dezvoltarea locală, unde aplicația rulează pe host.

---

## 1. Pornire, inspecție, oprire

```sh
# pornește doar serviciile de date, în background
docker compose up -d postgres redis

# starea + sănătatea containerelor (healthcheck-urile trebuie să apară "healthy")
docker compose ps

# loguri (urmărire continuă)
docker compose logs -f postgres
docker compose logs -f redis

# oprire fără pierdere de date (volumele rămân)
docker compose down
```

Verificare rapidă că serviciile răspund:

```sh
# în container, fără să depindă de binare pe host
docker compose exec postgres pg_isready -U frigate_monitor -d frigate_monitor
docker compose exec redis redis-cli ping     # -> PONG
```

## 2. Reset — atenție, `down -v` este DISTRUCTIV

```sh
# ȘTERGE datele: elimină volumul `pgdata` (evenimente, note, tag-uri, setări)
# și volumul `redisdata`. Nu se poate anula.
docker compose down -v
```

`down -v` este singura operație care distruge date. Folosește-o doar când vrei o bază
goală de la zero; după ea rulează din nou `docker compose up -d postgres redis` și
`laravel migrate`.

Reset *fără* pierdere de date (doar containerele): `docker compose down`.

## 3. Conexiuni și variabile

Compose citește `.env` din rădăcina proiectului. Minim necesar:

| Variabilă | Rol |
|---|---|
| `DB_PASSWORD` | parola pentru `POSTGRES_PASSWORD`; trebuie să apară și în `DATABASE_URL` |
| `DATABASE_URL` | ce citește aplicația Rust (`laravel-rust` → `Database::from_env`) |
| `DB_URL` | numele „de compose" pentru aceeași bază — **aceeași valoare ca `DATABASE_URL`** |
| `REDIS_URL` | `redis://127.0.0.1:6379` — fără `/N`, ca `REDIS_DB` / `REDIS_CACHE_DB` să aleagă bazele separat |
| `APP_KEY` | generat o singură dată (`laravel key:generate`) și păstrat; criptează credențialele Frigate |

Pe lângă acestea:

| Variabilă | Rol |
|---|---|
| `SESSION_LIFETIME` | minute de inactivitate până la expirarea sesiunii; `259200` = 180 de zile. Glisant: fiecare cerere o reînnoiește, deci nu trebuie să te loghezi cât timp intri măcar o dată la jumătate de an |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | cheile Web Push, generate o singură dată cu `laravel webpush:vapid` (apoi `laravel migrate` pentru tabela `push_subscriptions`). **Nu le schimba**: fiecare abonament din browsere e legat de cheia publică și s-ar pierde |
| `VAPID_SUBJECT` | `mailto:` sau URL `https:`; implicit `APP_URL`. Safari îl refuză dacă lipsește sau nu e valid |

Notificările cer HTTPS (sau `localhost`) și un `public/sw.js` înregistrat, ceea ce se întâmplă doar în
build-ul de producție (`npm run build`). Poza din notificare e servită de aplicație la
`/push/events/{id}/image`, cu URL semnat cu `APP_KEY` și valabil o zi, fiindcă sistemul de operare o cere
fără cookie-uri; dacă `APP_URL` nu e adresa publică, poza nu se încarcă.

`.env.example` conține doar placeholdere (`CHANGE_ME`) — `.env` real nu se commit-ează.

Postgres este publicat doar pe loopback (`127.0.0.1:5432`), ca să fie accesibil din host.
Redis **nu** are port publicat: doar `expose: 6379`, deci e vizibil exclusiv în rețeaua
compose. Dacă ai deja un Postgres pe 5432, oprește-l sau schimbă maparea din compose.

## 4. Contract de degradare — Redis jos

- Aplicația **continuă să funcționeze** fără Redis: cache miss, datele vin din Postgres/Frigate.
- Sesiunile **nu** sunt Redis-only (`SESSION_DRIVER=cookie`), deci login-ul nu depinde de Redis.
- Locks/leader election cad pe fallback (advisory lock în Postgres) — un singur worker scrie, dar corect.
- Rate limit și pub/sub SSE se degradează local (per proces), nu blochează request-urile.
- Cache-ul este derivat și se poate reconstrui oricând; nimic din Redis nu e sursă de adevăr.

Consecință practică: un `docker compose stop redis` nu trebuie să producă erori 5xx.
Dacă produc, e un bug de tratare a erorii de cache, nu o problemă de infrastructură.

## 5. Fără Docker pe acest calculator (fallback folosit efectiv aici)

Pe această mașină daemon-ul Docker **nu rulează**, deci `docker compose up` nu e posibil;
`docker compose config` funcționează și se folosește pentru validarea statică a fișierului.
Serviciile reale rulează nativ:

### Postgres 16 portabil

- Binare: `%USERPROFILE%\.local\pg16\pgsql\bin` (`psql.exe`, `createdb.exe`, `dropdb.exe`)
- Superuser: `postgres` / `postgres_dev`
- Rol aplicație: `frigate_monitor` / `frigate_monitor_dev`, cu `CREATEDB`
- Baze existente: `frigate_monitor` (aplicația), `laravel`

Pornire (dacă serviciul nu e sus) și verificare:

```powershell
$env:PGPASSWORD = 'postgres_dev'
& "$env:USERPROFILE\.local\pg16\pgsql\bin\pg_isready.exe" -h 127.0.0.1 -p 5432 -U postgres
```

Creare bază nouă (ex. scratch pentru verificat migrări):

```powershell
$env:PGPASSWORD = 'frigate_monitor_dev'
& "$env:USERPROFILE\.local\pg16\pgsql\bin\createdb.exe" -h 127.0.0.1 -U frigate_monitor -O frigate_monitor frigate_monitor_migrate_check
& "$env:USERPROFILE\.local\pg16\pgsql\bin\dropdb.exe"   -h 127.0.0.1 -U frigate_monitor frigate_monitor_migrate_check
```

Migrări pe o bază goală:

```powershell
$env:DATABASE_URL = 'postgres://frigate_monitor:frigate_monitor_dev@127.0.0.1:5432/frigate_monitor'
C:\Users\Andrei\.laravel\bin\laravel.exe migrate
```

### Redis 7 în WSL

Redis 7.0.15 rulează în WSL ca serviciu systemd (`redis-server.service`), legat pe
`127.0.0.1:6379` și accesibil din Windows prin port forwarding.

```powershell
wsl -e redis-cli ping          # -> PONG
wsl -e sudo service redis-server status
wsl -e sudo service redis-server start
```

Pentru cache: `REDIS_URL=redis://127.0.0.1:6379` — fără sufix de bază, ca `REDIS_CACHE_DB=1`
să fie respectat. Fără Docker, `redisdata` nu există — persistența Redis nu contează, cache-ul
se reconstruiește.

## 6. Când ceva nu merge

| Simptom | Cauză probabilă |
|---|---|
| `docker compose up` → „cannot connect to the Docker daemon" | daemon-ul nu rulează; folosește fallback-ul din §5 sau pornește Docker Desktop |
| `docker compose config` → variabile goale | lipsește `.env` sau `DB_PASSWORD`; `config` folosește fallback-ul `CHANGE_ME` |
| port 5432 deja ocupat | rulează deja Postgres portabil; oprește-l sau remapează portul |
| `password authentication failed` | `DB_PASSWORD` nu corespunde cu `POSTGRES_PASSWORD` din volumul existent; `down -v` (distructiv) sau schimbă parola |
| `pg_isready` → „no response" | containerul încă pornește; așteaptă healthcheck-ul (`docker compose ps`) |

## 7. nginx — un singur origin pentru browser (PBI 002)

`deploy/nginx.conf` este configurația serviciului `nginx` din compose (se montează ca
`/etc/nginx/conf.d/default.conf`). Browserul vorbește cu **un singur origin**:

| Cale browser | Cine răspunde | Ce e acolo |
|---|---|---|
| `/` și orice altceva | `app:8080` | aplicația Rust (Inertia, JSON, auth, SSE) |
| `/assets/`, `/build/assets/` | `app:8080` + `Cache-Control: immutable` | bundle-uri Vite hash-uite |
| `/frigate/api/*` | `frigate:5000/api/*` | JSON, thumbnails, snapshots, mapping VOD |
| `/frigate/vod/*` | `frigate:5000/vod/*` | **HLS**: `master.m3u8` / `index-v1.m3u8` + segmente |
| `/frigate/live/*` | `frigate:5000/live/*` | WebSocket (MSE implicit, WebRTC opțional) |
| `POST /frigate/api/go2rtc/webrtc` | `frigate:5000/api/go2rtc/webrtc` | singurul POST expus (semnalizare WebRTC) |
| `/api/stream` | `app:8080` | SSE, fără buffering (stub până la PBI 023) |

Prefixul e **path-preserving**: `/frigate/<x>` → `/<x>` (slash-ul final din
`proxy_pass http://frigate:5000/;` taie prefixul). Nu există rewrite-uri.

### 7.1 De ce media și live nu trec prin Rust

Segmentele HLS și thumbnails sunt servite de nginx-ul din Frigate cu `sendfile`
(zero-copy, `Range` nativ, cache de metadata). Dacă ar trece prin aplicație, fiecare
segment ar adăuga un buffer în userspace și un task async: la 3–4 stream-uri 4K plus
thumbnails, Rust ar deveni bottleneck-ul, cu CPU mare și `Range` reimplementat manual.
Aplicația rămâne pe **planul de control** (JSON, auth, sync, logică de timeline), unde
câștigăm într-adevăr. Din acest motiv `proxy_buffering off` și `proxy_cache off` sunt
obligatorii pe `/frigate/`: HLS, thumbnails și SSE trebuie să curgă direct, iar cache-ul
real e deja în Frigate.

### 7.2 Cookie-ul `frigate_token`

Contract (setat de handler-ul Rust de login, nu de nginx):

```
Set-Cookie: frigate_token=<jwt>; HttpOnly; Path=/frigate; SameSite=Lax; Secure
```

- `Path=/frigate` acoperă `/frigate/api/*`, `/frigate/vod/*` **și** `/frigate/live/*`
  — un singur cookie pentru API + HLS + WebSocket, fără token în JS.
- nginx îl **forwardează neatins**: nu există `proxy_cookie_path`, `proxy_cookie_domain`
  sau altă rescriere. Frigate îl validează singur pe subrequest-ul de auth.
- `Secure` înseamnă HTTPS în producție; în dev pe `http://` browserul îl ignoră. TLS
  (443 + HSTS) vine într-un PBI de deployment, nu aici.

### 7.3 Capcana `/vod` vs `/api/vod` — NU se „repară"

Playlist-urile și segmentele HLS stau la `/vod/...` (nginx-vod), iar `/api/vod/...`
întoarce doar mapping JSON. `/frigate/api/vod/<id>/master.m3u8` **trebuie** să rămână
eroare (azi `404 {"detail":"Not Found"}`). Un rewrite `/api/vod` → `/vod` ar „rezolva"
simptomul și ar rupe contractul cu Frigate; vezi `docs/frigate-api.md` §8.8.

### 7.4 Path traversal

nginx normalizează URI-ul **înainte** de potrivirea locațiilor, deci `/frigate/../x`
ar deveni `/x` și ar ajunge la aplicație, nu la Frigate. `merge_slashes` nu acoperă
asta, iar `proxy_pass` ar propaga orice `..` rămas. De aceea configul respinge explicit,
pe URI-ul brut (`$request_uri`, înainte de normalizare), orice segment `.`/`..`,
inclusiv formele encodate:

```nginx
if ($request_uri ~* "(^|/|%2f)([.]|%2e){2}(/|%2f|$)") { return 400; }
```

Verificat: `/frigate/../`, `/frigate/../../`, `/frigate/api/../../etc/passwd`,
`/frigate/%2e%2e/`, `/frigate/%2E%2E%2Fapi/events` → toate **400**. Fără acest gard,
`/frigate/../` s-ar fi rezolvat la `/` (aplicația) — nu la rădăcina Frigate, dar cu un
comportament ambiguu pe care nu vrem să ne bazăm.

### 7.5 WebRTC e opțional și off by default

Clientul implicit e MSE (`/frigate/live/mse/api/ws?src=<camera>`, ~0.3–1 s). WebRTC cere
UDP/TCP 8555 (și TURN pentru acces din afara LAN-ului), deci rămâne oprit; dacă îl
activezi, `POST /frigate/api/go2rtc/webrtc` e singurul POST prin proxy. Player-ul de
debug al go2rtc (`/frigate/live/webrtc/webrtc.html`) e blocat cu 403, iar restul
rutelor `/frigate/` sunt doar `GET`/`HEAD` — browserul nu poate muta nimic în Frigate
nici cu cookie valid (Frigate rulează oricum cu rol `viewer`).

### 7.6 Rulare pe host, fără Docker (starea de azi)

Serviciile `nginx` și **`app`** există acum în suprapunerea de producție
(`deploy/docker-compose.prod.yml`, vezi `deploy/RUNBOOK.md`), dar nu în
`docker-compose.yml`-ul de dezvoltare. Pentru testarea configului pe host:

1. Copiază `deploy/nginx.conf` într-un prefix temporar și înlocuiește **doar** numele
   de servicii compose (nu se rezolvă pe host) — plus portul, dacă 80 e ocupat:

   | Din (compose) | În (host) |
   |---|---|
   | `frigate:5000` | `cogealac.nvr:5000` |
   | `app:8080` | `127.0.0.1:8080` |
   | `listen 80;` | `listen 8088;` (portul 80 e luat de alt proces pe această mașină) |

2. Fișierul e stil *conf.d* (fără `events`/`http`), deci are nevoie de un config
   principal care îl include:

   ```nginx
   worker_processes 1;
   error_log logs/error.log warn;
   pid logs/nginx.pid;
   events { worker_connections 512; }
   http {
       access_log logs/access.log;
       default_type application/octet-stream;
       include <prefix>/site.conf;
   }
   ```

3. Aplicația ascultă după `SERVER_HOST`/`SERVER_PORT` (implicit `127.0.0.1:8000`);
   `APP_URL` schimbă doar URL-urile generate, nu bind-ul:

   ```powershell
   $env:SERVER_HOST = '127.0.0.1'; $env:SERVER_PORT = '8080'
   $env:APP_URL = 'http://127.0.0.1:8080'
   .\target\x86_64-pc-windows-gnu\release\frigate-monitor.exe

   & "$env:USERPROFILE\.local\nginx\nginx.exe" -p "<prefix>\" -c conf/nginx.conf
   ```

Rezultate măsurate (nginx 1.30.8 pe host, Frigate 0.18.4, fără auth):

| Cerere | Rezultat |
|---|---|
| `nginx -t` | exit 0 |
| `HEAD /frigate/vod/event/<id>/master.m3u8` | 200, `application/vnd.apple.mpegurl` |
| playlist `index-v1.m3u8` | listează `seg-1-v1-x3.m4s` (fMP4, 15.623 s) |
| `GET` segment | 200, `video/mp4`, ~11.6–13.4 MB |
| `GET` segment + `Range: bytes=0-1023` | 206, 1024 B, `Content-Range: bytes 0-1023/<size>` |
| `HEAD .../thumbnail.webp` | **405** de la Frigate însuși (endpoint-ul nu suportă HEAD) |
| `GET .../thumbnail.webp` | 200, `image/webp`, `cache-control: private, max-age=2592000` |
| handshake WSS `/frigate/live/mse/api/ws?src=curte` | `101 Switching Protocols` |
| `POST /frigate/api/events` | 403 (nginx) |
| `GET /frigate/api/vod/<id>/master.m3u8` | 404 (capcana, nereparată) |
| `/frigate/../`, `/frigate/../../` | 400 |
| `GET /` | 200 (aplicația prin nginx) |

Obs.: segmentele sunt **fMP4** (`*.m4s`), nu `.ts` — pe 0.18 playlist-ul are
`#EXT-X-MAP` + `seg-N-v1-xN.m4s`, deci criteriul „segment `.ts`" din PBI se citește ca
„un segment real din playlist".

### 7.7 Când nu merge

| Simptom | Cauză |
|---|---|
| nginx nu pornește: `host not found in upstream` | `frigate:5000` / `app:8080` nu se rezolvă (rulezi pe host fără copia din §7.6) |
| `502 Bad Gateway` pe `/` | aplicația nu ascultă pe portul din `SERVER_PORT` |
| `400` pe o cale `/frigate/...` | URI-ul conține un segment `.`/`..` — gardul din §7.4 |
| HLS se încarcă în valuri / player blocat | s-a activat buffering (nu scoate `proxy_buffering off`) |
| WSS întoarce 400 | lipsesc `Upgrade`/`Connection` (vezi `map $http_upgrade`) |
| `404` la `master.m3u8` cerut de sub `/api/vod/` | corect: playlists stau la `/vod/` (§7.3) |

## 8. Gate-uri locale — aceleași comenzi ca în CI

`.github/workflows/ci.yml` rulează pe fiecare push/PR exact comenzile de mai jos.
Local se pot rula doar cu **Postgres 16 și Redis 7 pornite** (§1 cu Docker, sau §5
fără Docker) și cu `DATABASE_URL` / `REDIS_URL` setate (aplicația citește `.env`).

### 8.1 Comenzile, în ordinea din workflow

```powershell
# Dacă `cargo` nu e în PATH (shell nou, task runner, IDE), calea absolută merge mereu.
$cargo = "$env:USERPROFILE\.cargo\bin\cargo.exe"   # C:\Users\Andrei\.cargo\bin\cargo.exe

# 1. formatare, ca în CI: doar verifică, nu rescrie nimic
& $cargo fmt --all --check

# 2. lint, cu warnings ca erori
& $cargo clippy --all-targets -- -D warnings

# 3. migrări pe baza din DATABASE_URL — testele Rust pornesc aplicația
& $cargo run --quiet -- migrate    # echivalent: C:\Users\Andrei\.laravel\bin\laravel.exe migrate

# 4. teste Rust (harness-ul își creează baze efemere; rolul are nevoie de CREATEDB)
& $cargo test

# 5. frontend — nu are nevoie de Postgres/Redis
npm ci
npm run types:check
npx vitest run
npm run build
```

Măsurat pe această mașină (2026-12-07), cu Postgres 16 portabil și Redis 7 din WSL (§5):

| Comandă | Exit | Observații |
|---|---|---|
| `cargo fmt --all --check` | 0 | |
| `cargo clippy --all-targets -- -D warnings` | 0 | vezi nota despre linker mai jos |
| `cargo run --quiet -- migrate` | 0 | 12 migrări pe o bază goală |
| `cargo test` | 0 | 33 teste în 6 binare de test |
| `npm ci` | 0 | 224 pachete |
| `npm run types:check` | 0 | `tsc --noEmit` |
| `npx vitest run` | 0 | 6 teste, 2 fișiere |
| `npm run build` | 0 | warning de chunk > 500 kB, nu e eroare |

Avertismentul de linker `corrupt .drectve at end of def file` vine de la MinGW/gcc,
nu de la rustc: lint-ul `#[warn(linker_messages)]` ignoră `-D warnings`, deci gate-ul
rămâne verde. Nu e o problemă de cod, nu se „repară" în CI.

### 8.2 Ce diferă în CI (și de ce)

- `RUSTUP_TOOLCHAIN=stable` — `rust-toolchain.toml` fixează
  `stable-x86_64-pc-windows-gnu` (mașina are MinGW-w64, nu workload-ul MSVC). Pe un
  runner Linux toolchain-ul acela nu există; variabila de mediu are prioritate față
  de fișier, deci pin-ul local rămâne neatins.
- `CARGO_BUILD_TARGET=x86_64-unknown-linux-gnu` — `.cargo/config.toml` fixează
  `[build] target = x86_64-pc-windows-gnu` plus linker gcc de Windows; pe Linux ar
  cross-compila și ar eșua la linkare. Variabila de mediu câștigă în fața fișierului.
- `RUSTFLAGS="-D warnings"` — ca să prinzi warning-urile înainte de push, rulează
  local cu aceeași setare:

  ```powershell
  $env:RUSTFLAGS = '-D warnings'
  cargo clippy --all-targets -- -D warnings
  cargo test
  Remove-Item Env:RUSTFLAGS   # altfel rămâne setat în sesiunea curentă
  ```

- `APP_ENV=testing` — în CI nu există `.env`, iar implicit aplicația intră în
  `production`, unde `migrate` cere confirmare:
  `The application is in production.` / `Command cancelled.` (exit 1). Local `.env`
  are `APP_ENV=local`, deci nu apare.
- Serviciile: `postgres:16-alpine` (user `postgres`, deci are `CREATEDB`) și
  `redis:7-alpine`, cu healthcheck-uri; local sunt cele din §1/§5.
- Cache: `Swatinem/rust-cache` pentru registry + `actions/cache` pentru
  `~/.cargo/build/laravel-rust` (fișierul `.cargo/config.toml` mută `build-dir` în
  CARGO_HOME, deci artefactele nu sunt în `target/`), ambele cheiate pe `Cargo.lock`;
  `setup-node` cu `cache: npm` cheiat pe `package-lock.json`.

### 8.3 Verificat și neverificat

- Verificat local: toate cele 8 comenzi din §8.1, exit 0 (tabelul de mai sus).
- Neverificat: un run real de GitHub Actions — repo-ul nu are remote încă, deci
  „primul run verde" din PBI 008 nu se poate închide de aici. La fel, comportamentul
  linkării pe Linux (target `gnu`) nu se poate proba pe această mașină.
