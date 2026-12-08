# RUNBOOK — Frigate Monitor în producție

Stack-ul de producție: **app** (binar Rust) + **nginx** (TLS, media/live, SSE) +
**Postgres 16** + **Redis 7**, pe același host cu Frigate. Acces doar din LAN/VPN;
nu există expunere publică în v1.

> **Producție (2026-12):** hostul e în rețeaua Netbird (`nvr-cogealac.nb.test`,
> `100.116.148.12`), aplicația se deschide la `https://nvr-cogealac.dn.onlinedigital.ro`,
> iar `ssh nvr` intră direct pe IP-ul Netbird. Pangolin nu mai e folosit.

> Citește §1 și §3 înainte de primul deploy. Pentru dezvoltare (fără app/nginx în
> compose, Postgres/Redis pe host) vezi `deploy/README.md`.

Fișiere implicate:

| Fișier | Rol |
|---|---|
| `docker-compose.yml` | scheletul de dev: postgres, redis, volumele |
| `deploy/docker-compose.prod.yml` | suprapunerea de producție: app, nginx, TLS, logging |
| `deploy/Dockerfile` | build multi-stage (assets Vite + binar Rust + runtime slim) |
| `deploy/nginx.prod.conf` | TLS, HSTS, `/frigate/` path-preserving, SSE, assets |
| `deploy/backup.sh` | `pg_dump` zilnic + verificare + retenție |
| `deploy/restore.sh` | `verify` (scratch DB) și `restore` (bază live) |
| `deploy/certs/` | certificatele TLS (nu se commit-ează) |

Comenzile de mai jos se rulează din rădăcina repo-ului. Ca să nu repeți `-f`, pe
hostul Linux de deploy:

```sh
cd /opt/frigate-monitor
export COMPOSE_FILE=docker-compose.yml:deploy/docker-compose.prod.yml
```

Restul runbook-ului scrie comenzile lungi, ca să meargă și fără variabila asta.
Pe Windows separatorul din `COMPOSE_FILE` este `;`, nu `:` — folosește comenzile
explicite.

---

## 1. Ce rulează

| Serviciu | Imagine | Port pe host | Port intern | Volum | Observații |
|---|---|---|---|---|---|
| `app` | construit din `deploy/Dockerfile` | **niciunul** | 8080 (`expose`) | `app_storage:/app/storage` | rulează ca uid 10001, fără root |
| `nginx` | `nginx:1.30-alpine` | `8443` (TLS), `8088` (redirect) | 443, 80 | — | singurul serviciu publicat |
| `postgres` | `postgres:16-alpine` | **niciunul** | 5432 | `pgdata` | datele de business |
| `redis` | `redis:7-alpine` | **niciunul** | 6379 | `redisdata` | cache; maxmemory 256 MB, allkeys-lru |

- Frigate rulează separat și e atins ca `frigate:5000`. Numele se rezolvă prin
  `extra_hosts: frigate:host-gateway`, adică spre portul 5000 publicat de Frigate
  pe host. Nu se pune Frigate în acest compose.
- `app` și `nginx` au `restart: unless-stopped`; toate au logging `json-file` cu
  rotație 3×10 MB.
- Ordinea la pornire: `postgres` healthy → `redis` healthy → `app` healthy (`/up`)
  → `nginx`.
- Migrările **nu** rulează automat. Sunt pas explicit la §3.6 și §5.

Ce nu e în stack (intenționat): TURN/WebRTC (portul 8555 nu se publică), portul
public pentru Postgres/Redis, expunere publică, WAL archiving (opțional, §6.7).

---

## 2. Precondiții

1. Docker Engine 24+ cu pluginul Compose **v2.24+** pe hostul de deploy (`!reset` din
   suprapunere cere această versiune). BuildKit trebuie activ (implicit din Docker 23;
   altfel `DOCKER_BUILDKIT=1`), pentru cache mounts din `deploy/Dockerfile`.
   Verifică: `docker compose version`.
