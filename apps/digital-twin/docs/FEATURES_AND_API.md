# ECHO Digital Twin — Factory Showroom

A pure drag-and-drop 3D showroom. Drag a factory model from the left palette straight onto the
scene, reposition it by dragging, orbit the camera by dragging empty space, scroll to zoom, click
to select + Delete to remove.

## How to run this

This now has a real backend (Node/Express + SQLite) that persists every placed model and every
relationship between them. A page refresh — from any browser, any machine pointed at the same
server — reloads the exact scene from the database. Static file serving alone (Live Server,
`python -m http.server`, etc.) is no longer enough, since placements need somewhere server-side
to be saved.

```bash
cd backend
npm install
npm start
```

Then open `http://localhost:3007`. That's it — `backend/data/showroom.db` (SQLite) is created
automatically on first run.

To run on a different port: `PORT=8080 npm start`.

## Accounts & roles

Two roles: **admin** and **user**. Anyone can view the scene without signing in.

| Action | Anonymous | user | admin |
|---|:---:|:---:|:---:|
| View the scene | ✅ | ✅ | ✅ |
| View a component's detail panel | ✅ | ✅ | ✅ |
| Place / move / connect / delete models | ❌ | ✅ | ✅ |
| Edit a component's spec sheet | ❌ | ❌ | ✅ |
| Edit a CNC part's sensor thresholds | ❌ | ❌ | ✅ |
| Clear the whole scene | ❌ | ❌ | ✅ |
| Manage user accounts | ❌ | ❌ | ✅ |

A default admin account is created automatically the first time you run the
server, and its credentials are printed once to the console:

```
username: admin
password: admin123
```

Change these by setting `ADMIN_USERNAME` / `ADMIN_PASSWORD` env vars before
the *first* run (the seed only happens when the `users` table is empty), or
by signing in and creating a new admin from the "Users" panel, then deleting
the default one. Anyone can also self-register from the "Sign in" → "Create
account" tab — those accounts always get the standard `user` role; only an
existing admin can promote someone by creating an account with the admin
role from the Users panel.

Auth is a lightweight bearer-token session (scrypt-hashed passwords, no
external auth dependency) — fine for an internal tool, but swap in a real
identity provider before exposing this outside a trusted network.

## CNC Machine — clickable parts with a live digital twin

The CNC Machine model is built from 14 separate meshes (base frame, column,
spindle head, spindle motor, tool turret, X/Y-axis rails, Z-axis column,
coolant nozzle, control cabinet, chuck, chip conveyor, enclosure door, work
table). Clicking directly on one of those parts — not just the machine as a
whole — opens a **Sensor** panel scoped to that part, e.g. clicking the
spindle head shows *Spindle Temperature*, clicking a rail shows its own
*Rail Vibration*.

Every part's value updates on its own: the server runs a built-in simulator
(`tickPartSimulator` in `server.js`) that random-walks each part's reading
inside its configured range every 3 seconds and writes it straight to
SQLite. The frontend polls those readings and both tints the exact mesh
(green/yellow/red) and refreshes the open sensor card — no external pusher,
and no manual "simulate" slider, required. Admins can retune a part's
sensor name/unit/thresholds/simulator range with the **Edit thresholds**
link while that part is selected.

Every other bundled model (Robotic Arm, Milling Machine, Industrial
Milling, Factory Building) keeps the original whole-model sensor behaviour
described below, since they're each a single mesh.

## Component details panel


Click any placed model to select it — a **Component Details** card appears
in the right-hand panel showing its name, type, live x/z position, and (if
filled in) manufacturer, model number, category, description, a spec table,
an image, and a link to its manual/documentation. Admins see an **Edit**
link that turns the card into a form; saving writes to the `asset_details`
table, keyed by asset type — so filling in specs once for "CNC Machine"
applies to every CNC Machine you place, not just one instance.

## Relationships

Click **"Connect two models"** in the right-hand panel, then click one placed model and then
another — you'll be prompted for an optional label (e.g. "feeds into") and a line is drawn
between them. Relationships persist the same way nodes do, and removing a model also removes any
relationship pointing at it (enforced with `ON DELETE CASCADE` in SQLite, not just in the UI).

## Backend API

All under the same origin the frontend is served from — no separate host/CORS setup needed.
Endpoints marked 🔒 require a signed-in user (`Authorization: Bearer <token>`); 🔒admin requires the admin role.

