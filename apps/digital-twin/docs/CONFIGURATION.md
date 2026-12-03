# Configuration

Two places, two audiences:

| You want to change… | Edit | Restart needed? |
|---|---|---|
| Look & feel: name, fonts, colours, theme, globe, backgrounds | `frontend/public/config/app-config.js` | No, just hard-refresh the browser (Ctrl+Shift+R) |
| Server: port, passwords, ingest keys | Environment variables (`backend/.env`) | Yes, restart the server |

---

## UI config: `frontend/public/config/app-config.js`

| Key | Example | Effect |
|---|---|---|
| `brand.name` | `'YASH TwinOps'` | Header title |
| `brand.tagline` | `'Digital Twin Platform'` | Header subtitle |
| `brand.pageTitle` | `'YASH TwinOps — …'` | Browser tab title |
| `brand.logo` / `brand.logoDark` | `'assets/yash-logo.svg'` | Logo files; `logoDark` is used on the dark splash |
| `brand.useDarkLogoInHeader` | `false` | Also use `logoDark` in the header in dark mode |
| `splash.enabled` | `true` | Show the logo splash on startup |
| `splash.minDurationMs` / `maxWaitMs` | `1200` / `8000` | Shortest / longest time the splash stays |
| `theme.default` | `'dark'` / `'light'` / `'system'` | Theme for first-time visitors |
| `theme.showToggle` | `true` | Show the sun/moon button in the header |
| `typography.bodyFont` | `"'Inter', sans-serif"` | Body text font |
| `typography.headingFont` | `"'Space Grotesk', sans-serif"` | Titles and section headings |
| `typography.monoFont` | `"'JetBrains Mono', monospace"` | Numbers, codes, labels |
| `colors.light.*` / `colors.dark.*` | `text: '#E3EAF4'` | Any colour token (see below) |
| `globe.autoRotate` / `autoRotateSpeed` | `true` / `0.5` | Globe spin |
| `globe.showArcs` / `showRings` | `true` | Data-link arcs / pulsing rings |
| `globe.hqCountry` | `'india'` | Where arcs start |
| `globe.showPlants` | `true` | Status-coloured plant markers (hover = KPIs, click = open) |
| `globe.hoverPause.enabled` / `resumeAfterMs` / `resumeDelayMs` | `true` / `6000` / `1500` | Hovering a site pauses the spin; long hover or leaving resumes it |
| `globe.tour.enabled` / `intervalMs` / `autoStart` | `false` / `6000` / `false` | Tour button; time per country; start automatically |
| `globe.light.*` / `globe.dark.*` | `texture`, `bumpMap`, `atmosphere`, `arcColor`, `ringColor`, `background` | Per-theme globe look |
| `region.pollIntervalMs` | `10000` | How often the country page refreshes live data |
| `region.oeeTarget` / `oeeWarnBelow` | `85` / `75` | OEE target line; OEE colours (green ≥ target, red < warn) |
| `kpiDefinitions.<kpi>` | `{ label, title, text, better }` | Text behind the (i) buttons on KPI tiles; `better` = `'higher'` or `'lower'` |
| `backgrounds` | `[{ id, label }]` | Options in the globe's Background picker |
| `scene3d.light.*` / `scene3d.dark.*` | `background`, `gridMajor`, `gridMinor`, `floor`, `groundLight` | Factory 3D scene colours |

### Colour tokens

A key `fooBar` becomes the CSS variable `--foo-bar`.

| Token | Used for |
|---|---|
| `bg`, `bg2` | Page backgrounds |
| `panel`, `surface`, `surface2`, `surface3` | Cards, menus, inputs (light → darker) |
| `panelBorder`, `borderStrong` | Borders |
| `text`, `text2`, `textMuted` | Text (strong → faint) |
| `accentSoft` | Hover / selected backgrounds |
| `glass` | Translucent floating panels |
| `cyan`/`blue` (primary), `teal`, `amber`, `rose`, `violet`, `emerald` | Status and accent colours |

### Recipes

* **Change the font:** put the `.woff2` in `vendor/fonts/`, add a
  `@font-face` block to `vendor/fonts/fonts.css`, then set
  `typography.bodyFont`. Keep a fallback such as `sans-serif` at the end.
* **Use the plain dark globe instead of city lights:** set
  `globe.dark.texture: 'assets/globe/earth-dark.jpg'`.
* **Hide a background:** delete its line from `backgrounds`.
* **Add a background:** add `{ id: 'my-bg', label: 'My BG' }` to the config and a
  `.globe-stage.globe-bg--my-bg { background: … }` rule to `globe.css`.
  For an image, put it in `assets/globe/`.
* **Start everyone in light mode:** `theme.default: 'light'`. Users who
  already toggled keep their choice. They can reset it by clearing site data.

---

## Server environment variables

Copy `backend/.env.example` to `backend/.env`, fill it in, and start with
`npm run start:env`. You can also set the variables in your shell or service manager.

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3007` | HTTP port |
| `DB_PATH` | `backend/data/showroom.db` | SQLite database file |
| `LOGIN_MAX_FAILURES` / `LOGIN_WINDOW_MS` | `10` / `900000` (15 min) | Failed sign-ins allowed per user + IP before a temporary block |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | `admin` / `admin123` | First admin account (only used when the DB has no admin) |
| `SENSOR_INGEST_KEY` | random per run | `X-Ingest-Key` for `POST /api/ingest/reading` |
| `SENSORSIM_AUTH_USERNAME` / `SENSORSIM_AUTH_PASSWORD` | `admin` / `admin123` | Basic auth for `POST /ingest` |
