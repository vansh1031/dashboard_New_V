# What changed

Start the app: `cd backend && npm install && npm start` → open http://localhost:3007

## Round 7: every plant has its own 3D factory

* **What:** Each plant now opens its **own** 3D scene. Before, all six plants opened the same showroom.
* Machines you place are saved to the plant you're in. Moving, linking and deleting work per plant too.
* **Clear scene** (admin) now clears only the open plant, never the others.
* Your existing machines stay in **Alpha IoT Hub (Indore)**; the other plants start empty.
* As soon as a plant has machines, its card on the country page switches from **REF** to **LIVE** (real alerts, assets and OEE).
* **Plant menu** (header button with the plant name) now lists **all 6 plants by country** with real machine counts.
  It used to show only 3 plants with made-up numbers. **Enter 3D** opens that plant; clicking the row opens its country page.
* **See it:** header plant menu → pick a plant → **Enter 3D**. Drag a model in, then check the country page.
* API: `GET /api/state?site=<key>`, `POST /api/nodes` with `site`, `DELETE /api/state?site=<key>`. 11 automated tests.

## Round 6: country page fixes

* **Colour-by buttons** (Status / OEE / Energy / Alerts): the blue highlight now moves to the button you click (it used to stay on Status).
* **Links removed:** it only drew decorative dashed lines from HQ to each plant and showed no real data.

## Round 5: better backgrounds, hover pause, Tour hidden

