// Light / dark theme.
// The EdgeAI launcher opens this app with ?theme=light|dark (the dashboard's choice);
// that always wins when the app is opened. The sun/moon button in the top bar can then
// switch it for this visit — the next launch from the dashboard applies its theme again.
// (index.html applies the class before the first paint, so there is no flash.)

export type Theme = 'light' | 'dark';
const KEY = 'edgeai.edge.theme';

export function currentTheme(): Theme {
  return document.documentElement.classList.contains('light') ? 'light' : 'dark';
}

export function setTheme(theme: Theme) {
  const root = document.documentElement;
  root.classList.toggle('light', theme === 'light');
  root.classList.toggle('dark', theme === 'dark');
  root.style.colorScheme = theme;
  try { localStorage.setItem(KEY, theme); } catch { /* private mode */ }
}

export function initialTheme(search = window.location.search): Theme {
  const fromUrl = new URLSearchParams(search).get('theme');
  if (fromUrl === 'light' || fromUrl === 'dark') return fromUrl;
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch { /* ignore */ }
  return 'dark';
}
