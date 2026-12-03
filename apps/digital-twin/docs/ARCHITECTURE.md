# Architecture

YASH TwinOps is a **web-based digital twin** of a manufacturing network.
It shows a 3D globe of all sites, drills down to a country map of plants,
and then to a live 3D model of a factory floor whose machines report
sensor readings, alerts and KPIs.

One Node.js process serves everything: the web page, the REST API and a
built-in sensor simulator. Data lives in a single SQLite file. No build
step, no cloud services, **no internet needed at runtime**.

---

## 1. Big picture

```mermaid
flowchart LR
  subgraph Browser
    UI["index.html<br/>script.js · js/theme.js"]
    CFG["config/app-config.js"]
    LIBS["vendor/<br/>three · globe.gl · chart.js · draco · fonts"]
  end
  subgraph "Node.js (backend/)"
    API["server.js<br/>Express REST API"]
    AUTH["auth.js<br/>scrypt + bearer tokens"]
    SIM["Simulators<br/>(timers in server.js)"]
    DB[("SQLite<br/>data/showroom.db")]
  end
  EXT["External pushers<br/>SensorSim / MQTT / OPC UA bridge"]

  CFG --> UI
  LIBS --> UI
  UI -- "fetch /api/*" --> API
  API --> AUTH
  API <--> DB
  SIM --> DB
  EXT -- "POST /api/ingest/reading<br/>POST /ingest" --> API
```

## 2. Screens (navigation levels)

| Level | Screen | What you see | Main code |
|---|---|---|---|
| 1 | **Global view** | 3D globe, country pins, plant markers, data-link arcs, Tour, background picker | `script.js` → `init3DGlobe()` |
| 1.5 | **Regional view** | Searchable plant list, interactive map (real positions, layers, zoom), plant snapshot (live/ref KPIs, alerts, assets), compare, KPI strip | `js/region-view.js` (`RegionView.open()`) |
| 2 | **Plant showroom** | Each plant's own drag-and-drop 3D factory, live sensor colours, side dashboard | the main IIFE in `script.js` (`loadSceneForPlant()`) |
| — | Dashboard tabs | Assets, Sensors, Alerts, Analytics, Reports, Users, Roles, Data Sources (left nav rail) | `script.js` (dashboard section) |

Switching levels is done by `switchHierarchyLevel('map' | 'region' | 'plant')`.
The globe stops rendering while it is hidden to save GPU.

## 3. Folder layout

```
backend/
  server.js        Express app: REST API, simulators, static file serving
  db.js            SQLite schema, migrations and seed data (node:sqlite)
  auth.js          Password hashing, sessions, requireAuth / requireAdmin
  routes/          New API routes (health.js); grow here, not in server.js
  middleware/      Express middleware (login-rate-limit.js)
  test/            Automated API tests — run `npm test`
  data/            showroom.db (created on first run, git-ignored)
  uploads/custom/  Legacy user-uploaded .glb files
frontend/
  public/          Everything the browser loads
    index.html     Page markup
    style.css      Main styles (uses CSS variables / theme tokens)
    globe.css      Globe, backgrounds, picker, theme toggle styles
    script.js      All UI logic (3D scene, globe, dashboard)
    splash.css     Startup splash screen
    config/        app-config.js  ← edit this for look & feel
    js/            theme.js       ← applies config + light/dark mode
                   splash.js      ← hides the startup splash when ready
    vendor/        Local copies of third-party libraries and fonts
    assets/
      models/      Factory .glb models
      globe/       Globe textures and starfield
      maps/        Country outline SVGs + projections.js (plant positions)
  components/      UI drafts not yet wired into the app
docs/              You are here
tools/             One-off helper scripts (not used at runtime)
```

## 4. Backend