| Method | Path | Body | What it does |
|---|---|---|---|
| GET | `/api/state` | — | Returns `{ nodes, relationships }` — the whole scene |
| POST | `/api/nodes` 🔒 | `{type, name, x, z}` | Places a new model, returns it with a DB-assigned `id` |
| PATCH | `/api/nodes/:id` 🔒 | `{x, z}` | Updates a model's position (drag-to-move) |
| DELETE | `/api/nodes/:id` 🔒 | — | Removes a model (cascades to its relationships) |
| POST | `/api/relationships` 🔒 | `{fromId, toId, label}` | Links two existing models |
| DELETE | `/api/relationships/:id` 🔒 | — | Removes one relationship |
| DELETE | `/api/state` 🔒admin | — | Clears the whole scene |
| POST | `/api/auth/login` | `{username, password}` | Returns `{token, user}` |
| POST | `/api/auth/register` | `{username, password}` | Self-registers a standard `user` account |
| POST | `/api/auth/logout` 🔒 | — | Invalidates the current session token |
| GET | `/api/auth/me` | — | Returns `{user}` (or `{user: null}`) for the current token |
| GET | `/api/auth/users` 🔒admin | — | Lists all accounts |
| POST | `/api/auth/users` 🔒admin | `{username, password, role}` | Creates a user or admin account |
| DELETE | `/api/auth/users/:id` 🔒admin | — | Deletes an account |
| GET | `/api/assets/custom` | — | Lists any components uploaded before the upload feature was removed |
| DELETE | `/api/assets/custom/:id` 🔒admin | — | Removes a custom component (409 if any placed node still uses it) |
| GET | `/api/assets/details/:type` | — | Returns the spec sheet for a component type, or `null` |
| PUT | `/api/assets/details/:type` 🔒admin | `{manufacturer, modelNumber, category, description, specs, manualUrl, imageUrl}` | Upserts that component type's spec sheet |
| GET | `/api/sensors/config/:type` | — | Returns the whole-model sensor definition for an asset type, or `null` |
| PUT | `/api/sensors/config/:type` 🔒admin | `{sensorName, unit, greenMax, yellowMax, simMin, simMax}` | Upserts that type's sensor thresholds |
| GET | `/api/sensors/reading/:nodeId` | — | Latest whole-model reading for one placed node |
| GET | `/api/sensors/readings` | — | Every whole-model reading, in one call |
| POST | `/api/sensors/reading/:nodeId` 🔒 | `{value}` | Sets a node's current reading (manual "simulate" slider) |
| GET | `/api/parts/config/:type` | — | All part sensor definitions for an asset type (currently only `cnc`, 14 parts) |
| PUT | `/api/parts/config/:type/:partKey` 🔒admin | `{sensorName, unit, greenMax, yellowMax, simMin, simMax}` | Upserts one part's sensor thresholds |
| GET | `/api/parts/readings/:nodeId` | — | Every part's latest reading for one placed node |

## What's in the box
- `index.html`, `style.css`, `script.js` — the 3D frontend (Three.js, no build step).
- `server.js` — Express app: serves the frontend, exposes the REST API above, and runs the
  built-in CNC part-sensor simulator (`tickPartSimulator`, every 3s).
- `db.js` — SQLite schema + connection (Node's built-in `node:sqlite`, file at `data/showroom.db`).
- `auth.js` — password hashing (scrypt) + bearer-token session helpers and route guards.
- `package.json` — `npm install && npm start` is all you need.
- `assets/models/` — 5 low-poly `.glb` factory models (~544 KB Draco-compressed + 2 re-exported
  plain glTF, see below).
- `uploads/custom/` — holds any component uploaded before the upload feature was removed from the
  UI (git-ignored; the DB row tracks each one, if any exist).

## Notes
- All libraries (Three.js r128 + loaders, Draco decoder, globe.gl, Chart.js), fonts and globe
  textures are served locally from `frontend/public/vendor/` and `frontend/public/assets/` — the
  app needs no internet access. See [ARCHITECTURE.md](ARCHITECTURE.md#offline-first).
- `cnc-machine.glb` and `milling-machine-corded.glb` are stored **without** Draco compression:
  their compressed streams decode incompletely under the r128 `DRACOLoader` (silently missing
  primitives). `milling-machine-corded.glb` also had a huge backdrop sphere (`Object_30`) that
  made the machine render as a "stray sphere"; it was removed. The other models are still
  Draco-compressed. The corded mill is offered in the asset list as **Milling Machine** (`mill`).
- `data/showroom.db` is created on first run and is not checked into version control (see
  `.gitignore`) — delete it any time to start with an empty scene.
- To fold into the SensorSim / PULSE React frontend later: the scene setup in `script.js` can
  drop into a `useEffect`, `assets/models/*` can move into `public/`, and `server.js`'s routes
  can be mounted under an existing Express/Node API instead of running standalone.

## What changed — and why it's fast now

The previous version used a small hand-written glTF parser (no loader library was wired in yet).
It broke on these models because gltf-transform had output *interleaved* vertex buffers
(position + normal packed together with a byte stride), and the hand-written reader didn't
account for stride — it read the bytes as if they were tightly packed, which is exactly what
produced the spiky/corrupted "rock" shapes you saw.

Fix: swapped the hand-written parser for the **official Three.js `GLTFLoader` + `DRACOLoader`**
(loaded from CDN, same as the Three.js core script tag — no build step, still fully static).
It's the standard, battle-tested implementation, so interleaved buffers, node hierarchies,
materials, and any future model you drop in just work.

That also unlocked **Draco geometry compression**, which the hand-written parser had no way to
decode. Re-exporting with Draco took the already-simplified models from ~9.4 MB down to:

| Model | Original upload | Low-poly (last round) | Now (Draco) |
|---|---|---|---|
| CNC Machine | 13.3 MB | 7.7 MB | **345 KB** |
| Robotic Arm | 5.0 MB | 237 KB | **30 KB** |
| Milling Machine | 6.2 MB | 624 KB | **59 KB** |
| Industrial Milling | 31.6 MB | 828 KB | **103 KB** |
| Factory Building | 1.0 MB | 58 KB | **7 KB** |
| **Total** | **55 MB** | **9.4 MB** | **~544 KB** |

All 5 models now load in well under a second on any normal connection. Every model was also
verified with a round-trip decode test before shipping, so what you'll see matches the real
geometry — no more corrupted "rock" shapes.
