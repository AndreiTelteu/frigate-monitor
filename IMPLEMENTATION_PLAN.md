# Frigate Monitor — plan de implementare

> Aplicație web pentru explorarea evenimentelor Frigate, cu player video cu seek exact, navigare rapidă între evenimente și live view.
> Stack: **Laravel Rust** (Axum + Tokio) · **Inertia.js v3** · **SolidJS** (`inertia-adapter-solid`) · **hls.js** · **PostgreSQL** + **Redis** · **nginx** (media + live) · **go2rtc** (live).
>
> **Țintă:** Frigate **0.18** · instalare **single-household** (o singură gospodărie, fără multi-tenant) · Postgres pentru scalare la sute de mii de evenimente · live view inclus.
>
> Ultima actualizare: **2026-12-06** — include deciziile confirmate în §15 și corecțiile verificate în sursa Frigate 0.18 (HLS la `/vod/`, limita de 1080 clips, `clip.mp4` non-seekable).

---

## 1. Rezumat executiv

Construim un „Frigate UI" specializat pe **revizuirea evenimentelor**, nu o copie a interfeței Frigate. Diferențiatoarele sunt:

1. **Seek exact pe timp de perete** — folosim hărțile `coverage` + `realized_timelines` ale Frigate, deci marcajele de eveniment cad pe cadru, nu „aproximativ".
2. **Un singur manifest HLS per interval continuu** — 20 de evenimente apropiate = un singur `master.m3u8`, iar „next/prev event" este un `currentTime = ...` instant, nu o reîncărcare de player.
3. **Trecere rapidă prin evenimente** — mod „review" care sare automat peste găuri, viteză 0.5×–4×, prev/next, timeline cu thumbnails.
4. **Listă locală indexată în Postgres** — căutare/sortare/filtrare instant, independent de latența Frigate, plus note/tag-uri proprii.
5. **Live view cu latență mică** — grilă de camere prin go2rtc (MSE implicit, WebRTC opțional), fără transcodare în aplicația noastră.

Stack-ul ales este fezabil, dar are **două componente beta** (Laravel Rust 0.x, lansat 2026-12-01) și **un adapter comunitar** (`inertia-adapter-solid`, compatibil Inertia v3). De aceea planul începe cu un **spike de 2–3 zile** care validează exact aceste două integrări înainte de a investi în restul.

**Decizii deja luate** (2026-12-05): single-household; Frigate 0.18; PostgreSQL + Redis; live view în scop. Media și live **nu** trec prin Rust — le servesc nginx și go2rtc direct, pentru latență minimă și CPU zero pe streaming (vezi §3.2).

---

## 2. Verdict de fezabilitate

| Componentă | Stare | Ce riscă | Verdict |
|---|---|---|---|
| **Laravel Rust** | beta 0.1.x, Axum + Tokio, Inertia integrat oficial | breaking changes între minor-uri; docs tinere | Folosim, cu versiune fixată și izolare a codului de framework |
| **Inertia v3 (server)** | integrat în Laravel Rust (`feature = "inertia"`, implicit activ) | protocol stabil, dar helperii client depind de adapter | OK — serverul vorbește protocolul standard |
| **`inertia-adapter-solid`** | comunitar, țintă Inertia v3, deja matur (Link, layout-uri persistente, polling, SSR) | `Deferred`, `<Form>`, `useForm`, `<InfiniteScroll>` pot lipsi sau diferi | Folosim doar nucleul stabil (Link, router, `usePage`, `usePoll`) |
| **Frigate 0.18** | versiune țintă unică, API stabil | schimbări între versiuni mari | Fixăm 0.18; verificăm `/api/version` la boot; fără matrice de versiuni |
| **PostgreSQL 16+** | matur | operațional (backup, tuning) | JSONB + FTS + indexuri parțiale; scalează la milioane de rânduri |
| **Redis 7+** | matur | încă un serviciu de operat | Doar cache, locks, rate limit, pub/sub; **nu** e pe calea critică |
| **go2rtc** (în containerul Frigate) | matur, deja folosit de Frigate | H.265 în browser, NAT pentru WebRTC | MSE implicit (un singur port WSS), WebRTC opțional |

**Concluzie:** da, mergem pe stack. Nu punem nimic critic în capabilități Inertia specifice React (Deferred/InfiniteScroll); datele dinamice merg pe JSON + `createResource` Solid. Astfel adapterul Solid acoperă doar shell-ul și navigarea, unde este solid. Postgres și Redis sunt infrastructură standard; dacă Redis cade, aplicația continuă fără cache. Live view folosește go2rtc-ul care rulează deja în Frigate — nu adăugăm un media server separat.

---

