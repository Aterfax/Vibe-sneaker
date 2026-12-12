<p align="center">
  <img src="docs/logo.png" alt="Linesman GCI logo: a radar scope with a rotating sweep and friendly and hostile contacts" width="160" />
</p>

# Linesman GCI: Tactical Radar & Airspace Scope

Named for Linesman, the British air-defence radar system.

> **AI disclosure:** this project was developed with substantial AI
> assistance. See [AI disclosure](#ai-disclosure) below.

Browser-based Ground-Controlled Intercept (GCI) console for DCS World:
a tactical radar scope with BRAA vectoring, bullseye navigation,
warning/threat rings, watch zones, a threat matrix, an airspace roster,
a map explorer and an operator scratch pad. It is fed by:

- **Live Tacview telemetry**, relayed by the server from an
  operator-configured roster. By default: Hoggit Georgia At War (GAW)
  and Training Server (TNN) on Caucasus, and Victor Romeo Sierra (VRS)
  on Syria.
- **A built-in local simulation** (hand-authored traffic on Caucasus,
  Persian Gulf and Syria).
- **Imported Tacview recordings**: zipped `.acmi` or `.txt.acmi` up to
  256 MB, stream-parsed locally in a background worker (never uploaded,
  never fully loaded into memory) and played back on a scrubbable
  timeline. A sample sortie is included.

## Features

- **Scope**: APP-6-style symbols, velocity leaders, trails, bullseye
  rings, airbases with runway headings, Esri basemaps or a vector-radar
  layer, three themes, imperial/metric units, magnetic/true headings,
  DDM/DMS/MGRS coordinates, pan and zoom down to a 4 NM viewport.
- **3D terrain**: pitched, rotatable MapLibre GL view over Esri imagery
  with real elevation, true-altitude symbology (ground dot, stalk,
  chevron at MSL altitude) and terrain occlusion. Scope and Map
  Explorer; editing tools stay 2D.
- **BRAA and calls**: right-drag or pinned BRAA vectors with aspect,
  closure, intercept heading and copyable radio calls, Bogey Dope and
  Tanker vectors, a Picture Call dialog, and a Threat Matrix.
- **Roster, tags and profiles**: multi-selection everywhere, bulk
  tagging/watching, per-track and per-type tags, tag profiles driving
  warning/threat rings, `@tag` search, roster filters, sorting and CSV
  export.
- **Watching, zones and alerts**: watched-track priority flag, circle
  and rectangle watch bubbles, ring-intrusion alerts in the event log
  and threat matrix, optional audio chimes.
- **Drawing tools**: markpoints, circle/polygon zones and routes with
  leg geometry, drag editing, per-theatre persistence, and
  GeoJSON/KML/CSV export and import.
- **Theatres and Map Explorer**: all fourteen DCS theatres with complete
  airbase lists (830 airbases); Explorer browses any theatre's
  airbases without a feed connection, or all of them fused into one
  zoomed-out **All theatres** view with toggleable per-theatre
  bounding-extent outlines.
- **Command palette**: `Ctrl`/`Cmd`+`K` to jump to tracks, theatres,
  views, feeds, layers, profiles and actions; `?` lists shortcuts.
- **Operator state and profiles**: settings, zones, annotations, tags
  and notes persist per theatre in browser storage only, never sent to
  the server. Named operator profiles snapshot the whole setup for
  one-click swapping, with JSON export/import. Three clocks (ZULU,
  LOCAL, MISSION), hack timers and a scratch pad are built in, and a
  guided **Tour** walks through the interface.

Full detail: [docs/features.md](docs/features.md).

## Screenshots

Radar scope with BRAA vectoring, watch bubbles, tag/profile rings and
the contact inspector (Local Simulation, Caucasus):

![Linesman GCI radar scope showing friendly and hostile tracks, watch bubbles, a BRAA vector, three clocks and the contact inspector with tags](docs/screenshots/scope.jpg)

3D terrain layer on a live Georgia At War feed:

![Linesman GCI 3D terrain layer showing pitched satellite imagery of the Caucasus coast, friendly and hostile tracks at altitude with ground stalks, bullseye rings and airbase labels](docs/screenshots/terrain-3d.jpg)

Picture Call: grouped hostile picture and flight-specific bogey-dope
BRAA calls, ready to read out or copy:

![Linesman Tactical Picture Call dialog with grouped hostile picture and per-flight BRAA calls](docs/screenshots/picture-call.jpg)

More screenshots (roster, threat matrix, map explorer) are in
[docs/features.md](docs/features.md#more-screenshots).

## Quick start

Container (multi-arch `linux/amd64`/`linux/arm64`, non-root, with a
healthcheck; tags `latest`, `main`, `sha-<short>` and semver releases):

```sh
docker run --rm -p 3000:3000 ghcr.io/aterfax/linesman-gci:latest
# or: podman run --rm -p 3000:3000 ghcr.io/aterfax/linesman-gci:latest
```

Then open <http://localhost:3000>. Build locally with
`docker build -t linesman-gci .` (or `podman build`).

From source (Node.js **22.18+** and npm 10+; the production server runs
TypeScript directly via Node's type stripping):

```sh
npm ci          # reproducible install from package-lock.json
npm run dev     # development server (Vite middleware + relay) on :3000

npm run build   # production
NODE_ENV=production npm start
```

`HOST`/`PORT` control the listen address (default `0.0.0.0:3000`); see
`.env.example` for all settings. For a full production stack (Traefik,
Let's Encrypt, CrowdSec/AppSec on an EL10 host) or the one-command
container deployment, see [deploy/README.md](deploy/README.md).

## Configuration and security

Browsers never dial Tacview endpoints directly and cannot supply
arbitrary hosts, ports or passwords: they select a server by id and the
relay resolves the endpoint from operator configuration. Endpoint
addresses, whitelist patterns and passwords are never sent to browsers.
The relay enforces a host/port whitelist, blocks restricted addresses,
caps streams per IP and globally, verifies the Tacview banner, and
shares one upstream connection per server across all viewers. Per-server
`groundUnits` policy (which ground units viewers may see) is enforced
in the relay, not the browser.

The relay is unauthenticated by design, for public telemetry feeds. If
you deploy it publicly and want access control, put it behind an
authenticating reverse proxy.

Roster format, `groundUnits`, theatre ids, proxy-header guidance
(`TRUST_PROXY`, `CLIENT_IP_HEADER`, `TRUSTED_PROXY_IPS`), limits and
container roster mounting: [docs/configuration.md](docs/configuration.md).

## Development

```sh
npm run lint    # tsc --noEmit (strict)
npm test        # unit and integration tests (node:test via tsx)
npm run build   # production bundle
npm run e2e     # Playwright end-to-end tests (builds + serves the app)
```

CI, e2e coverage and repository layout:
[docs/development.md](docs/development.md).

## AI disclosure

This project was developed with substantial AI assistance. Much of the
code, tests, documentation and screenshots were generated or revised by
Muse, Meta's AI personal agent, working under the maintainer's
direction. The human maintainer sets the requirements and reviews and
merges changes, and the project is checked by automated linting, unit
and integration tests, end-to-end tests and CI.

That process reduces risk but does not eliminate it: AI-generated code
can contain errors, insecure assumptions or subtle behavioural bugs
despite review and testing. Audit the code before deploying it,
particularly the network-facing Tacview relay and your server
configuration, and report anything you find via GitHub issues.

## Licence

MIT: see [LICENSE](LICENSE).
