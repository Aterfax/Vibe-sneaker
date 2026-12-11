<p align="center">
  <img src="docs/logo.png" alt="Linesman GCI logo: a radar scope with a rotating sweep and friendly and hostile contacts" width="160" />
</p>

# Linesman GCI — Tactical Radar & Airspace Scope

Named for Linesman, the British air-defence radar system.

> **AI disclosure:** this project was developed with substantial AI
> assistance. See [AI disclosure](#ai-disclosure) below.

Browser-based Ground-Controlled Intercept (GCI) console for DCS World. It
renders a tactical radar scope with BRAA vectoring, bullseye navigation,
warning/threat rings, watch zones, a threat matrix, an airspace roster, a
map explorer and an operator scratch pad, fed by:

- live Tacview real-time telemetry (ACMI) streams, relayed by the server
  from an operator-configured roster — by default Hoggit Georgia At War
  (GAW) and Training Server (TNN) on Caucasus, and Victor Romeo Sierra
  (VRS) on Syria,
- a built-in local simulation (Caucasus, Persian Gulf and Syria carry
  hand-authored simulation traffic), or
- imported Tacview recordings — zipped `.acmi` or uncompressed `.txt.acmi`,
  up to 256 MB — stream-parsed locally in a background worker with
  progress (never uploaded, and never fully loaded into memory, so
  full-length server recordings import comfortably), then played back
  on a scrubbable timeline. A built-in sample sortie is
  included for trying playback without a recording.

## Features

**Scope.** APP-6-style track symbols with velocity leaders and breadcrumb
trails, bullseye azimuth radials and range rings, airbases with runway
headings, Esri basemaps (dark gray, imagery, topo, light gray, streets,
relief), a vector-radar layer, or a MapLibre GL 3D terrain layer,
with adjustable opacity, three themes
(Radar, Amber, Day), imperial/metric units and magnetic/true headings.
Track icons and labels can be toggled independently, trail length is
adjustable (0–60 points), and data-block density is selectable; label
decluttering prioritises selected, watched and hostile tracks. Pan and
zoom work by mouse, keyboard and pinch, from theatre-wide down to a 4 NM
viewport — close enough for a single airfield to fill the screen, with a
viewport-width readout and range rings that step down to 1 NM. Airbases
render on live feeds and the simulation (imported recordings hide them,
as their theatre is not always known). Cursor and selected-track
coordinates read out in DDM (default), DMS or MGRS (WGS84 UTM, including
the Norway and Svalbard zone exceptions), with all three formats shown in
the inspector.

**3D terrain.** Selecting the MapLibre GL layer swaps the scope (and Map
Explorer) to a pitched, rotatable 3D view over Esri imagery with real
elevation from AWS terrain tiles. Track symbology is true-altitude: a
ground dot sits at terrain elevation with a stalk up to the chevron at
the track's actual MSL altitude, heading geographically true, and
terrain occludes symbols behind ridges, so nap-of-the-earth and canyon
masking read visually. Annotations, watch zones and threat rings render
in 3D; labels are limited to air, selected and watched tracks to keep
the view readable at GAW scale. Editing tools (BRAA pins, watch-zone
and annotation editing, scope measurement) remain 2D-only, and the 3D
layer needs internet access: imagery and elevation tiles are fetched
by the browser directly from Esri and AWS, as with the 2D basemaps.

**BRAA and calls.** Right-drag for an instant BRAA vector, or pin vectors
between tracks: bearing (magnetic/true), range, altitude, aspect, closure,
intercept heading and time-to-go, with a copyable radio call. The
inspector also offers Bogey Dope (nearest hostile) and Tanker (nearest
friendly tanker) vectors. The Picture Call dialog groups the hostile
picture and lists flight-specific bogey-dope calls, ready to read out or
copy as a full radio brief. The Threat Matrix lists every hostile with its
nearest friendly unit, BRAA, aspect and closure, plus warning/threat-ring
alerts and watch-bubble status.

**Selection, tags and profiles.** Plain click selects one track;
Ctrl/Cmd/Shift-click toggles tracks in and out of a multi-selection on the
scope, contacts list and roster (checkboxes, shift-click ranges and
select-all-filtered included). The last-clicked track is the primary and
drives the inspector. A selection can be bulk-tagged, bulk-watched, or
given a profile in one action. Tags can be applied per track or to a whole
aircraft/vehicle type (type tags are global across theatres and shown
dashed); a track's effective tags are the union of both. Tag profiles turn
tags into default warning/threat rings: profiles are considered in list
order, the first matching profile wins per radius, and a manually set
per-track radius overrides the profile for that radius only. Contacts and
roster search accept `@tag` queries; the roster additionally filters by
coalition, domain, type, tagged/untagged and watched-only, sorts by
column, and exports CSV. Note that bulk-removing a tag also clears it from
the selected tracks' type rules.

**Watching.** Watching a track (eye icon, or bulk Watch/Unwatch) is a
local priority flag: it rings the track on the scope, sorts it to the top
of the contacts list, raises its label priority under declutter, and
includes it in the roster's Watched-only filter. It does not raise alerts
or follow the track, and it is not shared with other operators.

**Watch zones and alerts.** Circle and rectangle watch bubbles with a
coalition filter can be drawn, moved and resized on the scope; breaches
and warning/threat-ring intrusions are logged in the tactical event log
and threat matrix, with optional audio chimes (off by default).

**Drawing tools and routes.** Markpoint, Circle Zone, Polygon Zone and
Route tools on the scope toolbar (and in Map Explorer) draw operator
annotations: named markpoints, inert annotation zones — dashed violet,
no breach alerts, distinct from watch bubbles — and plotted courses /
measurement lines with live leg bearing (magnetic/true), leg distance
and cumulative total. Points and vertices drag to edit, circle zones
resize by their rim handle, and everything can be renamed or deleted
from the annotation list in the Layers tab, which also shows geometry
details: coordinates in the selected format, bullseye BRAA, zone
radius/area and a route leg table. Annotations persist per theatre in
browser storage, render in the 3D layer, and are never sent to the
server. A selected annotation — or all annotations for the theatre —
exports as GeoJSON, KML (for Google Earth and mission-planning tools)
or CSV (decimal and formatted coordinates, route leg bearing/distance);
GeoJSON and KML import back with merge or replace, so a plotted course
can be shared or archived as a file.

**Clocks, timers and notes.** Three clocks run side by side: ZULU (real
UTC), LOCAL (browser timezone) and MISSION (live feed, simulation or
recording reference time). Hack timers can be added, paused and reset from
the ribbon. The scratch pad is a persistent notepad stored only in the
browser.

**Theatres and Map Explorer.** All eleven DCS theatres are supported, one
data file each under `src/data/theaters/`: Caucasus, Persian Gulf, Syria,
Afghanistan, Falklands, Kola, Marianas, Nevada, Normandy, Sinai and The
Channel. Each provides centre, bullseye, approximate magnetic variation
and a complete airbase list (306 airbases in total, with ICAO, elevation,
runway heading and TACAN where applicable), so live servers and imported
recordings centre correctly on any map. Caucasus, Persian Gulf and Syria
carry geographic coalition assignments; beyond those, airbase coalition
is neutral (ownership is mission-dependent) and there is no built-in
simulation traffic. The Map Explorer view browses any theatre without
live objects — no feed connection — with airbase search by name or ICAO,
click-to-centre at airfield scale, and a details panel giving coordinates
and bullseye BRAA for the selected airbase.

**Command palette.** `Ctrl`/`Cmd`+`K` (or the **Jump to…** header button,
or `/` when not typing) opens a keyboard-first palette with grouped,
fuzzy-searched results: jump to a track by callsign, type or `@tag`
(selects it and centres the scope), open any of the eleven theatres in
Map Explorer, switch view (scope, roster, threat matrix, explorer),
switch feed/server, change map layer — including the 3D terrain layer —
toggle overlays (airbases, rings, trails, labels, icons), theme, units
and coordinate format, load a saved operator profile, or run actions
(picture call, scratch pad, tour,
clear selection, centre on bullseye, zoom to fit theatre). Arrow keys
and Enter drive it, Escape closes it, and `?` lists every keyboard
shortcut.

**Operator state.** Settings, watch zones, annotations, warning/threat rings and
per-track tags are kept per theatre; type tags, tag profiles and watched-track
ids are global. Everything — including scratch-pad notes — persists in
browser `localStorage` only and is never sent to the server, so a reload
or server switch does not wipe the operator's setup. The layout adapts to
small screens with drawers for the panels.

**Operator profiles.** The Layers tab saves named snapshots of the whole
console setup — scope settings (theme, basemap, overlays, units, coordinate
format), the selected feed, scope and Map Explorer viewports/theatre, watch
zones, annotations, warning/threat rings, per-track and type tags, tag
profiles, and per-server ground-visibility choices — so a GAW CAP setup, a
Syria strike setup and a training setup can be swapped in one click (or from
the command palette: **Load profile: …** / **Save operator profile…**). The
scratch pad and watched-track ids are deliberately excluded: notes should not
be cloned into profiles you might share, and live track ids mean nothing in a
later session. Profiles live in browser `localStorage` only (separate from
the live operator state; up to 30 profiles, with a size guard), are never
sent to the server, and export/import as JSON — one profile or all of them,
merging with rename-on-clash or replacing the set. Each profile can be
loaded, updated with the current setup, renamed, duplicated or deleted. One
profile can be marked **default**, loading automatically on startup once the
server roster arrives; a profile can also opt into **auto-loading when you
manually switch to a chosen server** (off by default, one profile per
server). The header shows the active profile with a dot when the live setup
has unsaved changes, and loading another profile then asks before discarding
them. If a profile's server is no longer in the roster, loading warns and
keeps the current feed while applying everything else. Not to be confused
with tag profiles, which only turn tags into default warning/threat rings.

New to the interface? The **Tour** button at the top right runs a guided
walkthrough of the scope, panels, roster, threat matrix, map explorer and
operator tools, highlighting each control in place.

## Screenshots

Radar scope with BRAA vectoring, watch bubbles, tag/profile rings and the
contact inspector (built-in Local Simulation, Caucasus):

![Linesman GCI radar scope showing friendly and hostile tracks, watch bubbles, a BRAA vector, three clocks and the contact inspector with tags](docs/screenshots/scope.jpg)

3D terrain layer: pitched MapLibre GL view over Esri imagery with
true-altitude track symbology on a live Georgia At War feed:

![Linesman GCI 3D terrain layer showing pitched satellite imagery of the Caucasus coast, friendly and hostile tracks at altitude with ground stalks, bullseye rings and airbase labels](docs/screenshots/terrain-3d.jpg)

Airspace Roster: filtering, multi-selection and bulk tagging:

![Airspace Contact Roster with filters, two selected tracks and the bulk-tag bar](docs/screenshots/roster.jpg)

Threat Matrix: nearest-friendly BRAA, aspect and closure for every
hostile, plus warning/threat-ring alerts and watch-bubble status:

![Threat Matrix listing hostile units with nearest friendly unit, BRAA bearing and range, aspect and closure](docs/screenshots/threat-matrix.jpg)

Picture Call: grouped hostile picture and flight-specific bogey-dope BRAA
calls, ready to read out or copy:

![Linesman Tactical Picture Call dialog with grouped hostile picture and per-flight BRAA calls](docs/screenshots/picture-call.jpg)

Map Explorer: browsing a theatre's airbases without live objects, centred
on a selected airfield:

![Map Explorer showing the Caucasus airbase list, selected airbase details and the scope centred on the airfield](docs/screenshots/explorer.jpg)

## Requirements

- Node.js **22.18+** (the production server runs TypeScript directly via
  Node's type stripping) and npm 10+.

## Setup

```sh
npm ci          # reproducible install from package-lock.json
npm run dev     # development server (Vite middleware + relay) on :3000
```

Production:

```sh
npm ci
npm run build
NODE_ENV=production npm start
```

`HOST` and `PORT` environment variables control the listen address
(defaults `0.0.0.0:3000`). See `.env.example` for all settings.

## Container image

CI publishes a multi-arch (`linux/amd64`, `linux/arm64`) image to GitHub
Container Registry on every push to `main` and on version tags, gated on
lint, tests, build and dependency audit passing on the exact commit. Just
run it:

```sh
docker run --rm -p 3000:3000 ghcr.io/aterfax/linesman-gci:latest
# or: podman run --rm -p 3000:3000 ghcr.io/aterfax/linesman-gci:latest
```

Then open <http://localhost:3000>. Tags: `latest` (main), `main`,
`sha-<short>` per commit, and semver tags for releases. The image runs as
a non-root user and carries a healthcheck against `/api/health`.

Configuration is via environment variables (see `.env.example`), e.g.
`-e TRUST_PROXY=true` behind a trusted reverse proxy. To use a custom
server roster, mount it into the container and point `TACVIEW_CONFIG_PATH`
at it:

```sh
docker run --rm -p 3000:3000 \
  -v "$PWD/servers.local.json:/app/config/servers.local.json:ro" \
  -e TACVIEW_CONFIG_PATH=config/servers.local.json \
  ghcr.io/aterfax/linesman-gci:latest
```

Build locally with `docker build -t linesman-gci .` (or `podman build`).

For a full production stack (Traefik + Let's Encrypt + CrowdSec/AppSec
on an EL10 host) or the one-command container deployment, see
[deploy/README.md](deploy/README.md).

## Checks

```sh
npm run lint    # tsc --noEmit (strict)
npm test        # unit and integration tests (node:test via tsx)
npm run build   # production bundle
npm run e2e     # Playwright end-to-end tests (builds + serves the app itself)
```

The e2e suite (`e2e/`) drives the production build in Chromium: roster
loading and server switching, the three clocks, scratch-pad persistence,
coordinate-format switching, display toggles, non-Hoggit theatre
resolution, tagging with profile rings and `@tag` search, roster
multi-select bulk tagging and type tags, endpoint redaction, keyboard
pan/zoom, watch bubbles and operator-state persistence, ACMI sample/zip
import and playback, picture call, the guided interface tour, the map
explorer, and the mobile inspector drawer. It
never depends on the live Tacview feed or map tiles. First run needs the
browser once: `npx playwright install chromium`.

GitHub Actions runs lint, tests, build and `npm audit --audit-level=high`
on Node 22 and 24, plus the Playwright e2e suite, on every push to `main`
and every pull request (`.github/workflows/ci.yml`). The container
workflow (`.github/workflows/container.yml`) builds the image on pull
requests without publishing, and publishes only after the same checks pass
on the commit being released. Dependabot proposes weekly npm and GitHub
Actions updates.

## Server roster and relay security

Browsers never dial Tacview endpoints directly and cannot supply arbitrary
hosts, ports or passwords. They select a server by id; the relay resolves
the endpoint from operator configuration (`config/servers.json`, or
`TACVIEW_CONFIG_PATH` pointing at another file inside the repo) and
enforces:

- a host/port whitelist (`strict` mode by default),
- blocking of private, loopback, link-local and other restricted
  addresses, including DNS answers, with the connection pinned to the
  validated address,
- per-IP and global concurrent stream caps, plus a per-IP attempt rate
  limit,
- Tacview banner verification before any data is relayed,
- **one shared upstream connection per configured server**, fanned out to
  every viewer. Late joiners first receive a merged ACMI state snapshot
  (reference coordinates, frame time, latest attributes per object), then
  live updates. A viewer who cannot keep up is disconnected rather than
  buffering without bound or stalling the shared feed, and the upstream
  closes shortly after the last viewer leaves.

Each roster entry may also set `groundUnits: { "friendly": bool,
"enemy": bool }` (both default `true`) to restrict which ground units
viewers of that server may see — for example
`"groundUnits": { "friendly": true, "enemy": false }` hides enemy SAM/EWR
positions on a PvP feed. This is enforced in the relay, not the browser:
each viewer's snapshot and live stream are filtered server-side, so
disallowed entities never reach the client. Viewers pick All / Friendly /
Enemy / None in the Layers tab within the server's policy (options beyond
it are disabled; the choice is remembered per server). Neutral or
unknown-coalition ground units are shown only when both sides are
allowed, entities are withheld until their type is known, and malformed
`groundUnits` config fails closed (both sides denied) with a server log
warning. Air, sea and weapon entities are unaffected. Local simulation
and imported recordings apply the same selector client-side.

Each roster entry's `theaterId` selects the scope's theatre data (centre,
bullseye, magnetic variation, airbases). Valid ids: `caucasus`,
`persian-gulf`, `syria`, `afghanistan`, `falklands`, `kola`, `marianas`,
`nevada`, `normandy`, `sinai`, `the-channel`.

Endpoint addresses, whitelist patterns and passwords are **not** sent to
browsers. If a roster entry needs a password, put it in a git-ignored
`config/*.local.json` file and set `TACVIEW_CONFIG_PATH` accordingly —
never commit real passwords. Note the Tacview handshake itself sends the
password in clear text over TCP; only use it on networks you trust.

The relay is unauthenticated by design, for public telemetry feeds. The
caps above bound abuse, but if you deploy it publicly and want access
control, put it behind an authenticating reverse proxy. If that proxy sets
`X-Forwarded-For`, also set `TRUST_PROXY=true` so per-IP limits use the
real client address; leave it unset otherwise, as the header is spoofable
by direct clients. Note some proxies (Cloudflare) append the real address
to a client-supplied `X-Forwarded-For` instead of replacing it, leaving
its first entry spoofable; behind Cloudflare also set
`CLIENT_IP_HEADER=cf-connecting-ip` so limits use the header Cloudflare
overwrites. For defence in depth, set `TRUSTED_PROXY_IPS` to a
comma-separated list of your proxy's peer IPs/CIDRs (IPv4 and IPv6, e.g.
`127.0.0.1,::1` for a same-host proxy): when set it supersedes
`TRUST_PROXY`, and forwarded headers are honoured only from listed peers,
so a direct client cannot spoof them even if it can reach the process.
Invalid entries are ignored with a startup warning, and a list with no
valid entries trusts nobody. Behind a CDN the list would be its published
ranges, which change over time — keep it updated and still restrict
origin access at the network layer where you can.

