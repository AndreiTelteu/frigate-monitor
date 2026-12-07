# Deploy local — Postgres 16 + Redis 7

Infrastructura minimă pentru dezvoltare: Postgres pentru read model, Redis pentru
cache / locks / rate limit. Ambele stau în `docker-compose.yml` (rădăcina repo-ului).

Redis **nu** este pe calea critică: dacă pică, aplicația merge în continuare fără cache.
Postgres este singura stare de business.

> Serviciile `app` (binarul Rust) și `nginx` (TLS, media/live, SSE) nu există încă în
> compose — vin în PBI-urile de deployment. Până atunci aplicația rulează pe host.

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
