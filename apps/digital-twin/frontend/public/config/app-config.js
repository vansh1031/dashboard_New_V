/*
 * ============================================================================
 *  YASH TwinOps — UI configuration
 * ============================================================================
 *  Edit THIS file for look-and-feel changes (brand text, fonts, colours,
 *  default theme, globe textures / backgrounds, 3D scene colours).
 *  No code changes or rebuild needed: save, then hard-refresh the browser
 *  (Ctrl+Shift+R).
 *
 *  Rules
 *   - Plain JavaScript object; keep the commas and quotes valid.
 *   - Colour keys are camelCase and become CSS variables:
 *       panelBorder  ->  --panel-border
 *   - Every path is relative to frontend/public/ and must be a LOCAL file,
 *     so the app keeps working without internet access.
 *   - Anything you delete falls back to the default in style.css / js/theme.js.
 *
 *  Full reference: docs/CONFIGURATION.md
 * ============================================================================
 */
window.APP_CONFIG = {
  brand: {
    name: 'YASH TwinOps',
    tagline: 'Digital Twin Platform',
    pageTitle: 'YASH TwinOps — Digital Twin Platform',
    logo: 'assets/yash-logo.svg', // header + light splash
    logoDark: 'assets/yash-logo-dark.svg', // dark splash (header keeps `logo`)
    useDarkLogoInHeader: false, // true = header also switches to `logoDark` in dark mode
  },

  // Startup screen: big logo + sliding line until the app is ready.
  splash: {
    enabled: true,
    minDurationMs: 1200, // always show at least this long
    maxWaitMs: 8000, // never block longer than this
  },

  theme: {
    // 'light' | 'dark' | 'system' (follows the OS setting).
    // A user's choice from the header toggle overrides this in their browser.
    default: 'dark',
    showToggle: true,
  },

  // Families must be loaded in vendor/fonts/fonts.css (offline) or be
  // installed on the user's machine. Always keep a generic fallback last.
  typography: {
    bodyFont: "'Inter', system-ui, -apple-system, 'Segoe UI', sans-serif",
    headingFont: "'Space Grotesk', 'Inter', system-ui, sans-serif",
    monoFont: "'JetBrains Mono', ui-monospace, Consolas, monospace",
  },

  colors: {
    light: {
      bg: '#F4F6F8',
      bg2: '#E9EDF3',
      panel: '#FFFFFF',
      panelBorder: '#E7EAED',
      surface: '#FFFFFF',
      surface2: '#F8FAFC',
      surface3: '#E2E8F0',
      borderStrong: '#CBD5E1',
      text: '#1C2733',
      text2: '#475569',
      textMuted: '#8792A0',
      accentSoft: '#E0F2FE',
      glass: 'rgba(255, 255, 255, 0.92)',
      cyan: '#005BA1',
      blue: '#005BA1',
      teal: '#0D9488',
      amber: '#F0A020',
      rose: '#E23827',
      violet: '#7C3AED',
      emerald: '#1E9E5A',
    },
    dark: {
      bg: '#0B1220',
      bg2: '#060B16',
      panel: '#101A2C',
      panelBorder: '#1E2A40',
      surface: '#101A2C',
      surface2: '#0D1626',
      surface3: '#18243A',
      borderStrong: '#2A3A55',
      text: '#E3EAF4',
      text2: '#B3C0D3',
      textMuted: '#7D8CA3',
      accentSoft: 'rgba(56, 152, 236, 0.16)',
      glass: 'rgba(13, 22, 38, 0.86)',
      cyan: '#3D9BE9',
      blue: '#3D9BE9',
      teal: '#2DD4BF',
      amber: '#F5B544',
      rose: '#F2584A',
      violet: '#A78BFA',
      emerald: '#34D399',
    },
  },

  // Home page 3D globe (globe.gl). All textures are bundled in assets/globe/.
  globe: {
    // The globe looks the same in light and dark mode ('light' = blue-marble earth on
    // the daylight background). Only the rest of the app changes theme.
    // Use 'dark' for the night-lights globe, or null to follow the app theme.
    fixedTheme: 'light',
    autoRotate: true,
    autoRotateSpeed: 0.5,
    // Hovering a country pin or plant marker pauses the spin so it can be read.
    hoverPause: {
      enabled: true,
      resumeAfterMs: 6000, // still hovering after this long → spin resumes anyway
      resumeDelayMs: 1500, // after the pointer leaves, wait this long before spinning again
    },
    showArcs: true, // animated "data link" arcs from the HQ to every country hub
    showRings: true, // pulsing rings on every country hub
    hqCountry: 'india', // arcs start here (key from countryConfig in script.js)
    showPlants: true, // status-coloured marker for every plant (hover = KPIs, click = open)
    tour: {
      enabled: false, // show the "Tour" button (control-room mode) — off for now
      intervalMs: 6000, // time spent on each country
      autoStart: false, // start touring as soon as the globe opens
    },
    light: {
      texture: 'assets/globe/earth-blue-marble.jpg',
      bumpMap: 'assets/globe/earth-topology.png',
      atmosphere: '#7CC4FF',
      arcColor: ['rgba(0, 91, 161, 0.9)', 'rgba(13, 148, 136, 0.9)'],
      ringColor: '0, 91, 161', // r, g, b
      background: 'deep-sky', // id from `backgrounds` below
    },
    dark: {
      texture: 'assets/globe/earth-night.jpg', // city lights; alt: assets/globe/earth-dark.jpg
      bumpMap: 'assets/globe/earth-topology.png',
      atmosphere: '#3A8DFF',
      arcColor: ['rgba(61, 155, 233, 0.95)', 'rgba(45, 212, 191, 0.95)'],
      ringColor: '61, 155, 233',
      background: 'deep-sky',
    },
  },

  // Backgrounds offered by the picker on the globe page. Remove an entry to
  // hide it. Styles live in globe.css under `.globe-bg--<id>`.
  backgrounds: [
    { id: 'deep-sky', label: 'Deep sky' },
    { id: 'milky-way', label: 'Milky Way' },
    { id: 'starfield', label: 'Starfield' },
    { id: 'deep-space', label: 'Deep space' },
    { id: 'aurora', label: 'Aurora' },
    { id: 'blueprint', label: 'Blueprint grid' },
    { id: 'circuit', label: 'Circuit' },
    { id: 'daylight', label: 'Daylight' },
    { id: 'plain', label: 'Plain' },
  ],

  // Country (regional) page.
  region: {
    pollIntervalMs: 10000, // how often live data refreshes while the page is open
    oeeTarget: 85, // dashed target line on the OEE chart; OEE colours use it too
    oeeWarnBelow: 75, // OEE under this is shown red
  },

  // Text for the (i) buttons on KPI tiles. `better` = which direction is good.
  // Edit freely — e.g. confirm what TSR means for your business.
  kpiDefinitions: {
    oee: { label: 'OEE', title: 'Overall Equipment Effectiveness', text: 'Availability × Performance × Quality. Share of planned time that is truly productive.', better: 'higher' },
    production: { label: 'Production', title: 'Production', text: 'Output produced to date this year, in million tonnes (Mt).', better: 'higher' },
    sec: { label: 'SEC', title: 'Specific Energy Consumption', text: 'Energy used per tonne produced.', better: 'lower' },
    tsr: { label: 'TSR', title: 'Thermal Substitution Rate', text: 'Share of conventional fuel replaced by alternative fuels. (Please confirm this definition.)', better: 'higher' },
  },

  // Factory showroom 3D scene (three.js). Hex colours.
  scene3d: {
    light: { background: '#F3F5F9', gridMajor: '#C7CFDA', gridMinor: '#E2E7EE', floor: '#E9EDF3', groundLight: '#C7CFDA' },
    dark: { background: '#0B1220', gridMajor: '#2A3A55', gridMinor: '#16223A', floor: '#101A2C', groundLight: '#1B2840' },
  },
};