2. Frigate 0.18.x pornit pe același host, cu portul 5000 publicat. Verifică:
   ```sh
   curl -fsS http://127.0.0.1:5000/api/version
   ```
   Dacă Frigate nu publică 5000, vezi §3.4.
3. Un nume de host pentru aplicație (ex. `frigate-monitor.lan`) care rezolvă la IP-ul
   hostului din LAN/VPN. Nu folosi IP în browser dacă vrei HSTS și cookie `Secure`
   fără dureri de cap.
4. Porturile 8443 și 8088 libere pe host (sau schimbă-le la §3.2).
5. Spațiu pe disc pentru `pgdata` + backup-uri. `pg_dump` zilnic dintr-o bază de
   100 MB ocupă ~10–30 MB comprimat per zi.

---

## 3. Instalare (primul deploy)

### 3.1 Codul

```sh
sudo mkdir -p /opt/frigate-monitor
sudo chown "$USER" /opt/frigate-monitor
git clone <repo> /opt/frigate-monitor
cd /opt/frigate-monitor
```

### 3.2 `.env` de producție

```sh
cp .env.example .env
chmod 600 .env
```

Editează cel puțin:

| Variabilă | Valoare în producție | De ce |
|---|---|---|
| `APP_ENV` | `production` | fără `/_design`, `migrate` cere `--force` |
| `APP_DEBUG` | `false` | altfel erorile arată stack + request oricui |
| `APP_URL` | `https://frigate-monitor.lan:8443` | URL-uri generate și redirecturi |
| `APP_KEY` | `base64:...` generat o singură dată | criptează credențialele Frigate |
| `DB_PASSWORD` | parolă lungă, aleatoare | parola Postgres; compose refuză `CHANGE_ME` |
| `FRIGATE_URL` | `http://frigate:5000` | din container, prin `host-gateway` |
| `FRIGATE_TOKEN` | token Frigate dacă auth e pornit | altfel login-ul Frigate nu reușește |
| `TZ` | `Europe/Bucharest` | granițele zilei în timeline |
| `BIND_ADDR` | opțional, ex. `192.168.1.10` | limitează porturile publicate la interfața LAN/VPN |
| `HTTPS_PORT` / `HTTP_PORT` | opțional, implicit `8443` / `8088` | porturile publicate de nginx |

Compose forțează `CACHE_STORE=redis` (Redis e în stack). Pentru un cache local, în
caz de debugging, schimbă valoarea în `deploy/docker-compose.prod.yml`; aplicația
tratează oricum un Redis picat ca cache miss.

`APP_KEY` se generează **înainte** de primul start, cu imaginea construită:

```sh
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml build app
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml run --rm --no-deps app key:generate --show
```

Copiază rezultatul în `.env` (`APP_KEY=base64:...`). **Nu regenera cheia peste o
bază existentă**: `password_enc` din `frigate_servers` devine indescifrabil și
trebuie reintroduse credențialele Frigate.

`DB_PASSWORD` trebuie să fie URL-safe: compose construiește `DATABASE_URL` din ea.
Dacă folosești caractere speciale (`@`, `:`, `/`, `#`, `%`), encodează-le sau alege
o parolă alfanumerică lungă (`openssl rand -base64 32 | tr -d '/+='`).

Secretele nu se commit-ează. `.env` e în `.gitignore`; `deploy/certs/*` și
`deploy/backups/*` au `.gitignore` propriu.

### 3.3 Certificate TLS

```sh
mkdir -p deploy/certs
openssl req -x509 -newkey rsa:4096 -sha256 -days 825 -nodes \
  -keyout deploy/certs/privkey.pem \
  -out deploy/certs/fullchain.pem \
  -subj "/CN=frigate-monitor.lan" \
  -addext "subjectAltName=DNS:frigate-monitor.lan,IP=192.168.1.10"
chmod 600 deploy/certs/privkey.pem
```