* **Express 4** app in `server.js`. All endpoints are under `/api`. The full
  list is in [FEATURES_AND_API.md](FEATURES_AND_API.md#backend-api).
* **SQLite** via Node's built-in `node:sqlite` (Node ≥ 22.5). Main tables:

  | Area | Tables |
  |---|---|
  | Scene | `nodes`, `relationships`, `plants` |
  | Accounts | `users`, `sessions` |
  | Asset catalogue | `custom_assets`, `asset_details`, `parts` |
  | Sensors | `sensor_config`, `sensor_readings`, `sensor_sources`, `sensor_catalog`, `part_sensor_config`, `part_sensor_readings`, `part_sensor_map`, `sensor_history` |
  | Operations | `alerts`, `oee_daily`, `settings` |

* **Simulators** (timers in `server.js`): part and node sensor random-walks,
  OEE roll-up every minute, history trimmed to 14 days every hour. Real
  devices replace simulated values by pushing to the ingest endpoints.
* **Sites** (`routes/sites.js`): each globe site (alpha…sigma) is a root row in
  `plants` with a `site_key`. Machines belong to a site via `nodes.plant_id`
  (directly or through a bay); machines with no plant belong to the HQ site.
  `GET /api/sites/live` and `GET /api/sites/:key` return per-site machines,
  alerts and OEE (+7-day trend from `plant_oee_daily`, written every minute).
  Sites without machines return `live: false`; the UI then shows reference
  figures labelled REF.
* **Per-plant scenes**: `GET /api/state?site=<key>` returns one plant's machines and
  links; `POST /api/nodes` takes `site`; `DELETE /api/state?site=<key>` clears one
  plant. The frontend swaps scenes with `loadSceneForPlant()` (local unload only,
  nothing is deleted) when you enter another plant.
* **Health**: `GET /api/health` (status, version, uptime, DB check).
* **Tests**: `npm test` starts the server on a free port with a temporary
  database (`DB_PATH`) and runs `backend/test/*.test.js` with `node:test`.
* **Auth**: failed sign-ins are rate-limited per IP + username
  (`middleware/login-rate-limit.js`). Passwords are scrypt-hashed, random 32-byte bearer tokens stored in
  `sessions` (7-day expiry). Roles: `admin`, `user`; anonymous = read-only.

## 5. Frontend

* Plain HTML/CSS/JS, no framework, no bundler. Scripts load in this order:
  1. `config/app-config.js` defines `window.APP_CONFIG`.
  2. `js/theme.js` turns config into CSS variables, picks light/dark,
     and exposes `window.AppTheme`.
  3. `js/splash.js` shows the logo splash until the page and globe are ready.
  4. *(end of `<body>`, so they don't block the splash)* `vendor/*`: Chart.js,
     globe.gl, Three.js r128 and its loaders.
  5. `script.js`: the application. It fires `app:globe-ready` when the
     globe has drawn.
* **Polling**: live readings every 3–4 s, alert badge every 8 s.
* **3D**: Three.js r128 for the factory (GLTF + Draco models); globe.gl
  (it bundles its own Three.js) for the globe. The two never share a scene.

### Theming

```mermaid
flowchart LR
  A["app-config.js<br/>colors.light / colors.dark"] --> B["theme.js<br/>injects :root[data-theme] vars"]
  B --> C["style.css / globe.css<br/>use var(--token)"]
  B --> D["AppTheme.onChange()"]
  D --> E["Globe textures + background"]
  D --> F["3D scene colours"]
  D --> G["Chart.js colours"]
```

* The `<html data-theme="light|dark">` attribute drives all CSS.
* A user's choice is saved in the browser's `localStorage`. The default
  comes from config.
* Colours must use tokens (`var(--surface)`, `var(--text)`, …), never
  hex values for neutral colours. See [CODING_STANDARDS.md](CODING_STANDARDS.md).

## Offline-first

Nothing is loaded from the internet:

| What | Local path | Source / licence |
|---|---|---|
| Three.js r128 + GLTFLoader + DRACOLoader | `vendor/three/` | npm `three@0.128.0`, MIT |
| Draco decoder (wasm) | `vendor/draco/` | npm `three@0.128.0`, Apache-2.0 |
| globe.gl 2.46.2 | `vendor/globe.gl/` | npm, MIT |
| Chart.js 4.6.2 | `vendor/chart.js/` | npm, MIT |
| Inter, Space Grotesk, JetBrains Mono | `vendor/fonts/` | npm `@fontsource/*`, OFL-1.1 |
| Globe textures + starfield | `assets/globe/` | npm `three-globe@2.45.7` examples (NASA imagery), MIT |
| Milky Way panorama | `assets/globe/milky-way.jpg` | Gaia EDR3 render by Kevinmloch, via npm `astraeus-data`, **CC BY-SA 4.0** (credit shown on screen; see `assets/globe/CREDITS.md`) |
| Country outlines | `assets/maps/` | Generated from Natural Earth via `tools/generate-country-maps.mjs`, public domain |

Licence texts are in `frontend/public/vendor/licenses/`.

To upgrade a library: download the new file from npm, replace it in
`vendor/`, update the version in this table, and test the globe and
showroom pages.

## 6. Security notes

* Change the default admin password (`admin` / `admin123`) on first run,
  or set `ADMIN_USERNAME` / `ADMIN_PASSWORD` before the first start.
* Set `SENSOR_INGEST_KEY`, `SENSORSIM_AUTH_USERNAME` and
  `SENSORSIM_AUTH_PASSWORD` in production (see `backend/.env.example`).
* Never commit `backend/data/showroom.db`: it holds password hashes.
* Built for a trusted network. Put it behind HTTPS and an identity provider
  before exposing it more widely.