## 3. Arhitectură

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ Browser                                                                      │
│  SolidJS + Inertia (shell)   hls.js   go2rtc MSE   EventSource (SSE)         │
└───────────────┬──────────────────────────────┬───────────────────────────────┘
                │ Inertia XHR / JSON            │ /frigate/*  (api, vod, live, WSS)
                ▼                               ▼
┌───────────────────────────────┐   ┌──────────────────────────────────────────┐
│ nginx (same-origin, TLS)      │   │ /frigate/api/  → frigate:5000/api        │
│  /            → app :8080     │──▶│ /frigate/vod/  → frigate:5000/vod  (HLS) │
│  assets statice               │   │ /frigate/live/ → frigate:5000/live (WSS) │
└───────────────┬───────────────┘   └──────────────┬───────────────────────────┘
                ▼                                  ▼
┌───────────────────────────────┐          ┌──────────────────────────┐
│ Laravel Rust (Axum)           │  reqwest │ Frigate 0.18             │
│  · rute Inertia + JSON        │─────────▶│  FastAPI    /api/*       │
│  · FrigateClient (typed)      │          │  nginx-vod  /vod/*       │
│  · sync worker + SSE          │          │  go2rtc     :1984        │
│  · auth + criptare creds      │          └──────────────────────────┘
└──────┬───────────────────┬────┘
       ▼                   ▼
 PostgreSQL            Redis
 (read model)     (cache, locks, pub/sub)
```

### 3.1 De ce Laravel Rust și nu Laravel PHP

Cerința ta. Beneficiu real: un singur binar, fără PHP-FPM, latență mică pe listări mari și concurență bună pe I/O către Frigate. Cost: ecosistem tânăr. Compensăm prin:

- versiune **exactă** în `Cargo.toml` (`laravel-rust = "=0.1.x"`), upgrade deliberat, nu la fiecare build;
- tot codul care atinge framework-ul (rute, render Inertia, auth, query builder) stă în `src/http/`, `src/routes/`, `src/models/` — restul (client Frigate, logică de timeline, sync) este Rust pur, testabil și portabil;
- plan de rezervă documentat (vezi §14): aceleași module + Axum gol, dacă un upgrade blochează.

### 3.2 De ce media și live merg prin nginx, nu prin Rust

Întrebarea firească: „dacă tot facem Rust, nu e mai rapid să servim video din Rust?". Pentru streaming, **nu** — Rust ar fi mai lent aici:

- fiecare segment HLS ar trece printr-un buffer în userspace și un task async în plus;
- s-ar pierde `sendfile`/zero-copy și `X-Accel-Redirect` (Frigate servește preview-urile prin redirect intern către nginx-ul propriu);
- aplicația ar deveni bottleneck-ul la 3–4 stream-uri 4K + 20 de utilizatori de thumbnails.

nginx + nginx-vod (deja în containerul Frigate) servesc segmentele cu `sendfile`, țin `Range` nativ și au cache de metadata. Rust rămâne pe **planul de control** — JSON, auth, sync, logică de timeline — unde contează latența și unde chiar câștigăm.

| Cale | Cine servește | Motiv |
|---|---|---|
| JSON, auth, sync, SSE | Laravel Rust | latență mică, logică tipizată |
| HLS (`/vod/`), imagini, WSS live | nginx → Frigate/go2rtc | `sendfile`, zero-copy, WebSocket, CPU ~0 în app |
| Assets statice | nginx | cache, gzip/brotli |

Rute nginx (schiță). Un **singur prefix** `/frigate/`, path-preserving — deci URL-ul din browser e exact cel Frigate, cu un prefix: `/frigate/api/events` ↔ `frigate:5000/api/events`, `/frigate/vod/...` ↔ `frigate:5000/vod/...`.

```nginx
# upgrade doar când e WebSocket, ca restul cererilor să nu primească Connection: upgrade
map $http_upgrade $connection_upgrade {
  default upgrade;
  ''      close;
}

location /frigate/ {
  limit_except GET { deny all; }        # WebSocket handshake e tot GET
  proxy_pass http://frigate:5000/;      # /frigate/<x> → /<x>
  proxy_http_version 1.1;
  proxy_set_header Host $host;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection $connection_upgrade;
  proxy_buffering off;                  # HLS, live, thumbnails
  proxy_read_timeout 3600s;             # WSS live + VOD
  proxy_cache off;                      # cache-ul e în Frigate
}

# singurul POST expus: semnalizarea WebRTC (opțional)
location = /frigate/api/go2rtc/webrtc {
  limit_except POST { deny all; }
  proxy_pass http://frigate:5000/api/go2rtc/webrtc;
  proxy_http_version 1.1;
  proxy_read_timeout 60s;
}
```

De ce un singur prefix, nu `/frigate-api/` + rewrite: HLS-ul **nu** stă sub `/api`. Frigate servește playlist-urile și segmentele la `/vod/...` (nginx-vod), iar `/api/vod/...` întoarce doar mapping-ul JSON. Un proxy `/frigate-api/ → /api/` ar da 404 la `master.m3u8`. Prefixul unic elimină și rewrite-urile, și cele două cookiere.

Autentificare fără token în JS:

1. `POST /login` la noi → handler-ul Rust cheamă `POST /api/login` la Frigate, primește JWT-ul;
2. îl resetează ca **cookie HttpOnly** `frigate_token`, `Path=/frigate`, `SameSite=Lax`, `Secure`;
3. browserul îl trimite pe `/frigate/*` (api, vod, live); nginx îl forwardează neatins; Frigate îl validează la subrequest-ul de auth;
4. la `401`, clientul cere `POST /auth/refresh`, iar serverul reface login-ul cu credențialele criptate din DB.

Rezultat: utilizatorul nu vede niciodată token-ul, iar un singur cookie acoperă API-ul, HLS-ul și WebSocket-ul de live.

> Fallback dacă Frigate rulează cu auth dezactivat (LAN): se sare peste pașii 1–4, restul arhitecturii rămâne identic.
>
> Buget de verificat în F0: 3 stream-uri live + 1 HLS VOD + 10 thumbnails/s → CPU app < 10%, CPU nginx < 30%, fără buffering peste 1 s.

### 3.3 Read model local + sync

Frigate `/api/events` paginează doar cu `offset`, nu are căutare text (search-ul semantic e opțional), nu are note/tag-uri. Pentru UI rapid:

- **backfill**: paginare pe ferestre de timp (`after`/`before`, `sort=date_asc`, `limit=100`);
- **incremental**: poll la 15–30 s cu `after = last_seen - 60` + upsert după `id`;
- **reconciliere**: sweep pe ultimele 24 h la fiecare oră (prinde evenimente modificate: `end_time`, `sub_label`, `false_positive`);
- **opțional MQTT** (faza 5): `frigate/events` pentru in-progress instant; până atunci polling + SSE către browser.

**PostgreSQL** (decizie confirmată) — motivul principal este scalarea:

- upsert batch `INSERT ... ON CONFLICT (id) DO UPDATE`, 500–1000 rânduri per tranziție;
- `pg_try_advisory_lock` pe sync, astfel încât un singur worker să scrie, chiar dacă rulezi două instanțe;
- `zones`/`data` ca `jsonb` + index GIN; căutare text pe `label`, `sub_label`, `description`, număr auto prin `tsvector` generat + GIN;
- indexuri parțiale pentru evenimente deschise (`WHERE end_time IS NULL`);
- partiționare lunară pe `start_time` doar dacă treci de ~5M rânduri (nu e nevoie în v1);
- `start_time`/`end_time` rămân `double precision` (epoch seconds, ca în Frigate); adaugi o coloană generată `started_at timestamptz` pentru rapoarte pe zile.

**Redis** (aprobat, dar nu pe calea critică):

| Utilizare | TTL / cheie |
|---|---|
| cache config camere/zone | 60 s, invalidat la schimbarea setării |
| cache `/events/summary` | 5 min |
| cache `coverage`/`timelines` | 10 s (se schimbă când apar înregistrări) |
| cache rezultate filtre fierbinți | 30 s, cheie = hash de filtre |
| rate limit login | 5/min/IP |
| leader lock sync | TTL 60 s, reînnoit |
| pub/sub pentru SSE | canal `events`, doar dacă rulezi >1 instanță |

Dacă Redis cade, aplicația continuă: cache miss, SSE local, sync cu advisory lock. Nu punem sesiuni exclusiv în Redis.

Frigate rămâne sursa de adevăr pentru media și pentru lista de evenimente; cache-ul este derivat și se poate reconstrui oricând (`laravel sync:rebuild`).

### 3.4 Inertia + JSON hibrid

| Ce | Cum |
|---|---|
| Shell, navigare, filtre în URL, back/forward | Inertia (`router.get`, `<Link>`, `usePage`) |
| Primul render al listei | props Inertia (SSR-friendly, fără flash) |
| Paginare infinită, filtre rapide, poll | `GET /api/events` + `createResource` |
| Player, coverage, media | `GET /api/events/:id/playback` + `createResource` |
| Evenimente live | SSE `/api/stream` (fallback: `usePoll` 10 s) |

Motiv: evităm dependența de `Deferred`/`InfiniteScroll`/`merge` din adapterul Solid și evităm re-render-ul întregii pagini Inertia la fiecare tastă în filtre.

### 3.5 Live view (go2rtc, fără media server nou)

Frigate rulează deja go2rtc pe `:1984`, iar nginx-ul propriu expune:

- `/live/mse/api/ws` → MSE (WebSocket, ~0.3–1 s latență, merge în orice browser modern);
- `/live/webrtc/api/ws` → WebRTC (~0.2 s, dar cere UDP/TCP 8555 accesibil);
- `/api/go2rtc/streams` → lista de stream-uri configurate și producătorii lor.

Noi expunem `/frigate/live/*` prin nginx, iar clientul folosește `video-rtc.js` din go2rtc (MIT, ~30 KB) în modul **MSE**. WebRTC rămâne toggle opțional.

- MSE implicit: un singur port WSS, fără NAT, fără TURN;
- fallback: `latest.webp` la 1 fps (ieftin) + banner „live indisponibil";
- audio pornește mut (autoplay policy), unmute la gest;
- H.265: multe camere trimit H.265, iar browserele nu decodează → definești un stream transcodat în go2rtc/Frigate sau folosești sub-stream-ul H.264; se verifică în F0 pe camera reală;
- snapshot din live: `GET /api/{camera}/latest.webp` (fără ffmpeg) sau Snapshot-ul din Frigate.

---

## 4. Model de date

```text
users              id bigserial, email citext unique, password_hash, role, created_at
frigate_servers    id, name, base_url, username, password_enc bytea, verify_tls,
                   frigate_version, is_active, last_synced_at, last_error
cameras            server_id, name, friendly_name, enabled,
                   width, height, zones jsonb, labels jsonb, updated_at
events             id text PK (id Frigate), server_id, camera, label, sub_label,
                   zones jsonb, start_time double precision, end_time double precision,
                   started_at timestamptz GENERATED, top_score, false_positive,
                   has_clip, has_snapshot, plus_id, box jsonb, data jsonb,
                   search tsvector GENERATED, created_at, updated_at
event_notes        id, server_id, event_id, user_id, body, created_at
tags               id, server_id, name, color
event_tags         event_id, tag_id
saved_views        id, user_id, name, filters jsonb, created_at
sync_cursors       server_id, camera, last_event_ts, last_full_sync_at
settings           key, value jsonb
```

Indexuri obligatorii (PostgreSQL):

```sql
CREATE INDEX idx_events_feed   ON events (server_id, camera, start_time DESC);
CREATE INDEX idx_events_label  ON events (server_id, label, start_time DESC);
CREATE INDEX idx_events_open   ON events (server_id) WHERE end_time IS NULL;
CREATE INDEX idx_events_zones  ON events USING gin (zones jsonb_path_ops);
CREATE INDEX idx_events_data   ON events USING gin (data jsonb_path_ops);
CREATE INDEX idx_events_search ON events USING gin (search);

-- plăcuțe: interogare frecventă, cardinalitate mică
CREATE INDEX idx_events_plate  ON events ((data->>'recognized_license_plate'))
  WHERE data ? 'recognized_license_plate';
```

Note:

- `start_time`/`end_time` sunt **unix seconds (float)**, exact ca în Frigate. Le păstrăm așa pentru paritate 1:1 cu API-ul; `started_at` generat din ele acoperă raportarea pe zile și fus orar.
- `zones`/`data` sunt `jsonb`; filtrarea pe zone se face cu operatorii JSONB (`zones ? 'driveway'`), nu cu scanare în memorie.
- `search` este un `tsvector` generat din `label`, `sub_label`, `data->>'description'`, `data->>'recognized_license_plate'`; căutarea liberă folosește `websearch_to_tsquery('simple', $1)` + `pg_trgm` pentru typo-uri.
- Migrări: echivalentul Laravel Rust (`database/migrations`, `laravel migrate`). Dialectul este fixat pe **PostgreSQL**; nu mai există ramură SQLite.
- Backup: `pg_dump` zilnic + WAL archiving opțional; cache-ul se poate reconstrui din Frigate, deci backup-ul acoperă doar note/tag-uri/setări (mic).

---

## 5. API-ul aplicației

### 5.1 Rute web (Inertia)

| Metodă | Rută | Pagină | Props principale |
|---|---|---|---|
| GET | `/` | redirect `/events` | — |
| GET | `/events` | `Events/Index` | `filters`, `cameras`, `labels`, `firstPage`, `counts`, `serverStatus` |
| GET | `/events/:id` | `Events/Show` | `event`, `playback`, `neighbors`, `notes`, `tags` |
| GET | `/timeline` | `Timeline/Index` | `camera`, `day`, `coverage`, `markers`, `recordingsSummary` |
| GET | `/live` | `Live/Index` | `cameras`, `streams`, `layout`, `go2rtcStatus` |
| GET | `/settings` | `Settings/Index` | `servers`, `cameras`, `syncStatus` |
| GET/POST | `/login`, `/logout` | `Auth/Login` | `errors` |

### 5.2 Rute JSON

| Metodă | Rută | Răspuns |
|---|---|---|
| GET | `/api/events` | `{ items, nextOffset, total? }` — filtre identice cu UI |
| GET | `/api/events/:id/context` | `{ prevId, nextId, mergedRange, markers }` |
| GET | `/api/events/:id/playback` | `{ hlsUrl, clipUrl, posterUrl, snapshotUrl, range, timelines, codecsCompatible, stream }` |
| GET | `/api/timeline?camera&from&to` | `{ spans, timelines, markers, unavailable }` |
| GET | `/api/live/cameras` | `{ cameras, streams, codecs, latencyMode }` — date pentru pagina live |
| GET | `/api/stream` | SSE: `event.upsert`, `event.end`, `sync.status` |
| POST | `/api/events/:id/notes` | creare notă |
| POST | `/api/events/:id/tags` | attach/detach tag |
| GET | `/api/health` | `{ app, frigate: { ok, version, latencyMs }, redis: { ok }, go2rtc: { ok } }` |
| POST | `/auth/refresh` | re-login Frigate + reset cookie |

Convenții:

- toate timpurile în **epoch seconds** (JSON number), formatarea se face în UI cu `Intl.DateTimeFormat` și timezone-ul browserului;
- erori uniforme `{ error: { code, message, details? } }`;
- `ETag` + `If-None-Match` pe `/api/events` și `/api/timeline` (coverage se schimbă rar);
- `hlsUrl` și `posterUrl`/`snapshotUrl` se construiesc **server-side**, ca path-uri absolute prin proxy: `/frigate/vod/...`, `/frigate/api/events/{id}/thumbnail.webp`. Clientul nu compune niciodată URL-uri către Frigate, ca să nu duplicăm convenția `/vod` vs `/api/vod` în două locuri. Când serverul a citit playlist-urile ca să scoată duratele (manifeste derivate din segmente și fallback-ul pe playlist-ul evenimentului), `hlsUrl` indică direct media playlist-ul (`index-v1.m3u8`): master-ul listează o singură variantă, deci browserul sare peste un request. Ferestrele derivate din `recordings/coverage` păstrează `master.m3u8`.

---

## 6. Frontend

### 6.1 Structură

```text
resources/
  views/app.html                     # root Inertia (fără vite_react_refresh)
  js/
    app.tsx                          # createInertiaApp() din inertia-adapter-solid
    ssr.tsx                          # opțional, faza 5
    layouts/AppLayout.tsx
    pages/
      Events/Index.tsx
      Events/Show.tsx
      Timeline/Index.tsx
      Live/Index.tsx
      Settings/Index.tsx
      Auth/Login.tsx
      Error.tsx
    components/
      events/{EventCard,EventGrid,FilterBar,CameraTabs,DateNavigator,EventMeta}.tsx
      player/{HlsPlayer,TimelineScrubber,EventMarkers,PlaybackControls,useVodTimeline}.ts
      live/{LiveGrid,LiveTile,CameraPicker,useGo2rtc}.ts
      ui/{Button,Select,Dialog,Toast,Skeleton}.tsx
    lib/{frigate.ts,api.ts,time.ts,ranges.ts,vod.ts,keyboard.ts,prefs.ts}
    styles/app.css
```

### 6.2 Pagina `Events/Index`

- bară de filtre: cameră (multi), label, sub-label, zonă, interval orar, scor min/max, `has_clip`, `in_progress`, căutare locală (peste cache);
- grid virtualizat (`@tanstack/solid-virtual`), carduri 16:9 cu thumbnail `webp`;
- scroll infinit; la 400 px de final se cere pagina următoare; `AbortController` la schimbarea filtrelor (debounce 250 ms);
- hover 400 ms → **implicit doar thumbnail** (fără video); opțional, din setări, `preview.gif` (un singur request, generat de Frigate cu ffmpeg) — dezactivat pe hardware slab, pentru că fiecare hover costă CPU pe Frigate;
- click → `/events/:id` cu `preserveState` pentru poziția în listă;
- URL este sursa de adevăr pentru filtre (`?camera=...&label=...&from=...`), ca back/forward și share să funcționeze.

### 6.3 Pagina `Events/Show`

Layout pe două coloane (desktop): player + timeline sus, metadate + note/tag-uri jos/dreapta. Mobile: player sticky sus, restul scroll.

- poster = `snapshot.jpg`, apoi HLS;
- „Open in timeline" → `/timeline?camera=X&at=<start>&event=<id>`;
- prev/next eveniment (din `context`), cu prefetch la manifestul vecinului în idle;
- download clip, copy link, marcare favorit.

### 6.4 Stare și date

- `createSignal`/`createStore` local; fără store global;
- `createResource` cu `source` = obiect de filtre (Solid refetch automat);
- cache LRU în memorie (20 intrări) pentru rezultate de listă și coverage;
- preferințe (layout, mute, playbackRate, cameră implicită) în `localStorage` prin `makePersisted`;
- **nu** destructura props în Solid (rupe reactivitatea) — regulă impusă în review.

### 6.5 Pagina `Live/Index`

- grilă 1×1, 2×2, 3×3; layout-ul se păstrează în preferințe;
- fiecare tile pornește stream-ul doar când e vizibil (`IntersectionObserver`), max 4 simultan;
- MSE prin `video-rtc.js`; dublu-click fullscreen; badge cu latența estimată;
- un singur tile cu audio activ (celelalte mut), ca să nu se suprapună;
- `document.visibilityState` → pauză automată când tab-ul e ascuns (economie de CPU);
- selector main/sub per cameră; fallback `latest.webp` 1 fps + banner;
- buton snapshot (`latest.webp`) și „deschide ultimul eveniment" pentru cameră;
- eroare per tile cu retry exponențial, fără să afecteze celelalte camere.

### 6.6 Performanță UI

| Buget | Țintă |
|---|---|
| LCP listă (LAN) | < 1,5 s |
| Răspuns filtrare (cache hit) | < 80 ms |
| Răspuns filtrare (server, 100 rânduri) | < 250 ms p95 |
| Scroll grid | 60 fps, fără layout shift |
| Seek la eveniment (manifest încărcat) | < 120 ms |
| Eveniment → eveniment (next) | < 150 ms |
| Live 3 camere, 5 min | CPU browser < 30%, fără dropped frames |
| Memorie tab după 30 min | < 350 MB |

Tehnici: thumbnails `loading="lazy"` + `decoding="async"` + `fetchpriority="high"` doar pe primele 4; `content-visibility: auto` pe rânduri; imagini cu dimensiuni fixe (fără CLS); virtualizare; `will-change` doar pe timeline.

---

## 7. Player-ul: seek exact și fast playback

Acesta este miezul produsului. Frigate nu expune „video la secundă X" ca fișier; expune **HLS VOD construit dintr-un interval**, plus metadate despre cum a fost realizat intervalul.

### 7.1 Moduri

| Mod | Sursă (din browser, prin proxy) | Când |
|---|---|---|
| **Event** | `/frigate/vod/event/{id}/master.m3u8?padding=5` | un singur eveniment, pagină de detaliu |
| **Range** | `/frigate/vod/{camera}/start/{s}/end/{e}/master.m3u8` | timeline, review multi-eveniment |
| **Range pinned** | `/frigate/vod/{camera}/{main\|sub}/start/{s}/end/{e}/master.m3u8` | selector HD/SD, evita discontinuități |
| **Range cu discontinuitate** | `/frigate/vod/clip/{camera}/start/{s}/end/{e}/master.m3u8` | player de detaliu cu tracking overlay |
| **Progressive fallback** | `/frigate/api/events/{id}/clip.mp4?padding=3` | **doar** download/debug — e chunked, fără `Content-Length`, deci nu e seekable |
| **Preview** | `/frigate/api/{camera}/start/{s}/end/{e}/preview.gif` | hover/scrub low-res |

> Playlist-urile stau la `/vod/`, **nu** la `/api/vod/`. `/api/vod/{camera}/start/.../end/...` (fără `master.m3u8`) întoarce mapping-ul JSON folosit de nginx-vod — util pentru verificarea timpilor, nu pentru redare.

Pentru iOS/Safari: hls.js când e suportat (MSE/ManagedMediaSource), HLS nativ doar ca fallback. `clip.mp4` nu se folosește niciodată pentru redare — documentația Frigate avertizează că Safari nu procesează fiabil mp4 progresiv, iar `clip.mp4` nu suportă oricum `Range`.

### 7.2 Un manifest pentru tot intervalul (ideea-cheie)

La deschiderea timeline-ului:

1. iei evenimentele din interval (cache local);
2. **unești** intervalele: fiecare eveniment extins cu `pad = 4 s` stânga/dreapta, intervalele cu gol ≤ `maxGap = 20 s` se contopesc;
3. tai intervalele la granițele de acoperire a înregistrărilor (`/recordings/unavailable` sau `coverage.spans`);
4. ceri **un singur** manifest pentru fiecare interval rezultat (de regulă 1–3 pe zi, nu 1 per eveniment);
5. “next event” = `video.currentTime = manifestTime(event.start_time)`. Instant.

Consecință: 20 de evenimente într-o oră = 1 manifest, 1 conexiune, 0 reload-uri. Pentru zi întreagă, împarți pe „buckets" de 1–2 h și prefetch manifestul vecin (JSON-ul de mapping e mic) în timp ce playerul cântă.

De ce buckets de maximum ~2 h: Frigate limitează un manifest la **1080 de clips** (`NGINX_VOD_MAX_CLIPS`, un clip per fișier de înregistrare). Cu segmente de 10 s asta înseamnă ~3 h; peste limită, cererea eșuează cu 500 la `master.m3u8`. 2 h lasă marjă pentru segmente mai scurte.

Alege ruta **pinned** (`/vod/{camera}/main/...`) când coverage-ul arată că intervalul e acoperit de `main`: un singur codec, fără discontinuități. Ruta `auto` amestecă `main` cu `sub` la găuri și produce `discontinuity: true` + `initialClipIndex: 1` (un `EXT-X-MAP` per clip) — hls.js îl suportă, dar schimbă codec/SPS la graniță și crește riscul de artefacte pe iOS. `auto` rămâne fallback pentru istoricul unde `main` a expirat.

### 7.3 Maparea timp de perete → timp player (fără drift)

Frigate oferă exact ce ne trebuie:

```
GET /api/{camera}/recordings/coverage?after=<s>&before=<e>&timelines=true
→ {
    spans: [{ start_time, end_time, streams: ["main"] }, ...],
    codecs_compatible: true,
    streams: { main: {...}, sub: {...} },
    timelines: {
      auto: [{ start_time, end_time, duration }, ...],   // ms
      main: [...],
      sub: [...]
    }
  }
```

`timelines.auto` este **realizarea exactă** a manifestului construit de `/vod/...` (același `plan_clip`, aceleași tăieturi pe keyframe). De aceea putem calcula offsetul în playlist fără drift:

```ts
// durata de perete a unui clip
const wallMs = (c) => (c.end_time - c.start_time) * 1000;
// lead-in-ul de keyframe (cât se reia înainte de start_time)
const leadIn = (c) => c.duration - wallMs(c);
// offsetul în playlist al unui moment t (epoch seconds)
export function manifestTime(timelines: Clip[], t: number): number {
  let acc = 0;
  for (const c of timelines) {
    if (c.duration <= 0) continue;                 // clip sărit din manifest
    if (t >= c.end_time) { acc += c.duration; continue; }
    if (t < c.start_time) return acc;              // înainte de clip (gap)
    return acc + leadIn(c) + (t - c.start_time) * 1000;
  }
  return acc;
}
```

> Guard-ul `duration <= 0` e obligatoriu: un clip sărit păstrează `start_time`/`end_time` reale, deci `leadIn` ar deveni negativ (offset înainte de începutul playlistului).

Invers (`wallTime`) se folosește pentru a afișa ora reală sub scrubber. La seek-ul pe eveniment adăugăm un mic cushions (`+0.35 s`) ca să nu aterizăm pe lead-in-ul de dinaintea evenimentului.

> Detaliu important: `duration` include lead-in-ul, deci `Σ duration` reproduce exact timpul playlistului, iar la granițe offsetul face un mic „step" (se reia < 1–2 s). Este exact ce face și UI-ul Frigate; fără această corecție, marcajele deraiază cu secunde bune după 10–20 de segmente.

Verificare încrucișată gratuită: `GET /api/vod/{camera}/start/{s}/end/{e}` la Frigate (prin proxy: `/frigate/api/vod/...`, fără `/master.m3u8`) întoarce JSON-ul de mapping cu `durations` (ms, per clip) și `sequences[0].clips[i].clipFrom` — produse de același `plan_clip`, deci trebuie să fie identice cu `timelines.auto`. În dev/test comparăm cele două; dacă diferă, e un bug de versiune și preferăm mapping-ul (e exact ce servește nginx). Un clip cu `duration: 0` în `timelines` înseamnă „sărit din manifest" — nu contribuie la timpul playlistului.

### 7.4 Marcaje și scrubber

- marcaje = evenimente, colorate după label; lățimea = `end_time - start_time`;
- zone fără înregistrare = hașurate, din `unavailable` / `spans`;
- click pe marcaj → seek; drag pe scrubber → preview;
- `requestAnimationFrame` pentru playhead, nu `timeupdate` (are ~4 Hz);
- afișare `HH:MM:SS` + „−12 s / +37 s" față de evenimentul curent.

### 7.5 Thumbnails la scrub (rapid, dar ieftin)

Frame-urile istorice se cer la `GET /api/{camera}/recordings/{ts}/snapshot.jpg?height=160`, dar fiecare request pornește un ffmpeg → **nu** se face la fiecare pixel de drag.

Strategie:

1. debounce 120 ms pe drag;
2. limită de 2 request-uri concurente, restul în coadă cu prioritizare pe ultima poziție;
3. LRU client (300 imagini) + `AbortController` pentru cele depășite;
4. prefetch la `playhead ± 10 s` din 2 în 2 secunde, în idle (`requestIdleCallback`);
5. fallback: dacă răspunsul e 404/500 (înregistrarea a expirat), arată thumbnail-ul evenimentului celui mai apropiat.

Alternativă mai ieftină (faza 3, opțional): `GET /api/preview/{file_name}/thumbnail.jpg` din cadrele de preview cache-uite — necesită indexarea numelor de fișiere din `/cache/preview_frames`, deci doar dacă măsurăm că snapshot-urile sunt prea scumpe.

### 7.6 Configurație hls.js

```ts
const hls = new Hls({
  enableWorker: true,
  lowLatencyMode: false,          // VOD, nu live
  backBufferLength: 90,           // rewind rapid în review
  maxBufferLength: 10,            // ca UI-ul Frigate: seek-ul nu așteaptă un buffer mare
  maxBufferSize: 20 * 1000 * 1000,
  startPosition: startAt,         // intră direct la eveniment, fără seek după load
  abrEwmaDefaultEstimate: 5_000_000,
});
```

- `startPosition` în config (nu `startLoad()` după `MANIFEST_PARSED`) — hls.js pornește direct la poziția cerută;
- **schimbarea sursei = instanță nouă**: la `next/prev` sau la schimbarea ferestrei, distruge și recreează `Hls` (altfel `startPosition` nu se aplică). Păstrează `playbackRate` și `muted` peste recreare;
- `backBufferLength: 90` = cel mai important pentru „seek înapoi instant" în sesiuni de review;
- `video.playbackRate` 0.5–4× funcționează pe VOD;
- `discontinuity`: Frigate îl setează automat când se amestecă codecuri/stream-uri; `codecs_compatible=false` din coverage ne spune să preferăm ruta pinned `main` sau să împărțim intervalul la granița de stream;
- `error` handling: `NETWORK_ERROR` → `startLoad()` cu backoff (max 2); `MEDIA_ERROR` → `recoverMediaError()` o dată; coduri `BUFFER_INCOMPATIBLE_CODECS`/`BUFFER_ADD_CODEC` → nu reîncerca, scade la `sub` sau afișează eroare;
- pe iOS: **preferă hls.js** dacă `Hls.isSupported()` (iOS 17.1+ are ManagedMediaSource); HLS nativ doar ca fallback, fiindcă seek-ul nativ pe VOD e imprecis (Frigate dezactivează explicit HLS nativ din acest motiv).

### 7.7 Moduri de redare

| Mod | Comportament |
|---|---|
| **Single** | joacă doar evenimentul; la sfârșit pauză |
| **Review** | la `t > event.end + 2 s` sare la următorul eveniment; sare peste gap-uri |
| **Continuous** | redă tot intervalul, fără sări; viteza 1×/2×/4× |
| **Loop event** | reluare automată, util pentru verificare |

Scurtături: `Space` play/pause, `←/→` ±5 s, `Shift+←/→` ±30 s, `[`/`]` prev/next event, `,`/`.` cadru cu cadru (când e pauză), `F` fullscreen, `M` mute, `1–4` viteza.

### 7.8 Snippet de player (Solid)

```tsx
import Hls from 'hls.js';
import { createEffect, onCleanup } from 'solid-js';

export function HlsPlayer(props: {
  src: string;
  startAt?: number;
  onReady?: (video: HTMLVideoElement, hls?: Hls) => void;
}) {
  let video!: HTMLVideoElement;

  // efect (nu onMount): la schimbarea sursei recreăm instanța, ca startPosition să se aplice
  createEffect(() => {
    const src = props.src;            // tracked
    const startAt = props.startAt;

    if (!Hls.isSupported()) {
      // fallback: HLS nativ (iOS < 17.1); seek imprecis, dar funcțional
      video.src = src;
      props.onReady?.(video);
      return;
    }

    const hls = new Hls({
      enableWorker: true,
      backBufferLength: 90,
      maxBufferLength: 10,
      maxBufferSize: 20 * 1000 * 1000,
      startPosition: startAt,
    });
    hls.on(Hls.Events.ERROR, (_e, data) => {
      if (!data.fatal) return;
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
      else hls.startLoad();
    });
    hls.on(Hls.Events.MANIFEST_PARSED, () => props.onReady?.(video, hls));
    hls.loadSource(src);
    hls.attachMedia(video);
    onCleanup(() => hls.destroy());
  });

  return <video ref={video} playsinline muted preload="metadata" />;
}
```

---

## 8. Sync & live

### 8.1 Worker

Un `tokio::spawn` la boot (sau comandă `laravel sync:run`), cu:

```
loop {
  refresh_config (60 s)          // camere, zone, labels
  incremental_events (15 s)      // after = max(start_time) - 60
  reconcile_last_24h (1 h)
  publish SSE diff
}
```

- upsert idempotent (`ON CONFLICT (id) DO UPDATE`) — un eveniment poate fi revizuit de mai multe ori;
- `reqwest::Client` partajat, `timeout(connect 3s, total 15s)`, retry 2× pe 5xx/timeout cu jitter;
- backoff exponențial când Frigate e jos; starea apare în `/api/health` și în UI (banner „Frigate indisponibil, date din cache");
- leadership: `pg_try_advisory_lock(hash(server_id))` în Postgres; dacă ai mai multe instanțe, în plus un lock Redis cu TTL 60 s, reînnoit (fast fail dacă Redis e jos → revine la advisory lock);
- batch-uri de 500–1000 rânduri, o singură tranzacție per batch; la eroare, rollback și reîncercare cu backoff, fără a bloca restul camerelor.

### 8.2 SSE

`GET /api/stream` → `text/event-stream`, `tokio::sync::broadcast`:

```
event: event.upsert
data: {"id":"...","camera":"...","label":"person","start_time":...,"end_time":null,...}

event: sync.status
data: {"ok":true,"lastSync":...}
```

- keep-alive `: ping` la 15 s;
- nginx: `proxy_buffering off; proxy_read_timeout 3600s; X-Accel-Buffering: no`;
- o singură instanță: `tokio::sync::broadcast` local; mai multe instanțe: publici diff-ul în Redis pub/sub, fiecare instanță îl reemite clienților ei;
- client: `EventSource`, reconectare automată, update în store fără refetch;
- dacă SSE nu e disponibil → `usePoll(10000, { only: [...] })`.

---

## 9. Securitate

| Subiect | Decizie |
|---|---|
| Credențiale Frigate | criptate AES-GCM cu `APP_KEY`, niciodată în props/JSON/loguri |
| Token Frigate | doar cookie HttpOnly `frigate_token`, `Path=/frigate`, `SameSite=Lax`, `Secure` |
| Sesiune app | cookie HttpOnly + CSRF pe rute mutante |
| Login | rate limit (5/min/IP), mesaje generice, fără user enumeration |
| CSP | `default-src 'self'; media-src 'self' blob:; worker-src 'self' blob:; img-src 'self' data: blob:; connect-src 'self' ws: wss:` |
| Live | `/frigate/live/*` doar `GET` + WebSocket; nu expunem UI-ul go2rtc sau endpoint-urile de admin; WebRTC doar în LAN/VPN (portul 8555 nu se publică fără TURN/auth) |
| Limite live | max 4 stream-uri simultane per tab, pauză pe tab ascuns; un singur audio activ |
| Headere | HSTS, `X-Content-Type-Options`, `Referrer-Policy: same-origin`, `Permissions-Policy` minimal |
| Proxy | doar `GET`/`HEAD` prin `/frigate/` (excepție: `POST /frigate/api/go2rtc/webrtc` dacă activezi WebRTC); utilizatorul Frigate e **viewer**, nu admin — rolul îl impune Frigate, nu nginx |
| Path traversal | nu construim niciodată path-uri Frigate din input brut; doar `id`/`camera` validate |
| Audit | log `user_id`, `event_id`, acțiune, IP pentru note/tag/ștergeri |

Important: proxy-ul permite doar `GET`/`HEAD`. Astfel browserul nu poate crea/șterge evenimente în Frigate, chiar dacă are cookie-ul. `/api/config` **este** accesibil (e nevoie de lista de camere/zone), dar cu rol `viewer` Frigate redactează secretele (parole go2rtc etc.).

---

## 10. Testare

### 10.1 Rust

- unit: `ranges::merge` (pad, gap, clamp, DST), `vod::manifest_time` (lead-in, gap, granițe, **clip cu `duration: 0`**), maparea filtrelor → query params, URL builder media (`/frigate/vod/...` vs `/frigate/api/...`);
- integrare cu **wiremock** (frigate fals): listare, paginare, 404, 500, timeout, upsert idempotent;
- Inertia: `assert_inertia().component("Events/Index").has("cameras")...`;
- contract: fixtures JSON capturate din Frigate 0.18 real, în `tests/fixtures/frigate/` (events listă/detaliu, summary, coverage, vod mapping);

### 10.2 Frontend

- Vitest: `manifestTime`/`wallTime` (proprietatea `wallTime(manifestTime(t)) ≈ t`), merge-ul de intervale, formatare timp, URL builders;
- Testing Library (Solid): filtre, grid, empty state, keyboard;
- Playwright: flux complet împotriva unui Frigate local (sau demo.frigate.video) — listă → detaliu → play → next event → timeline seek;
- live: 4 tile-uri pornesc doar când sunt vizibile, pauză pe `visibilitychange`, un singur audio activ, retry per tile.

### 10.3 Manual / acceptance pentru video

1. Deschide un eveniment; play pornește în < 1 s.
2. Click pe marcajul de la 40 min în timeline → primul cadru este în intervalul ±0,5 s față de `start_time`.
3. „Next event" de 20 de ori → fiecare salt < 150 ms, fără reload de manifest.
4. Seek înapoi 30 s → redă din buffer, fără re-fetch.
5. 4× → audio/video sincron, fără stall peste 2 s.
6. Zi cu gap-uri → review sare peste gap, fără să încerce segmentul lipsă.
7. Safari iOS → hls.js dacă e suportat, altfel HLS nativ; niciodată `clip.mp4`.

### 10.4 Manual / acceptance pentru live

8. 4 camere în grilă 2×2 → toate pornesc în < 2 s, latență MSE < 1,5 s.
9. Tab ascuns 2 min → stream-urile se opresc; la revenire repornesc automat.
10. O cameră cade → doar tile-ul ei arată eroare, restul continuă; retry reușește la revenire.
11. Camera H.265 → fie stream transcodat, fie fallback clar în UI (nu ecran negru).

---

## 11. DevOps

`docker-compose.yml` (schiță):

```yaml
services:
  app:
    build: .
    env_file: .env
    depends_on:
      postgres: { condition: service_healthy }
      redis: { condition: service_started }
    volumes: ["./storage:/app/storage"]
    expose: ["8080"]

  nginx:
    image: nginx:alpine
    ports: ["8443:443"]
    volumes:
      - ./deploy/nginx.conf:/etc/nginx/conf.d/default.conf:ro
      - ./deploy/certs:/etc/nginx/certs:ro
    depends_on: [app]

  postgres:
    image: postgres:16-alpine
    environment:
      POSTGRES_DB: frigate_monitor
      POSTGRES_USER: frigate_monitor
      POSTGRES_PASSWORD: ${DB_PASSWORD}
    volumes: ["pgdata:/var/lib/postgresql/data"]
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U frigate_monitor"]
      interval: 5s
      retries: 10

  redis:
    image: redis:7-alpine
    command: ["redis-server", "--maxmemory", "256mb", "--maxmemory-policy", "allkeys-lru"]
    expose: ["6379"]

volumes:
  pgdata:

# frigate rulează separat (host sau alt compose), accesibil ca frigate:5000
```

nginx (bucățile care contează; `map` stă la nivel `http`, restul în `server`):

```nginx
map $http_upgrade $connection_upgrade {
  default upgrade;
  ''      close;
}

server {
  # ... TLS, HSTS ...

  location / {
    proxy_pass http://app:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
  }

  # SSE: fără buffering, timeout lung
  location = /api/stream {
    proxy_pass http://app:8080;
    proxy_http_version 1.1;
    proxy_set_header Connection "";
    proxy_buffering off;
    proxy_read_timeout 3600s;
  }

  # Frigate: api (JSON/imagini/mapping) + vod (HLS) + live (WSS), un singur prefix
  location /frigate/ {
    limit_except GET { deny all; }
    proxy_pass http://frigate:5000/;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    proxy_buffering off;
    proxy_read_timeout 3600s;
    proxy_cache off;
  }

  location = /frigate/api/go2rtc/webrtc {
    limit_except POST { deny all; }
    proxy_pass http://frigate:5000/api/go2rtc/webrtc;
    proxy_http_version 1.1;
    proxy_read_timeout 60s;
  }

  # assets cu hash → cache lung
  location /assets/ {
    proxy_pass http://app:8080;
    add_header Cache-Control "public, max-age=31536000, immutable";
  }
}
```

Build: `npm ci && npm run build` → `cargo build --release` → binar + `public/` + `resources/views` + `storage`. Migrări la startup sau pas separat în CI. Logs: `tracing` JSON, correlation id per request.

---

## 12. Plan pe faze

Estimări pentru **1 dezvoltator**, ~6 h/zi. Sunt conservative intenționat.

### Faza 0 — Spike tehnic (3 zile) 🔴 blocantă

Scop: demonstrezi că stack-ul funcționează înainte de a construi.

- [ ] `laravel new frigate-monitor --rust`
- [ ] înlocuiește React cu Solid: `solid-js`, `vite-plugin-solid`, `@solidjs/meta`, `inertia-adapter-solid`
- [ ] `vite.config.ts`: `solid({ ssr: true })` + plugin Inertia cu `frameworks: inertiaSolidFramework`
- [ ] `tsconfig.json`: `jsx: preserve`, `jsxImportSource: solid-js`
- [ ] `resources/views/app.html`: scoate `vite_react_refresh()`, păstrează `{{ inertia }}` și `{{ vite(...) }}`
- [ ] pagină `Events/Index` care afișează 10 evenimente reale de la Frigate (sau demo.frigate.video)
- [ ] un player HLS cu `/frigate/vod/event/{id}/master.m3u8` care pornește (playlist-ul e la `/vod/`, **nu** la `/api/vod/`)
- [ ] un interval de 2 h prin `/vod/{camera}/start/.../end/.../master.m3u8` (verifică limita de 1080 clips și durata de încărcare a manifestului)
- [ ] `timelines.auto` din `coverage` vs `durations` din mapping-ul `/api/vod/...` — trebuie identice; dacă nu, planul de seek se recalibrează înainte de F3
- [ ] verifică: HMR, `npm run build`, `cargo run --release`, `Link`, `usePage`, back/forward

**Exit:** o pagină Solid + Inertia + date reale + video care pornește, în dev și în build. Dacă `inertia-adapter-solid` nu se integrează cu Vite plugin-ul Laravel Rust, decizie imediată: adapter manual (`resolve`/`setup`) sau revenire la React pentru shell și Solid doar în insule (nu recomandat).

### Faza 1 — Fundație + Postgres/Redis (6 zile)

- [ ] structură proiect, `.env`, config tipizat
- [ ] compose local: Postgres 16 + Redis 7 + Frigate
- [ ] DB + migrări + modele (`events`, `cameras`, `servers`, `users`), indexuri JSONB/FTS
- [ ] auth (login local + login Frigate + cookie `frigate_token`)
- [ ] `FrigateClient`: reqwest pooled, timeout, retry, erori tipizate, modele serde
- [ ] nginx same-origin + `/frigate/` (api + vod + live, GET + WS), testat cu un playlist HLS, un segment, un thumbnail și un WSS
- [ ] layout + design tokens + componente UI de bază
- [ ] CI: `cargo fmt --check`, `clippy -D warnings`, `cargo test`, `tsc --noEmit`, `vitest`

**Exit:** login funcțional, `/api/health` arată Frigate + Redis + go2rtc OK, un clip HLS redă prin proxy, un WS de live se conectează.

### Faza 2 — Evenimente (8 zile)

- [ ] `GET /events` cu filtre în URL + primul render din props
- [ ] `GET /api/events` cu paginare, sortare, filtre; indexuri
- [ ] grid virtualizat + scroll infinit + skeletons + empty/error states
- [ ] `Events/Show`: metadate, snapshot, clip, prev/next
- [ ] thumbnails webp, hover preview
- [ ] căutare locală (label/sub-label/zonă/notă)
- [ ] keyboard nav în grid

**Exit:** 10.000 de evenimente în cache; filtrare < 250 ms; scroll 60 fps.

### Faza 3 — Player & timeline (10 zile)

- [ ] `HlsPlayer` + `useVodTimeline` (coverage + `manifestTime`)
- [ ] `Timeline/Index`: scrubber, marcaje, gap-uri, zoom pe zi/oră
- [ ] merge de intervale + manifest per interval + prefetch vecin
- [ ] thumbnails la scrub (debounce, coadă, LRU)
- [ ] moduri Single/Review/Continuous/Loop + viteze
- [ ] scurtături tastatură, fullscreen, PiP
- [ ] fallback `clip.mp4` + Safari HLS

**Exit:** toate cele 7 teste de acceptance video din §10.3.

### Faza 4 — Live view (5 zile)

- [ ] `Live/Index` + grilă 1/4/9, layout persistat
- [ ] `useGo2rtc` + `video-rtc.js` (MSE), attach/detach per tile
- [ ] lazy mount + pauză pe tab ascuns + max 4 stream-uri
- [ ] selector main/sub, un singur audio activ, dublu-click fullscreen
- [ ] fallback `latest.webp` + erori per tile + retry cu backoff
- [ ] verificare H.265 pe camera reală; stream transcodat dacă e nevoie

**Exit:** testele 8–11 din §10.4.

### Faza 5 — Sync & evenimente live (5 zile)

- [ ] backfill + incremental + reconciliere (upsert idempotent)
- [ ] SSE + reconectare + fallback polling + Redis pub/sub (opțional)
- [ ] in-progress events (badge „LIVE", refresh thumbnail)
- [ ] cache config camere/zone/labels + selector
- [ ] banner stare sync / Frigate down

**Exit:** eveniment nou apare în UI < 3 s de la închidere; sync-ul supraviețuiește la restart Frigate.

### Faza 6 — Polish & deploy (6 zile)

- [ ] settings (servere, camere, retenție cache), saved views
- [ ] note + tag-uri
- [ ] i18n RO/EN (mesaje + date)
- [ ] a11y: focus visible, contrast, ARIA pe player/scrubber/live, `prefers-reduced-motion`
- [ ] export (clip, JSON), share link
- [ ] Docker compose complet (app + nginx + Postgres + Redis) + backup + runbook
- [ ] metrici: `tracing` + endpoint `/metrics` (opțional)

**Total: ~43 zile lucrătoare (8–10 săptămâni calendaristic).**
**MVP utilizabil (F0–F4 + sync simplu la 30 s): ~34 zile.**

---

## 13. Milestones & demo-uri

| Milestone | Conținut | Demo |
|---|---|---|
| M0 (ziua 3) | spike | „uite Solid + Inertia + video" |
| M1 (ziua 9) | fundație | login + health + un clip + un WS live |
| M2 (ziua 17) | listă | 10k evenimente, filtre, căutare |
| M3 (ziua 27) | player | seek exact, next/prev, timeline |
| M4 (ziua 32) | live | 4 camere MSE, latență < 1,5 s |
| M5 (ziua 37) | sync | eveniment nou în 3 s |
| M6 (ziua 43) | release | compose, backup, runbook |

---

## 14. Riscuri și mitigări

| # | Risc | Prob. | Impact | Mitigare |
|---|---|---|---|---|
| 1 | Laravel Rust 0.x schimbă API | mare | mediu | versiune fixată; izolare framework; upgrade lunar pe branch; fallback Axum |
| 2 | `inertia-adapter-solid` nu are o funcție de care depindem | mediu | mediu | folosim doar nucleul; JSON pentru date; spike în F0 |
| 3 | Vite plugin Inertia + Solid nu se combină în scaffold-ul Rust | mediu | mare | F0 blocantă; variantă manuală `resolve`/`setup` |
| 4 | Seek-ul HLS deraiază la granițe de clip | mediu | mare | `realized_timelines` + formula cu lead-in; test de proprietate `wallTime(manifestTime(t))` |
| 5 | `recordings/{ts}/snapshot.jpg` e prea scump pentru scrub | mediu | mediu | debounce + coadă + LRU + prefetch; fallback pe preview frames |
| 6 | Upgrade minor în 0.18 schimbă comportament | mediu | mediu | pin exact `0.18.x`; fixtures contract în CI; upgrade conștient, nu automat |
| 7 | Auth Frigate (JWT) expiră în timpul redării | mediu | mic | refresh la 401 + reîncercare o dată, fără întreruperea playerului |
| 8 | Config greșită de proxy strică redarea (buffering, prefix greșit, playlist sub `/api`) | mediu | mare | `proxy_buffering off`; `/frigate/` path-preserving; smoke test în CI: playlist de la `/vod/`, un segment, un thumbnail, un WSS |
| 9 | Memorie/CPU pe grid mare | mediu | mic | virtualizare, thumbnails lazy, limită de cache |
| 10 | Dependență de un singur contributor la adapter | mic | mediu | pin commit/tag; cod de integrare sub 100 de linii; putem fork-ui |
| 11 | Live H.265 nu decodează în browser | mare | mediu | detectare codec în F0; stream transcodat sau sub-stream H.264; fallback `latest.webp` cu mesaj clar |
| 12 | WebSocket prin proxy / auth subrequest | mediu | mare | test WSS în F1; `Upgrade` + `Connection: upgrade`; cookie Path corect; log pe 401 |
| 13 | WebRTC blocat de NAT | mediu | mic | MSE implicit; WebRTC doar LAN/VPN, fără TURN în v1 |
| 14 | Operare Postgres/Redis (backup, memorie) | mediu | mediu | healthchecks, `pg_dump` zilnic, `maxmemory` pe Redis, Redis nu e critic |
| 15 | Manifest prea lung → 1080 clips depășiți, `/vod` întoarce 500 | mediu | mediu | ferestre de 1–2 h; numără `spans` înainte și împarte; fallback la fereastră mai mică |
| 16 | Amestec `main`/`sub` în același manifest → discontinuități și artefacte | mediu | mediu | preferă ruta pinned `/vod/{camera}/main/...` când coverage-ul o permite; `auto` doar pentru istoric |

---

## 15. Decizii confirmate (2026-12-05)

| # | Decizie | Consecință în plan |
|---|---|---|
| 1 | **single-household** | fără multi-tenant; un singur `frigate_server` activ; auth simplu (1–3 utilizatori); cookie `Path=/frigate` |
| 2 | **Frigate 0.18** | fără ramură 0.16; `coverage`/`timelines` garantate; verificare `/api/version` la boot |
| 3 | **PostgreSQL 16** | JSONB + FTS + advisory locks; partiționare opțională peste ~5M rânduri |
| 4 | **Redis 7** | cache, locks, rate limit, pub/sub; degradare grațioasă, nu e pe calea critică |
| 5 | **live view** | MSE implicit prin go2rtc, WebRTC opțional, fără media server nou |
| 6 | **nginx pentru media/live** | Rust doar pe planul de control; buget de CPU verificat în F0 |

Rămase deschise, cu default propus (se pot schimba oricând, nu blochează F1):

- **limbă UI**: RO + EN din F6 (mesaje externalizate de la început);
- **retenție cache**: 180 zile metadate, fără fișiere media (Frigate le gestionează);
- **deployment**: același host cu Frigate, compose alături, acces prin LAN/VPN (fără expunere publică în v1);
- **număr utilizatori**: 1–3 (familie), fără roluri complexe.

---

## 16. Primii pași concreți

```bash
# 0. repo (încă nu există)
git init && git add -A && git commit -m "docs: plan + Frigate API reference"

# 1. schelet
laravel new frigate-monitor --rust
cd frigate-monitor

# 2. frontend
npm i solid-js hls.js @tanstack/solid-virtual
npm i -D vite-plugin-solid @solidjs/meta inertia-adapter-solid
# video-rtc.js din go2rtc se copiază în resources/js/vendor/

# 3. servicii locale (Postgres + Redis)
docker compose up -d postgres redis

# 4. env + migrări + dev
#    DB_URL=postgres://frigate_monitor:...@localhost:5432/frigate_monitor
#    REDIS_URL=redis://localhost:6379
laravel migrate
laravel dev
```

Ordinea de lucru în F0:

1. `vite.config.ts` + `tsconfig.json` + `app.tsx` (Solid);
2. o pagină statică `Events/Index` randată prin `inertia::render`;
3. `FrigateClient::events()` + afișare 10 carduri;
4. player HLS pe `/frigate/vod/event/{id}/master.m3u8` (playlist-ul e la `/vod/`, nu la `/api/vod/`);
5. un tile live pe `/frigate/live/mse/api/ws` (WSS prin nginx);
6. `npm run build && cargo run --release` — totul trebuie să meargă și în build.

Dacă pașii 1–2 reușesc, restul planului este execuție. Dacă nu, pierdem 2 zile, nu 2 săptămâni.

---

## Anexă — referințe

- Frigate API events: <https://docs.frigate.video/integrations/api/events-events-get>
- Frigate live/restream (go2rtc): <https://docs.frigate.video/configuration/live> · <https://docs.frigate.video/configuration/restream>
- nginx-vod-module (HLS, `vod_*`): <https://github.com/kaltura/nginx-vod-module>
- Sursa Frigate (query params, răspuns, media, coverage, VOD): `frigate/api/event.py`, `frigate/api/media.py`, `frigate/api/record.py`, `frigate/api/camera.py`, `frigate/util/recording_coverage.py`
- Laravel Rust: <https://laravel.com/rust/docs> · Inertia: <https://laravel.com/rust/docs/inertia>
- Inertia v3: <https://inertiajs.com/docs/v3>
- Adapter Solid: <https://github.com/iksaku/inertia-adapter-solid>
- Detalii API consolidate: [`docs/frigate-api.md`](docs/frigate-api.md)