`subjectAltName` trebuie să conțină exact numele din bara de adrese. Pentru un CA
intern (recomandat) vezi `deploy/certs/README.md`.

> HSTS se ține minte pe host. Dacă testezi cu un certificat greșit, browserul va
> refuza HTTPS pe acel host până expiră `max-age` (un an). Testează întâi pe un
> hostname de test sau șterge HSTS manual din browser.

### 3.4 Frigate: de la container la NVR

Compose rezolvă `frigate` către host (`host-gateway`), deci are nevoie ca Frigate să
răspundă pe `127.0.0.1:5000` pe host. Verifică din containerul aplicației:

```sh
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml run --rm --no-deps app \
  curl -fsS http://frigate:5000/api/version
```

Dacă Frigate e într-o altă rețea Docker și nu publică 5000:
- publică `5000:5000` în compose-ul Frigate (cel mai simplu), **sau**
- pune ambele stack-uri într-o rețea externă comună și schimbă `frigate:5000` din
  `deploy/nginx.prod.conf` în numele containerului Frigate.

Frigate trebuie să rămână `0.18.x`: aplicația afișează banner de incompatibilitate
dacă `/api/version` nu începe cu `0.18`. Upgrade-ul de Frigate se face separat,
conștient (§5.5).

### 3.5 Configurare validă înainte de start

```sh
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml config --quiet
```

Exit 0 = YAML + variabile OK. Dacă apare `DB_PASSWORD lipsește din .env`, completează
`.env`; nu există fallback `CHANGE_ME` în producție.

### 3.6 Build, migrări, primul start

```sh
# 1. imaginea (assets Vite + binar release)
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml build app

# 2. serviciile de date (așteaptă healthcheck-ul înainte de migrări)
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml up -d --wait postgres redis

# 3. migrările: pas explicit, cu --force (APP_ENV=production)
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml run --rm app migrate --force

# 4. primul utilizator (test@example.com / password, din database/seeders)
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml run --rm app db:seed

# 5. tot stack-ul
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml up -d
```

`db:seed` creează contul demo din seeder. Schimbă parola imediat ce există un ecran
de setări care o permite; până atunci, contul trăiește doar în LAN/VPN. Nu rula
`db:seed` de două ori (email unic → eroare; datele existente nu se ating).

### 3.7 Smoke test după install

```sh
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml ps

# health-ul aplicației, direct în container
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml exec app \
  curl -fsS http://127.0.0.1:8080/up

# prin nginx, cu certificatul self-signed
curl -kfsS https://frigate-monitor.lan:8443/up
curl -kfsS -o /dev/null -w '%{http_code}\n' https://frigate-monitor.lan:8443/login
curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' http://frigate-monitor.lan:8088/
```

Checklist în browser (`https://frigate-monitor.lan:8443`):

1. `/login` se încarcă, fără warning de mixed content; login cu contul din §3.6.
2. Lista de evenimente se încarcă (sau empty state onest dacă sync-ul încă rulează).
3. Un clip pornește din `/frigate/vod/...` (Network: un playlist `.m3u8` + un segment `200`; de obicei `index-v1.m3u8`, pentru că serverul dă direct media playlist-ul pe care l-a citit, dar un build cu `recordings/coverage` poate servi `master.m3u8`).
4. Live MSE pornește (WebSocket `101`).
5. `http://...:8088` redirecționează la `https://...:8443`.

---

## 4. Operare

```sh
# stare + health
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml ps

# loguri (app scrie pe stderr; nginx în json-file)
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml logs -f --tail=200 app nginx

# restart fără rebuild
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml restart app

# oprire fără pierdere de date
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml down
```

`docker compose down -v` șterge `pgdata` și `redisdata` — **distructiv**, nu îl
folosi pe producție.

