# YASH TwinOps — Digital Twin Platform

A web-based digital twin of a manufacturing network: a 3D globe of all
sites, a regional map of each country's plants, and a live 3D model of each
factory floor with sensor data, alerts and KPIs. Runs fully offline.

## Run
```
cd backend
npm install
npm start
```
Open http://localhost:3007 and sign in as `admin` / `admin123` (change it!).

Requires Node.js 22.5 or newer.

## Where things are
```
backend/            Express API + SQLite (server.js, db.js, auth.js)
frontend/public/    The web app (index.html, script.js, style.css, globe.css)
  config/           app-config.js — fonts, colours, theme, globe (edit me)
  vendor/           Local copies of all libraries and fonts (offline)
  assets/           3D models, globe textures, country maps
docs/               Architecture, configuration, API, coding standards
tools/              One-off helper scripts
```

## Read next
* [CHANGES.md](CHANGES.md): what changed recently and how to see it
* [docs/README.md](docs/README.md): all documentation
