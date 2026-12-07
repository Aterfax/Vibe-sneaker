# Linesman GCI — Tactical Radar & Airspace Scope

Named for Linesman, the British air-defence radar system.

> **AI disclosure:** this project was developed with substantial AI
> assistance. See [AI disclosure](#ai-disclosure) below.

Browser-based Ground-Controlled Intercept (GCI) console for DCS World. It
renders a tactical radar scope with BRAA vectoring, bullseye navigation,
threat/warning rings, watch zones, a threat matrix and an operator
scratch pad (notes persisted in the browser only), with DDM/DMS/MGRS
coordinate readouts. Tracks can be multi-selected (Ctrl/Cmd/Shift-click
on the scope, contacts list or roster, checkboxes and shift-click ranges
in the roster) and bulk-tagged; tags can also be applied to a whole
aircraft/vehicle type, and tag profiles turn tags into default
warning/threat rings (search contacts with `@tag`). It is fed by:

- live Tacview real-time telemetry (ACMI) streams, relayed by the server from
  an operator-configured roster (Hoggit GAW/TNN and Victor Romeo Sierra by default),
- a built-in local simulation, or
- imported Tacview recordings — zipped `.acmi` or uncompressed `.txt.acmi`,
  up to 256 MB — parsed locally in a background worker with progress.

New to the interface? The **Tour** button at the top right runs a guided
walkthrough of the scope, panels, roster, threat matrix and operator tools,
highlighting each control in place.

## Screenshots

Radar scope with BRAA vectoring, watch bubbles and the contact inspector
(built-in Local Simulation, Caucasus):

![Linesman GCI radar scope showing friendly and hostile tracks, watch bubbles, a BRAA vector and the contact inspector](docs/screenshots/scope.jpg)

Threat Matrix: nearest-friendly BRAA, aspect and closure for every hostile,
plus watch-bubble status:

![Threat Matrix listing hostile units with nearest friendly unit, BRAA bearing and range, aspect and closure](docs/screenshots/threat-matrix.jpg)

Picture Call: grouped hostile picture and flight-specific bogey-dope BRAA
calls, ready to read out or copy:

![Linesman Tactical Picture Call dialog with grouped hostile picture and per-flight BRAA calls](docs/screenshots/picture-call.jpg)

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
Container Registry on every push to `main` and on version tags. Just run it:

```sh
docker run --rm -p 3000:3000 ghcr.io/aterfax/linesman-gci:latest
# or: podman run --rm -p 3000:3000 ghcr.io/aterfax/linesman-gci:latest
```

Then open <http://localhost:3000>. Tags: `latest` (main), `main`,
`sha-<short>` per commit, and semver tags for releases.

Configuration is via environment variables (see `.env.example`), e.g.
`-e TRUST_PROXY=true` behind a trusted reverse proxy. To use a custom server
roster, mount it into the container and point `TACVIEW_CONFIG_PATH` at it:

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
npm test        # unit tests (node:test via tsx)
npm run build   # production bundle
npm run e2e     # Playwright end-to-end tests (builds + serves the app itself)
```

The e2e suite (`e2e/`) drives the production build in Chromium: roster
loading and server switching, endpoint redaction, keyboard pan/zoom, watch
bubbles and operator-state persistence, ACMI sample/zip import and playback,
picture call, and the mobile inspector drawer. It never depends on the live
Tacview feed or map tiles. First run needs the browser once:
`npx playwright install chromium`.

GitHub Actions runs the same checks, the Playwright e2e suite, plus `npm audit --audit-level=high` on
every push to `main` and every pull request, on Node 22 and 24
(`.github/workflows/ci.yml`). Dependabot proposes weekly npm and
GitHub Actions updates.

## Server roster and relay security

Browsers never dial Tacview endpoints directly and cannot supply arbitrary
hosts, ports or passwords. They select a server by id; the relay resolves the
endpoint from operator configuration (`config/servers.json`, or
`TACVIEW_CONFIG_PATH` pointing at another file inside the repo) and enforces:

- a host/port whitelist (`strict` mode by default),
- blocking of private, loopback, link-local and other restricted addresses,
  including DNS answers, with the connection pinned to the validated address,
- per-IP and global concurrent stream caps, plus a per-IP attempt rate limit,
- Tacview banner verification before any data is relayed,
- **one shared upstream connection per configured server**, fanned out to
  every viewer. Late joiners first receive a merged ACMI state snapshot
  (reference coordinates, frame time, latest attributes per object), then
  live updates. A viewer who cannot keep up is disconnected rather than
  buffering without bound or stalling the shared feed, and the upstream
  closes shortly after the last viewer leaves.

Each roster entry's `theaterId` selects the scope's theatre data
(centre, bullseye, magnetic variation, airbases). Valid ids: `caucasus`,
`persian-gulf`, `syria`, `afghanistan`, `falklands`, `kola`, `marianas`,
`nevada`, `normandy`, `sinai`, `the-channel`.

Endpoint addresses, whitelist patterns and passwords are **not** sent to
browsers. If a roster entry needs a password, put it in a git-ignored
`config/*.local.json` file and set `TACVIEW_CONFIG_PATH` accordingly — never
commit real passwords. Note the Tacview handshake itself sends the password
in clear text over TCP; only use it on networks you trust.

The relay is unauthenticated by design, for public telemetry feeds. The caps
above bound abuse, but if you deploy it publicly and want access control,
put it behind an authenticating reverse proxy. If that proxy sets
`X-Forwarded-For`, also set `TRUST_PROXY=true` so per-IP limits use the real
client address; leave it unset otherwise, as the header is spoofable by
direct clients. Note some proxies (Cloudflare) append the real address to a
client-supplied `X-Forwarded-For` instead of replacing it, leaving its first
entry spoofable; behind Cloudflare also set
`CLIENT_IP_HEADER=cf-connecting-ip` so limits use the header Cloudflare
overwrites.

Useful limits (environment variables): `MAX_STREAMS_PER_IP` (10),
`MAX_STREAMS_TOTAL` (50), `STREAM_ATTEMPTS_PER_MINUTE` (30),
`UPSTREAM_IDLE_GRACE_MS` (10000; how long a shared upstream is held after
the last viewer leaves, so refreshes reuse it), and
`MAX_SUBSCRIBER_BUFFER_BYTES` (4194304; slow-viewer disconnect threshold).

## Layout

- `server.ts` — Express server: static hosting plus the Tacview relay.
- `server-utils.ts` — relay policy helpers (whitelist, IP checks, rate
  limiting, public roster redaction), unit-tested in `tests/`.
- `src/` — React/TypeScript client: radar canvas, panels, ACMI parser,
  geo/BRAA maths, simulation engine and theatre data.
- `config/servers.json` — default operator server roster and whitelist.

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

MIT — see [LICENSE](LICENSE).