Sync-ul rulează în procesul `app` (ticks la fiecare ciclu, doar când procesul e
server), nu într-un worker separat. `QUEUE_CONNECTION=sync` înseamnă că nu ai nevoie
de `queue:work` în stack.

Comenzi utile (rulează în containerul aplicației):

```sh
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml run --rm app sync:status
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml run --rm app sync:run --once
```

---

## 5. Upgrade

### 5.1 Regula de aur

**Backup înainte de orice upgrade** și verifică-l. O migrare nu se anulează cu
`git checkout`.

```sh
./deploy/backup.sh
./deploy/restore.sh verify deploy/backups/frigate_monitor-<stamp>.dump
```

### 5.2 Păstrează imaginea anterioară pentru rollback

```sh
docker tag frigate-monitor/app:local frigate-monitor/app:rollback
```

### 5.3 Cod nou + build + migrări

```sh
git pull
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml build app
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml run --rm app migrate --force
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml up -d app
```

`up -d app` recreează doar containerul aplicației; nginx și baza rămân sus. Dacă
`migrate` eșuează, **nu** porni versiunea nouă: oprește-te, citește eroarea, și dacă
e nevoie restaurează backup-ul (§6.5).

### 5.4 Verificare

```sh
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml ps
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml logs --tail=100 app
curl -kfsS https://frigate-monitor.lan:8443/up
```

În browser: login, un clip, live, un thumbnail. Dacă ceva e rupt, rollback:

```sh
APP_IMAGE_TAG=rollback docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml up -d app
```

Rollback-ul de imagine **nu** anulează migrările. Dacă migrarea a fost distructivă,
singura cale înapoi e restore-ul din backup (§6.5).

### 5.5 Upgrade Frigate (separat de aplicație)

1. Notează versiunea curentă: `curl -fsS http://127.0.0.1:5000/api/version`.
2. Fă backup la config-ul Frigate și la baza acestei aplicații.
3. Upgrade Frigate la aceeași minoră `0.18.x` sau testează pe un host de test.
4. Verifică `/api/version` și fixture-urile de contract (`docs/frigate-api.md`);
   `coverage/timelines` și `recordings/unavailable` sunt absente/500 pe 0.18.4 —
   aplicația compensează, dar nu presupune că un minor nou păstrează totul.
5. După upgrade: un clip, un live, un thumbnail, o căutare.

---

## 6. Backup și restore

### 6.1 Ce se backup-ează

`pg_dump` complet al bazei `frigate_monitor`:

- **irecuperabil din Frigate:** utilizatori, note (`event_notes`), tag-uri, saved
  views, setări, configurarea serverului Frigate (`frigate_servers`, cu
  `password_enc` criptat cu `APP_KEY`);
- **recuperabil:** cache-ul de evenimente/camere/cursori — se reconstruiește cu
  `sync:rebuild` din Frigate.

Volumul `app_storage` (loguri, sesiuni) nu se backup-ează: nu conține date de business.

### 6.2 Backup manual

```sh
./deploy/backup.sh
```

`BACKUP_DIR` (implicit `deploy/backups/`), `RETENTION_DAYS` (implicit 14) și
`DB_NAME`/`DB_USER` se pot schimba din environment. Scriptul:

1. ia un lock (două cron-uri nu se calcă);
2. scrie `frigate_monitor-<UTC>.dump.part`, apoi îl redenumește atomic;
3. verifică arhiva cu `pg_restore --list`;
4. șterge dump-urile mai vechi de `RETENTION_DAYS`.

Ieșire non-zero = cronul vede eșecul. Un fișier `.part` rămas = dump întrerupt, se
șterge singur la următoarea rulare (și nu e considerat backup).

### 6.3 Backup zilnic (cron)

```cron
# /etc/cron.d/frigate-monitor-backup
SHELL=/bin/sh
PATH=/usr/local/bin:/usr/bin:/bin
15 3 * * * root cd /opt/frigate-monitor && BACKUP_DIR=/var/backups/frigate-monitor ./deploy/backup.sh >> /var/log/frigate-monitor-backup.log 2>&1
```

