# Deploying Linesman GCI

Two ways to run it:

1. **Just the container** — you already have a reverse proxy / TLS /
   WAF, or it's LAN-only. One command, nothing to manage.
2. **Full stack** — `install.sh` sets up Linesman behind Traefik
   (Let's Encrypt) with CrowdSec + AppSec, systemd Quadlet units and
   maintenance timers, on an EL10-family host.

## Just the container

```bash
podman run -d --name linesman-gci --restart=unless-stopped \
  -p 3000:3000 \
  -e TRUST_PROXY=true \
  ghcr.io/aterfax/linesman-gci:latest
```

- `TRUST_PROXY=true` only when a trusted proxy sits in front and
  sets `X-Forwarded-For`; add `CLIENT_IP_HEADER=<header>` if that
  proxy overwrites a single-value client-IP header. Omit both for
  direct exposure. Optionally set `TRUSTED_PROXY_IPS=<ips/cidrs>` to
  honour forwarded headers only from listed proxy peers (supersedes
  `TRUST_PROXY` when set).
- Custom roster: mount it read-only and point the app at it:
  `-v ./servers.local.json:/app/config/servers.local.json:ro`
  plus `-e TACVIEW_CONFIG_PATH=config/servers.local.json`.
  Roster passwords live in that operator-owned file, never in the
  image or repo.
- Verify: `curl localhost:3000/api/health`.
- Update: `podman pull` + recreate, or Quadlet with
  `AutoUpdate=registry`. Rollback is a `sha-<short>` image tag.
- Uninstall: `podman rm -f linesman-gci`. No host state is touched.
- The relay is unauthenticated by design; put access control in
  your proxy if the feed roster isn't public.

## Full stack

```text
internet ──80/443──▶ Traefik ──▶ Linesman GCI :3000 (internal only)
                        │  ▲
             bouncer    │  │ verdicts
             plugin     ▼  │
                     CrowdSec ── LAPI :8080 (decisions, blocklist)
                               └─ AppSec :7422 (in-band WAF)
                        ▲
             Traefik JSON access log ──▶ CrowdSec scenarios
```

Only Traefik publishes ports. Linesman and CrowdSec live on a
private container network with pinned addresses. No compression or
buffering middleware is configured, so the SSE stream is untouched.

### Scope

`install.sh` deploys this project and its supporting services only.
It does **not** configure the host. These are operator
prerequisites — checked at preflight, never modified:

- EL10-family OS (AlmaLinux/Rocky/RHEL 10; Fedora untested) with
  systemd, Podman, and `curl` installed; root access via sudo
- DNS for your hostname pointing at the host (or at your proxy)
- Firewall/cloud ingress allowing 80/443 (and your SSH port);
  in external-proxy mode, restricting origin 80/443 to your
  proxy's published ranges is strongly recommended — example
  rules are below, applied by you, not the script
- OS updates, SSH hardening, swap — yours to manage

Example origin restriction (nftables, adapt to your setup):

```nft
table inet origin {
  set proxy_ranges { type ipv4_addr; flags interval; }
  chain forward {
    type filter hook forward priority 0; policy accept;
    ct state new tcp dport { 80, 443 } ip saddr != @proxy_ranges drop
  }
}
```

### Install

```bash
sudo ./deploy/install.sh install \
  --domain gci.example.com \
  --acme-email admin@example.com
```

Behind an external reverse proxy/CDN (any provider):

```bash
sudo ./deploy/install.sh install \
  --domain gci.example.com \
  --acme-email admin@example.com \
  --proxy external \
  --trusted-proxy-ranges https://proxy.example.net/ranges.txt \
  --client-ip-header X-Real-Client-IP
```

`--trusted-proxy-ranges` is a file or URL listing CIDR ranges, one
per line; URL sources are refreshed weekly by timer.
`--client-ip-header` names a single-value client-IP header your
proxy overwrites; it is wired to the bouncer and to Linesman so
per-IP limits and bans attribute the real client. Omit it if your
proxy only appends `X-Forwarded-For` — trusted ranges then govern
attribution.

Other options: `--acme-staging` (test certificates first),
`--fail-closed` (block everything while AppSec is down, instead of
serving uninspected traffic), `--image-tag <tag>` (pin Linesman;
disables auto-update), `--config <env-file>`, `--dry-run`,
`--yes`. See `install.sh --help`.

Re-running install is safe: it converges config, reuses the
existing bouncer key and certificates, and backs up any
pre-existing files it replaces (`*.linesman-backup-<timestamp>`,
restored on uninstall). A failure mid-install rolls back that
run's changes.

### Secrets

No secrets are in this repository or printed by the installer.
The CrowdSec bouncer key is generated on the host at first
install, stored mode 600, and reused thereafter. The optional
CrowdSec console enrolment key is accepted only via the
`CROWDSEC_ENROLL_KEY` environment variable (never a CLI argument)
and written only into CrowdSec's mode-600 env file. ACME account
and certificates live in `/var/lib/traefik/acme` (mode 700).

### Status, verify, uninstall

```bash
sudo ./deploy/install.sh status
sudo ./deploy/install.sh verify
sudo ./deploy/install.sh uninstall          # keep data/certs/secrets
sudo ./deploy/install.sh uninstall --purge  # remove everything
```

Uninstall removes exactly what the install manifest recorded —
services, timers, config, maintenance scripts — restores backed-up
files, and touches nothing host-level. Without `--purge`,
certificates, the CrowdSec database and secrets are kept so a
reinstall picks up where you left off.

### Updates

By default all images track `latest` with registry auto-update
every 6 hours, CrowdSec hub content updates daily, and the Traefik
bouncer plugin (version-pinned by Traefik's plugin system) is
bumped by a daily timer that health-checks and rolls back on
failure. Pin with `--image-tag` if you prefer manual bumps;
rollback for Linesman is redeploying a `sha-<short>` tag.

### Layout on the host

| Path | Contents |
|---|---|
| `/etc/containers/systemd/` | Quadlet units (network, volumes, 3 containers) |
| `/etc/traefik/` | Static + dynamic config, bouncer key (600) |
| `/etc/crowdsec/` | Acquisition config, env incl. bouncer key (600) |
| `/etc/linesman-gci/` | App env, non-secret deploy config, proxy ranges |
| `/var/lib/traefik/` | ACME storage, plugin cache |
| `/var/log/traefik/` | JSON access log (CrowdSec reads it) |
| `/usr/local/sbin/linesman-*` | Maintenance scripts |
| `/usr/local/share/linesman-deploy/` | Template copies for timers |
| `/var/lib/linesman-deploy/state` | Install manifest (no secrets) |

### Testing

`deploy/tests/run.sh` runs render tests for both proxy modes and
stubbed install/uninstall against a fake root (`--root`), including
idempotence, backup/restore, purge, dry-run, failure rollback and
a secret/personal-info scan. It needs no root or network and runs
in CI with shellcheck. A real-host/VM integration test remains a
manual step before first production use on a new OS version.