### New "Milky Way" background (default in dark mode)
* A real photo-quality panorama of our galaxy (made from ESA's Gaia satellite data), tilted behind the globe over the starfield.
* Licence CC BY-SA 4.0 → a small credit shows bottom-right while it's active. Details: `frontend/public/assets/globe/CREDITS.md`.

### Every background upgraded
* **Starfield:** real stars plus soft coloured nebula glow and a vignette.
* **Deep space:** real stars over a deep blue/violet gradient with distant glows.
* **Aurora:** real stars with slowly moving green/violet light curtains.
* **Blueprint:** engineering grid with glow and a slow scanning line.
* **Circuit:** proper circuit-board traces (calmer, less busy).
* **Daylight:** soft sky light from the top with a faint dot grid.
* See them all: globe → **Background** (top-right).

### Globe pauses when you point at a site
* Hover a country pin or plant marker → the globe **stops**.
* Stay on it for more than **6 s** → it starts spinning again anyway.
* Move away → it resumes after **1.5 s**.
* Change the timings in `globe.hoverPause` in `config/app-config.js`.

### Tour button hidden
* Turned off with `globe.tour.enabled: false`. Set it to `true` to bring it back.

## Round 4: new country page

Open it: click a country pin on the globe (or a plant marker).

### Left: find plants fast
* Country summary: operational / maintenance counts and live alert total.
* **Search** by plant or city, **filter** by status, **sort** by OEE, production, alerts or name.
* Each card: OEE (green / amber / red against target), power, live alerts, 7-day OEE sparkline.
* Real city names (Indore, Pune, Hyderabad, Bengaluru, Stuttgart, Detroit).

### Centre: interactive map
* Plants sit at their **real locations** (computed from latitude/longitude).
* **Hover** a pin → quick card. **Click** → select. **Double-click** → straight into 3D.
* **Colour by** Status, OEE, Energy or Alerts (buttons top-left). Pin size = production (or power).
* **Zoom**: mouse wheel or +/− buttons; drag to pan; ⤢ resets.

### Right: plant snapshot
* Tabs: **Overview**, **Alerts**, **Assets** (each machine with running / warning / critical).
* KPI tiles compared with the country average. **(i)** explains each KPI; text is editable in `kpiDefinitions` in the config.
* **LIVE** vs **REF** badges: LIVE = from connected machines; REF = reference figure (no live source yet).
* 7-day OEE chart with target line (real history, no more random numbers).
* Acknowledge alerts right here (when signed in).

### Bottom: country strip
* Plants, total production, average OEE and SEC, total power, and **OEE by plant** bars (click a bar to select).

### Compare plants
* **⇄ Compare plants** (left) or **⇄ Compare** (panel): any two plants side by side; the better value is green.

### Behind the scenes
* New API: `GET /api/sites/live` and `GET /api/sites/:key` (machines, alerts, OEE + 7-day trend per site). Refreshes every 10 s while the page is open.
* OEE is now recorded **per site** every minute.
* Only the HQ (Alpha, Indore) has machines today, so it is the only site with LIVE data. Others show REF figures and "No live feed" until their machines are linked.
* Fixed: the old page showed one factory-wide OEE for every plant, and a random chart.
* Removed a duplicate `/api/plants/overview` route. 10 automated tests now (`npm test`).
* Settings: `region` (refresh interval, OEE target) and `kpiDefinitions` in `config/app-config.js`.

## Round 3

### Splash: dark-theme logo, no white card
* **What:** In dark mode the splash shows a dark-theme version of the logo (`assets/yash-logo-dark.svg`): brighter blue, white tagline, red kept.
  Light mode still shows the original logo. The header logo is unchanged.
* **Settings:** `brand.logo`, `brand.logoDark`, `brand.useDarkLogoInHeader` in `config/app-config.js`.

### Stars always fresh
* The starfield image link now has a version tag, so browsers can't keep showing the old cached image.

### Plant markers on the globe
* **What:** Every plant is a small marker, coloured by status (green = operational, amber = maintenance).
  Hover → name, status, OEE, power, assets. Click → opens that country with the plant's panel.
* **See it:** Zoom into India on the globe and hover a marker.
* **Settings:** `globe.showPlants`.

### Tour (control-room mode)
* **What:** The **Tour** button (next to *Background*) flies the globe from country to country.
  Click again, or drag the globe, to stop.
* **Settings:** `globe.tour` (`enabled`, `intervalMs`, `autoStart`). Set `autoStart: true` for a wall screen.

### Backend
* `GET /api/health` → status, version, uptime and database check (for monitoring).
* Sign-in protection: after 10 wrong passwords for the same user from the same computer, sign-in is blocked for 15 minutes (HTTP 429).
* `npm test`: 8 automated API checks (auth, permissions, rate limit, ingest, 404s, offline rule). No extra installs needed.
* `DB_PATH` environment variable to choose where the database file lives.

## Round 2

### Startup splash screen
* **What:** Big YASH logo in the centre, with one thin line sliding left ↔ right underneath until the app is ready.
  Replaces the browser's endless loading spinner.
* **See it:** Open or refresh the app. In dark mode the logo sits on a white card so its colours stay readable.
* **Settings:** `splash` in `config/app-config.js` (`enabled`, `minDurationMs`, `maxWaitMs`).
* The page now shows the splash immediately: heavy libraries load at the end of the page instead of blocking it.

### Globe fully offline (verified)
* **What:** A test that blocked every non-local request: **0 internet requests**. The globe, textures, 3D models and charts all loaded.
* The Sales Guide page no longer falls back to the yash.com logo.

### Slightly bigger stars
* **What:** The brighter stars in the *Starfield* background are a bit larger and softer; faint ones are unchanged. *Deep space* stars are slightly bigger too.
* **See it:** Globe → **Background** → *Starfield*.

### Logo colours restored
* The header logo keeps its original colours in dark mode.

## Round 1

## 1. Dark mode
* **What:** Full dark theme for every screen: header, globe, regional map, 3D factory, panels, charts.
* **See it:** Click the **sun/moon button** in the header (left of *Sign in*). Your choice is remembered.
* **Default:** Dark. To change it, set `theme.default` in `frontend/public/config/app-config.js`.

## 2. Dark-friendly globe
* **What:** In dark mode the globe shows the **night Earth with city lights** and a blue glow.
  Light mode keeps the blue-marble Earth.
* **See it:** Home page (globe). Toggle the theme to compare.

## 3. Globe backgrounds (7 options)
* **What:** Starfield, Deep space, Aurora, Blueprint grid, Circuit, Daylight, Plain.
* **See it:** Click **Background** (top-right of the globe) and pick one. Each theme remembers its own choice.

## 4. Data-link arcs and pulsing rings
* **What:** Animated arcs from India (HQ) to the other country hubs; pulsing rings on every hub.
* **See it:** Home page globe. Turn them off with `globe.showArcs` / `globe.showRings` in the config.

## 5. Works without internet
* **What:** Three.js, Draco decoder, globe.gl, Chart.js, fonts, globe textures and country maps are now local files.
  Before this change the globe, 3D models and charts all failed to load without internet.
* **See it:** Disconnect from the network and reload: everything still works.

## 6. One config file for look & feel
* **What:** `frontend/public/config/app-config.js` controls brand text, fonts, all colours (light and dark),
  default theme, globe textures/speed/arcs, background list, and 3D scene colours.
* **See it:** Change `brand.name`, save, then hard-refresh (Ctrl+Shift+R).
* **Reference:** `docs/CONFIGURATION.md`.

## 7. Offline country maps
* **What:** Regional view outlines for India, Germany and USA are now local SVGs (they were loaded from simplemaps.com and Wikimedia).
* **See it:** Click a country pin on the globe.

## 8. Clean-up and fixes
* Removed the public debug endpoint `/api/debug-meshes` and the leftover files `check.js`, `out.json` and `test.txt`.
* Error handler now catches every route. Unknown `/api/...` URLs return JSON 404.
* Startup warning when `/ingest` uses the default `admin/admin123` login.
* `backend/.env.example` + `npm run start:env` for settings.
* The bundled `showroom.db` (it contained the default admin password and demo data) is no longer in the repo. A fresh one is created on first start.
* Globe now resizes with the window and pauses rendering when hidden.

## 9. Documentation
* `docs/README.md` is the index: architecture, configuration, API, coding standards, improvement roadmap.

## Images added (all offline, in `frontend/public/assets/globe/`)
| File | What it is | Used for |
|---|---|---|
| `earth-night.jpg` | Night Earth with city lights (NASA) | Dark-mode globe |
| `earth-dark.jpg` | Plain dark-blue Earth, no lights | Optional dark globe (config) |
| `earth-blue-marble.jpg` | Daytime satellite Earth (NASA Blue Marble) | Light-mode globe (same as before, now local) |
| `earth-topology.png` | Greyscale height map | Globe relief/bump |
| `night-sky.png` | Starfield photo (bright stars slightly enlarged by `tools/enlarge-stars.py`) | "Starfield" background |

The other backgrounds are pure CSS (no images).
Country maps in `assets/maps/` are generated from Natural Earth data.

## ⚠ Please review
* **India map border:** Natural Earth shows *de facto* borders (e.g. Kashmir). If you need India's official
  border, replace `assets/maps/india.svg` with an approved outline. The globe texture is unaffected.