Verifică după prima noapte:

```sh
ls -lh /var/backups/frigate-monitor/
tail -n 20 /var/log/frigate-monitor-backup.log
```

`BACKUP_DIR` în afara repo-ului e recomandat: un `git clean` sau un deploy greșit nu
atinge backup-urile.

### 6.4 Verificare (obligatoriu după fiecare backup nou)

```sh
./deploy/restore.sh verify /var/backups/frigate-monitor/frigate_monitor-<stamp>.dump
```

Creează o bază scratch, restaurează, afișează numărul de rânduri pentru
`users/settings/tags/saved_views/event_notes/events/frigate_servers`, apoi șterge
baza scratch. Nu atinge baza live. Rulează verificarea și pe un cron săptămânal dacă
vrei; un backup netestat nu e backup.

### 6.5 Restore

**Distructiv.** Ia un backup proaspăt înainte, chiar dacă restaurezi un backup vechi:

```sh
./deploy/backup.sh
./deploy/restore.sh restore /var/backups/frigate-monitor/frigate_monitor-<stamp>.dump --yes
```

Scriptul oprește `app` și `nginx`, șterge baza (`DROP DATABASE ... WITH (FORCE)`),
o recreează, restaurează, afișează numărul de rânduri și repornește stack-ul.

Dacă dump-ul e mai vechi decât codul:

```sh
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml run --rm app migrate --force
```

Dacă vrei și cache-ul de evenimente proaspăt (nu și notele — `sync:rebuild` le
șterge și cere `--force`):

```sh
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml run --rm app sync:rebuild --days 30 --force
```

### 6.6 Copie off-site (recomandat)

Un dump pe același disc nu protejează de disc mort, ransomware sau host pierdut.
Copiază `BACKUP_DIR` pe alt host, criptat:

```sh
# exemplu: restic către un repo de pe NAS/alt host
restic -r sftp:backup-host:/srv/restic/frigate-monitor backup /var/backups/frigate-monitor
```

Păstrează și `.env` (cu `APP_KEY`) într-un loc sigur, separat de backup-uri: fără
`APP_KEY`, credențialele Frigate din dump nu se pot descifra.

### 6.7 WAL archiving (opțional, neactivat)

Nu e pornit implicit: datele irecuperabile sunt mici, iar PITR cere un volum de
arhivă scris de utilizatorul `postgres`, monitorizare (`pg_stat_archiver`) și un
restore separat, testat. Dacă îl vrei, pornește Postgres cu `wal_level=replica`,
`archive_mode=on` și un `archive_command` care copiază în afara containerului
(volum cu permisiuni corecte pentru uid-ul `postgres`), apoi **testează un restore
PITR pe alt host**. Fără test, WAL archiving e doar o iluzie de siguranță.

---

## 7. Troubleshoot

### 7.1 `/vod` vs `/api/vod` — 404 pe playlist e CORECT

Playlist-urile și segmentele HLS stau la `/vod/...` (nginx-vod); `/api/vod/...` e
doar mapping JSON. Browserul trebuie să ceară:

```
https://frigate-monitor.lan:8443/frigate/vod/<camera>/start/<s>/end/<e>/master.m3u8
https://frigate-monitor.lan:8443/frigate/vod/event/<id>/master.m3u8?padding=5
```

`/frigate/api/vod/<...>/master.m3u8` **trebuie** să rămână eroare. Nu adăuga
rewrite `/api/vod` → `/vod`: rupe contractul cu Frigate (docs/frigate-api.md §8.8).

Verificare:

```sh
curl -kfsS https://frigate-monitor.lan:8443/frigate/api/version
curl -kfsS -o /dev/null -w '%{http_code} %{content_type}\n' \
  https://frigate-monitor.lan:8443/frigate/vod/event/<id>/thumbnail.webp
```