Useful limits (environment variables): `MAX_STREAMS_PER_IP` (10),
`MAX_STREAMS_TOTAL` (50), `STREAM_ATTEMPTS_PER_MINUTE` (30),
`STATIC_REQUESTS_PER_MINUTE` (600; production static-asset/SPA-fallback
requests per client IP, keyed with the same trusted-proxy rules as the
stream caps),
`UPSTREAM_IDLE_GRACE_MS` (10000; how long a shared upstream is held after
the last viewer leaves, so refreshes reuse it), and
`MAX_SUBSCRIBER_BUFFER_BYTES` (4194304; slow-viewer disconnect threshold).
Whitelist behaviour can be tuned with `TACVIEW_WHITELIST_MODE`,
`TACVIEW_ALLOWLIST`, `TACVIEW_ALLOWED_PORTS` and `TACVIEW_ALLOW_PRIVATE`
(see `.env.example`).

## Layout

- `server.ts` — Express server: static hosting plus the Tacview relay.
- `server-utils.ts` — relay policy helpers (whitelist, IP checks, rate
  limiting, public roster redaction), unit-tested in `tests/`.
- `src/` — React/TypeScript client: radar canvas, panels, roster, threat
  and map-explorer views, guided tour, ACMI parser and import worker,
  geo/BRAA maths, coordinate formats, tag/profile logic, simulation
  engine, operator-state persistence and saved operator profiles.
- `deploy/` — full-stack deployment script (`install.sh` with install,
  uninstall, status and verify) and its documentation; see
  [deploy/README.md](deploy/README.md).
- `src/data/theaters/` — one file per DCS theatre, aggregated by
  `index.ts`.
- `config/servers.json` — default operator server roster and whitelist.
- `tests/` — unit and integration tests, including a real Georgia At War
  recording kept in Git LFS under `tests/fixtures/recordings/` for import
  profiling (see the README there before fetching it).
- `e2e/` — Playwright end-to-end suite against the production build.
- `Dockerfile`, `.github/workflows/` — container image and CI.

## AI disclosure

This project was developed with substantial AI assistance. Much of the
code, tests, documentation and screenshots were generated or revised by
Muse, Meta's AI personal agent, working under the maintainer's direction.
The human maintainer sets the requirements and reviews and merges changes,
and the project is checked by automated linting, unit and integration
tests, end-to-end tests and CI.

That process reduces risk but does not eliminate it: AI-generated code can
contain errors, insecure assumptions or subtle behavioural bugs despite
review and testing. Audit the code before deploying it, particularly the
network-facing Tacview relay and your server configuration, and report
anything you find via GitHub issues.

## Licence

MIT — see [LICENSE](LICENSE).
