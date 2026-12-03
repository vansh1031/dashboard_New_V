# Coding standards

Short rules for anyone changing this project.

## General
* 2-space indent, UTF-8, LF line endings, final newline (see `.editorconfig`).
* `const`/`let` only, never `var`. Prefer `===`.
* Small, named functions with a one-line comment explaining *why*, not *what*.
* No secrets in code or git: use environment variables (`backend/.env`, git-ignored).
* Keep the app **offline-capable**: never add a CDN `<script>`, `@import`
  or remote image. Put the file in `frontend/public/vendor/` or `assets/` and
  list it in [ARCHITECTURE.md](ARCHITECTURE.md#offline-first).

## Frontend
* **Colours:** use tokens (`var(--surface)`, `var(--text)`, …). New token?
  Add it to `config/app-config.js` (light and dark) and the defaults in `style.css`.
* **Fonts:** use `var(--font-body)`, `var(--font-heading)` or `var(--font-mono)`.
* **Theme-aware JS:** read values through `window.AppTheme` and re-apply them in
  `AppTheme.onChange(fn)`.
* **Safe HTML:** set user or server text with `textContent`, or pass it through
  `escapeHtml()` before using `innerHTML`.
* CSS class names: `block__element--modifier` for new components (e.g.
  `.globe-bg-picker__btn`).
* Bump the `?v=` query in `index.html` when you change a CSS/JS file, so
  browsers don't serve the old cached copy.

## Backend
* New routes go in `backend/routes/<area>.js` (create the folder on first use),
  not in `server.js`.
* Validate input and return `{ error: '…' }` with a proper status code.
* Use prepared statements only; never build SQL from user input.
* Protect write routes with `auth.requireAuth` or `auth.requireAdmin`.
* Register error handlers **after** all routes.

## Git
* Small commits with clear messages (`area: what and why`).
* Never commit `node_modules/`, `.env`, or `*.db` files.
* Update `docs/` and `CHANGES.md` in the same change as the code.