(Thumbnail-ul răspunde 405 la `HEAD`, deci folosește `GET` cu output aruncat.)

### 7.2 Manifest cu prea multe clipuri → 500

Frigate are o limită de ~1080 de fișiere de înregistrare per manifest; peste ea
răspunde 500. Aplicația împarte ferestrele la 2 h și sub limită, dar o cerere
manuală uriașă (sau un `sync` care cere 30 de zile dintr-o dată) poate depăși.
Simptom: playerul ia 500 pe `/vod/.../master.m3u8`, restul aplicației merge.
Soluție: cere o fereastră mai mică (1–2 h); nu mări limita din nginx-vod.

### 7.3 401 în timpul redării (auth Frigate)

- Cookie-ul `frigate_token` are `Secure` și `Path=/frigate`: fără HTTPS nu se
  trimite. Verifică că intri pe `https://`, nu pe `http://`.
- JWT-ul Frigate expiră în timpul redării. Aplicația are `/auth/refresh` și
  reîncearcă o dată; dacă vezi 401 în buclă, verifică `FRIGATE_TOKEN` și credențialele
  serverului.
- Ceasul hostului trebuie să fie corect (JWT are `exp`); `timedatectl` / NTP.
- Verifică din container:
  ```sh
  docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml exec app \
    curl -fsS http://frigate:5000/api/version
  ```

### 7.4 WSS nu pornește

- `/frigate/live/mse/api/ws` trebuie să răspundă `101 Switching Protocols`.
  Fără `Upgrade` + `Connection: upgrade` răspunde 400.
- `deploy/nginx.prod.conf` are `map $http_upgrade $connection_upgrade` și
  `proxy_http_version 1.1`; dacă ai editat fișierul, verifică-le.
- Cookie-ul trebuie trimis pe `/live/*` — `Path=/frigate` acoperă.
- `curl` normal nu face WebSocket; folosește DevTools → Network → WS sau `websocat`.

### 7.5 502 Bad Gateway

Aplicația nu răspunde pe `app:8080` sau nu e healthy:

```sh
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml ps
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml logs --tail=200 app
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml exec nginx \
  wget -qO- http://app:8080/up
```

Cauze uzuale: `APP_KEY` lipsește, `DATABASE_URL` greșit, migrări nefăcute (tabele
lipsă), `SERVER_PORT` schimbat.

### 7.6 HLS se încarcă în valuri / player blocat

S-a activat buffering undeva pe lanț. `proxy_buffering off` și `proxy_cache off`
sunt obligatorii pe `/frigate/`; nu le scoate. Verifică și că Frigate nu e pe alt
host cu MTU/MSS problematic (VPN).

### 7.7 `password authentication failed` după schimbarea `.env`

Parola din `POSTGRES_PASSWORD` se aplică doar la **primul** init al volumului
`pgdata`. Schimbarea din `.env` nu schimbă parola din baza existentă. Fie revii la
parola veche, fie o schimbi în bază (socket-ul local e `trust` în container):

```sh
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml exec postgres \
  psql -U frigate_monitor -d postgres -c "ALTER USER frigate_monitor WITH PASSWORD '<parola-noua>';"
```

apoi actualizează `DB_PASSWORD` în `.env` și repornește `app`.

### 7.8 Redis jos

Cache-ul e derivat: aplicația continuă fără Redis (cache miss, nu 5xx). Verifică:

```sh
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml exec redis redis-cli ping
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml restart redis
```

Dacă vezi 5xx când Redis e jos, e un bug de tratare a erorii, nu o problemă de infra.

### 7.9 Certificat expirat / nume greșit

Simptom: `NET::ERR_CERT_DATE_INVALID` sau `NET::ERR_CERT_COMMON_NAME_INVALID`.
Reînnoiește ambele fișiere din `deploy/certs/` și:

```sh
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml exec nginx nginx -s reload
```

### 7.10 Port ocupat

