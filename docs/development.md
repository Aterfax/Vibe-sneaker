# Development

Checks, CI and repository layout. For setup and quick start, see the [README](../README.md).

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

## Layout

- `server.ts`: Express server: static hosting plus the Tacview relay.
- `server-utils.ts`: relay policy helpers (whitelist, IP checks, rate
  limiting, public roster redaction), unit-tested in `tests/`.
- `src/`: React/TypeScript client: radar canvas, panels, roster, threat
  and map-explorer views, guided tour, ACMI parser and import worker,
  geo/BRAA maths, coordinate formats, tag/profile logic, simulation
  engine, operator-state persistence and saved operator profiles.
- `deploy/`: full-stack deployment script (`install.sh` with install,
  uninstall, status and verify) and its documentation; see
  [deploy/README.md](../deploy/README.md).
- `src/data/theaters/`: one file per DCS theatre, aggregated by
  `index.ts`.
- `config/servers.json`: default operator server roster and whitelist.
- `tests/`: unit and integration tests, including a real Georgia At War
  recording kept in Git LFS under `tests/fixtures/recordings/` for import
  profiling (see the README there before fetching it).
- `e2e/`: Playwright end-to-end suite against the production build.
- `Dockerfile`, `.github/workflows/`: container image and CI.