`Bind for 0.0.0.0:8443 failed: port is already allocated` → schimbă `HTTPS_PORT`
și `HTTP_PORT` în `.env` și **și** redirectul din `deploy/nginx.prod.conf`
(`https://$host:8443` → portul nou). Sau oprește procesul care ține portul.

### 7.11 Ziua greșită în timeline

`TimeZone::system()` decide granițele zilei. Verifică `TZ` în container:

```sh
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml exec app date
```

Trebuie să afișeze ora locală (ex. `EET`/`EEST`), nu UTC.

### 7.12 Discul plin

```sh
df -h
docker system df
```

Șterge backup-urile vechi (`RETENTION_DAYS`), logurile rotite și, cu grijă,
imagini nefolosite (`docker image prune`). Nu rula `docker system prune -a --volumes`
pe producție: poate șterge `pgdata`.

---

## 8. Securitate

- **Fără expunere publică.** Nu deschide 8443/8088 în router. Firewall-ul hostului
  permite doar LAN/VPN:
  ```sh
  sudo ufw allow from 192.168.1.0/24 to any port 8443 proto tcp
  sudo ufw allow from 192.168.1.0/24 to any port 8088 proto tcp
  sudo ufw deny 8443/tcp
  sudo ufw deny 8088/tcp
  ```
  Poți limita și la nivel de compose: `BIND_ADDR=192.168.1.10` (interfața LAN sau VPN).
- Postgres și Redis nu au port publicat; nu le adăuga `ports`.
- Portul 8555 (WebRTC) nu se publică. WebRTC rămâne opțional și doar în LAN.
- HSTS + `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`,
  `Permissions-Policy` sunt în `deploy/nginx.prod.conf`. CSP e comentat intenționat
  (poate rupe hls.js); activează-l doar după smoke test.
- `APP_DEBUG=false` obligatoriu. `APP_ENV=production` dezactivează `/_design`.
- `.env` (0600) și cheile TLS (0600) nu se commit-ează și nu intră în imagine
  (`deploy/Dockerfile.dockerignore`).
- Backup-urile conțin email-uri, note și credențiale Frigate criptate: 0600, disc
  criptat, copie off-site criptată.

---

## 9. Disaster recovery (host pierdut)

1. Instalează Docker + compose pe hostul nou.
2. Clonează repo-ul, recrează `.env` **cu același `APP_KEY`** (fără el,
   `password_enc` e indescifrabil) și `DB_PASSWORD`.
3. Recrează certificatele (sau restaurează-le din copia sigură).
4. Pornește `postgres` + `redis`, apoi restaurează ultimul dump:
   ```sh
   docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml up -d --wait postgres redis
   ./deploy/restore.sh restore /path/to/frigate_monitor-<stamp>.dump --yes
   ```
5. Dacă dump-ul e mai vechi decât codul:
   `docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml run --rm app migrate --force`.
6. `restore.sh` a pornit deja stack-ul; verifică `/up`, login, un clip.
7. Opțional, reconstruiește cache-ul de evenimente:
   `docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml run --rm app sync:rebuild --days 30`
   (adaugă `--force` doar dacă accepți ștergerea notelor restaurate).

---

## 10. Ce NU a fost verificat aici

Acest runbook a fost scris pe o mașină Windows fără daemon Docker. Verificat
static: `docker compose config` (exit 0) și `nginx -t` pe configurația de producție
(cu upstream-urile înlocuite cu adrese de host; nginx 1.30.8, aceeași ramură ca
imaginea). Logica shell a `backup.sh`/`restore.sh` a fost exersată cu un stub
`docker`, fără Postgres real. **Nerulat:** `docker compose build`, `up`, `migrate`,
`db:seed`, backup/restore împotriva unui Postgres real, TLS în browser, HLS/WSS prin
nginx. Prima instalare reală trebuie să parcurgă §3.7 și §6.4 înainte de a fi
considerată reușită.
