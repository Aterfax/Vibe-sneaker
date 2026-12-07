#!/usr/bin/env bash
# Linesman GCI full-stack installer / uninstaller.
#
# Deploys this project and its supporting services only (Linesman,
# Traefik, CrowdSec/AppSec, their config, secrets, units and timers).
# It never configures the host: packages, SSH, firewall, swap and DNS
# are operator prerequisites, checked but not modified.
#
# No secrets live in this script or the templates. The CrowdSec
# bouncer key is generated on the host at first install, stored mode
# 600, reused on reinstall and never printed.
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TEMPLATES_DIR="$SCRIPT_DIR/templates"

# ---- defaults (overridable by --config file, then flags) ----
DOMAIN=""
ACME_EMAIL=""
PROXY="direct"
RANGES_SOURCE=""
CLIENT_IP_HEADER=""
ACME_STAGING=false
FAIL_CLOSED=false
IMAGE_TAG="latest"
TRAEFIK_IMAGE_TAG="latest"
CROWDSEC_IMAGE_TAG="latest"
PLUGIN_VERSION="v1.8.3"
ROOT=""
DRY_RUN=false
ASSUME_YES=false
PURGE=false
CONFIG_FILE=""

STATE_REL="var/lib/linesman-deploy/state"
DEPLOY_ENV_REL="etc/linesman-gci/deploy.env"
SERVICES=(crowdsec.service linesman-gci.service traefik.service)
TIMERS=(
  linesman-crowdsec-hub-update.timer
  linesman-plugin-update.timer
  linesman-image-prune.timer
  podman-auto-update.timer
)
PROXY_TIMER="linesman-proxy-ranges.timer"

# This-run bookkeeping for rollback: parallel arrays of paths.
RUN_CREATED=()
RUN_BACKUPS=()   # "path|backup"
RUN_UNITS=()
INSTALL_OK=false

log() { printf '%s\n' "$*"; }
warn() { printf 'warning: %s\n' "$*" >&2; }
die() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

usage() {
  cat <<'EOF'
Usage:
  install.sh install --domain <fqdn> --acme-email <email> [options]
  install.sh uninstall [--purge] [--dry-run] [--yes]
  install.sh status
  install.sh verify

Install options:
  --domain <fqdn>              Public hostname (required)
  --acme-email <email>         Let's Encrypt account email (required)
  --proxy direct|external      Behind an external reverse proxy/CDN
                               (default: direct)
  --trusted-proxy-ranges <src> File or URL listing proxy CIDR ranges
                               (external mode)
  --client-ip-header <name>    Single-value client-IP header set by
                               the proxy (external mode)
  --acme-staging               Use the Let's Encrypt staging CA
  --fail-closed                Block all traffic while AppSec is down
  --image-tag <tag>            Linesman image tag (default: latest;
                               pinning disables auto-update)
  --plugin-version <vX.Y.Z>    Bouncer plugin version
  --config <file>              Env file with the above settings
  --root <prefix>              Install under a prefix (testing/packaging)
  --dry-run                    Print actions, change nothing
  --yes                        Do not prompt

Uninstall options:
  --purge                      Also remove data, certs and secrets
  --root <prefix>  --dry-run  --yes
EOF
}

# ---- argument parsing ----
parse_args() {
  COMMAND="${1:-}"
  [ $# -gt 0 ] && shift
  case "$COMMAND" in
    install | uninstall | status | verify) ;;
    -h | --help | help | "") usage; exit 0 ;;
    *) die "unknown command: $COMMAND (try --help)" ;;
  esac
  # Config file first, so explicit flags override it.
  local arg prev=""
  for arg in "$@"; do
    if [ "$prev" = "--config" ]; then
      CONFIG_FILE="$arg"
    fi
    prev="$arg"
  done
  if [ -n "$CONFIG_FILE" ]; then
    [ -f "$CONFIG_FILE" ] || die "config file not found: $CONFIG_FILE"
    # shellcheck disable=SC1090
    . "$CONFIG_FILE"
  fi
  while [ $# -gt 0 ]; do
    case "$1" in
      --domain) DOMAIN="$2"; shift 2 ;;
      --acme-email) ACME_EMAIL="$2"; shift 2 ;;
      --proxy) PROXY="$2"; shift 2 ;;
      --trusted-proxy-ranges) RANGES_SOURCE="$2"; shift 2 ;;
      --client-ip-header) CLIENT_IP_HEADER="$2"; shift 2 ;;
      --acme-staging) ACME_STAGING=true; shift ;;
      --fail-closed) FAIL_CLOSED=true; shift ;;
      --image-tag) IMAGE_TAG="$2"; shift 2 ;;
      --plugin-version) PLUGIN_VERSION="$2"; shift 2 ;;
      --config) CONFIG_FILE="$2"; shift 2 ;;
      --root) ROOT="$2"; shift 2 ;;
      --dry-run) DRY_RUN=true; shift ;;
      --yes) ASSUME_YES=true; shift ;;
      --purge) PURGE=true; shift ;;
      *) die "unknown option: $1" ;;
    esac
  done
  # Normalise root: no trailing slash, empty means real root.
  ROOT="${ROOT%/}"
}

validate_config() {
  [ -n "$DOMAIN" ] || die "--domain is required"
  [ -n "$ACME_EMAIL" ] || die "--acme-email is required"
  case "$DOMAIN" in
    *[!a-zA-Z0-9.-]* | .* | *. | *..* | -*)
      die "invalid domain: $DOMAIN" ;;
    *.*) ;;
    *) die "domain must be a fully-qualified hostname: $DOMAIN" ;;
  esac
  case "$ACME_EMAIL" in
    *@*.*) ;;
    *) die "invalid email: $ACME_EMAIL" ;;
  esac
  case "$ACME_EMAIL" in
    *[!a-zA-Z0-9@._%+-]*) die "invalid email: $ACME_EMAIL" ;;
  esac
  case "$PROXY" in
    direct | external) ;;
    *) die "--proxy must be direct or external" ;;
  esac
  if [ "$PROXY" = external ] && [ -z "$RANGES_SOURCE" ]; then
    warn "external proxy mode without --trusted-proxy-ranges:" \
      "forwarded headers will not be trusted"
  fi
  case "$CLIENT_IP_HEADER" in
    *[!a-zA-Z0-9-]*) die "invalid header name: $CLIENT_IP_HEADER" ;;
  esac
  case "$IMAGE_TAG" in
    *[!a-zA-Z0-9._-]*) die "invalid image tag: $IMAGE_TAG" ;;
  esac
  case "$PLUGIN_VERSION" in
    v[0-9]*.[0-9]*.[0-9]*) ;;
    *) die "invalid plugin version: $PLUGIN_VERSION" ;;
  esac
}

confirm() {
  # $1 = prompt
  if [ "$ASSUME_YES" = true ] || [ "$DRY_RUN" = true ]; then
    return 0
  fi
  if [ ! -t 0 ]; then
    die "refusing to proceed without --yes in non-interactive mode"
  fi
  printf '%s [y/N] ' "$1"
  read -r reply
  case "$reply" in
    y | Y | yes | YES) ;;
    *) die "aborted" ;;
  esac
}

run_cmd() {
  if [ "$DRY_RUN" = true ]; then
    log "dry-run: $*"
  else
    log "+ $*"
    "$@"
  fi
}

# ---- state / manifest ----
# State file lines: key=value settings, then records:
#   created <relpath> <mode>
#   backup  <relpath> <backup-relpath>
#   dir     <relpath>
#   unit    <unit-name>
# No secret values are ever written here.
state_path() { printf '%s/%s' "$ROOT" "$STATE_REL"; }

declare -A MANIFEST_CREATED=()
declare -A MANIFEST_BACKUP=()
declare -A MANIFEST_DIRS=()
declare -A MANIFEST_UNITS=()

load_manifest() {
  local state="$ROOT/$STATE_REL" kind a b
  [ -f "$state" ] || return 0
  while read -r kind a b; do
    case "$kind" in
      created) MANIFEST_CREATED["$a"]="$b" ;;
      backup) MANIFEST_BACKUP["$a"]="$b" ;;
      dir) MANIFEST_DIRS["$a"]=1 ;;
      unit) MANIFEST_UNITS["$a"]=1 ;;
    esac
  done <"$state"
}

save_manifest() {
  [ "$DRY_RUN" = true ] && return 0
  local state="$ROOT/$STATE_REL" key
  mkdir -p "$(dirname "$state")"
  {
    printf 'domain=%s\n' "$DOMAIN"
    printf 'proxy=%s\n' "$PROXY"
    printf 'image_tag=%s\n' "$IMAGE_TAG"
    printf 'installed_at=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    for key in "${!MANIFEST_CREATED[@]}"; do
      printf 'created %s %s\n' "$key" "${MANIFEST_CREATED[$key]}"
    done
    for key in "${!MANIFEST_BACKUP[@]}"; do
      printf 'backup %s %s\n' "$key" "${MANIFEST_BACKUP[$key]}"
    done
    for key in "${!MANIFEST_DIRS[@]}"; do
      printf 'dir %s\n' "$key"
    done
    for key in "${!MANIFEST_UNITS[@]}"; do
      printf 'unit %s\n' "$key"
    done
  } | sort >"$state.tmp"
  mv "$state.tmp" "$state"
  chmod 0644 "$state"
}

# ---- rendering ----
# Allowlisted placeholders only. Values come from validated config;
# anything left unrendered is a hard failure.
ranges_available() {
  [ "$PROXY" = external ] &&
    [ -s "$ROOT/etc/linesman-gci/trusted-proxy-ranges.txt" ]
}

trusted_ranges_list() {
  # $1 = indent for list items
  local ranges_file="$ROOT/etc/linesman-gci/trusted-proxy-ranges.txt" cidr
  while IFS= read -r cidr; do
    case "$cidr" in '' | '#'*) continue ;; esac
    printf '%s- "%s"\n' "$1" "$cidr"
  done <"$ranges_file"
}

trusted_block() {
  ranges_available || return 0
  printf '    forwardedHeaders:\n      trustedIPs:\n'
  trusted_ranges_list '        '
}

bouncer_trusted_block() {
  ranges_available || return 0
  printf '          forwardedHeadersTrustedIPs:\n'
  trusted_ranges_list '            '
}

auto_update_value() {
  if [ "$IMAGE_TAG" = latest ]; then
    printf 'registry'
  else
    printf 'disabled'
  fi
}

render_template() {
  # $1 template path, $2 output path
  local acme_ca="" bouncer_ip="" client_env="" access_log_ip=""
  if [ "$ACME_STAGING" = true ]; then
    acme_ca='      caServer: "https://acme-staging-v02.api.letsencrypt.org/directory"'
  fi
  if [ -n "$CLIENT_IP_HEADER" ]; then
    bouncer_ip="          forwardedHeadersCustomName: $CLIENT_IP_HEADER"
    access_log_ip="        $CLIENT_IP_HEADER: keep"
    client_env="CLIENT_IP_HEADER=$(printf '%s' "$CLIENT_IP_HEADER" |
      tr '[:upper:]' '[:lower:]')"
  fi
  DOMAIN="$DOMAIN" ACME_EMAIL="$ACME_EMAIL" IMAGE_TAG="$IMAGE_TAG" \
    TRAEFIK_IMAGE_TAG="$TRAEFIK_IMAGE_TAG" \
    CROWDSEC_IMAGE_TAG="$CROWDSEC_IMAGE_TAG" \
    PLUGIN_VERSION="$PLUGIN_VERSION" \
    APPSEC_UNREACHABLE_BLOCK="$FAIL_CLOSED" \
    AUTO_UPDATE="$(auto_update_value)" \
    ACME_CA_SERVER="$acme_ca" \
    TRUSTED_IPS_WEB="$(trusted_block)" \
    TRUSTED_IPS_WEBSECURE="$(trusted_block)" \
    BOUNCER_CLIENT_IP="$bouncer_ip" \
    BOUNCER_TRUSTED_IPS="$(bouncer_trusted_block)" \
    ACCESS_LOG_CLIENT_IP="$access_log_ip" \
    CLIENT_IP_HEADER_ENV="$client_env" \
    awk '
      function sub_all(line,   name, val) {
        while (match(line, /@[A-Z_]+@/)) {
          name = substr(line, RSTART + 1, RLENGTH - 2)
          if (!(name in ENVIRON)) {
            printf "unrendered placeholder @%s@\n", name > "/dev/stderr"
            exit 1
          }
          val = ENVIRON[name]
          line = substr(line, 1, RSTART - 1) val substr(line, RSTART + RLENGTH)
        }
        return line
      }
      { line = sub_all($0); if (line != "") print line }
    ' "$1" >"$2"
}

# ---- file installation with manifest + rollback bookkeeping ----
ensure_dir() {
  # $1 relpath
  if [ ! -d "$ROOT/$1" ]; then
    if [ "$DRY_RUN" = true ]; then
      log "dry-run: mkdir -p $ROOT/$1"
    else
      mkdir -p "$ROOT/$1"
    fi
    MANIFEST_DIRS["$1"]=1
  fi
}

install_file() {
  # $1 source file (already rendered/final), $2 relpath, $3 mode
  local src="$1" rel="$2" mode="$3" dest="$ROOT/$2"
  ensure_dir "$(dirname "$rel")"
  if [ -f "$dest" ] && cmp -s "$src" "$dest"; then
    chmod "$mode" "$dest" 2>/dev/null || true
    MANIFEST_CREATED["$rel"]="$mode"
    return 0
  fi
  if [ "$DRY_RUN" = true ]; then
    log "dry-run: install -m $mode $rel"
    MANIFEST_CREATED["$rel"]="$mode"
    return 0
  fi
  if [ -f "$dest" ] && [ -z "${MANIFEST_CREATED[$rel]:-}" ]; then
    # Pre-existing file we do not own: back it up once.
    local backup
    backup="$rel.linesman-backup-$(date -u +%Y%m%d%H%M%S)"
    cp -a "$dest" "$ROOT/$backup"
    MANIFEST_BACKUP["$rel"]="$backup"
    RUN_BACKUPS+=("$rel|$backup")
    log "backed up existing $rel -> $backup"
  elif [ ! -f "$dest" ]; then
    RUN_CREATED+=("$rel")
  fi
  install -m "$mode" "$src" "$dest"
  MANIFEST_CREATED["$rel"]="$mode"
  log "installed $rel"
}

install_template() {
  # $1 relpath under templates/ (without .tmpl), $2 mode
  local rel="$1" mode="$2" tmp
  tmp="$(mktemp)"
  render_template "$TEMPLATES_DIR/$rel.tmpl" "$tmp"
  install_file "$tmp" "$rel" "$mode"
  rm -f "$tmp"
}

install_content() {
  # $1 relpath, $2 mode, content on stdin
  local rel="$1" mode="$2" tmp
  tmp="$(mktemp)"
  cat >"$tmp"
  install_file "$tmp" "$rel" "$mode"
  rm -f "$tmp"
}

rollback_run() {
  [ "$INSTALL_OK" = true ] && return 0
  [ "$DRY_RUN" = true ] && return 0
  warn "install failed; rolling back changes from this run"
  local rel entry path backup
  for rel in "${RUN_CREATED[@]:-}"; do
    [ -n "$rel" ] && rm -f "$ROOT/$rel"
  done
  for entry in "${RUN_BACKUPS[@]:-}"; do
    [ -n "$entry" ] || continue
    path="${entry%%|*}"
    backup="${entry##*|}"
    if [ -f "$ROOT/$backup" ]; then
      mv "$ROOT/$backup" "$ROOT/$path"
    fi
  done
  for rel in "${RUN_UNITS[@]:-}"; do
    if [ -n "$rel" ]; then
      systemctl disable --now "$rel" >/dev/null 2>&1 || true
    fi
  done
}

# ---- preflight (checks only; never modifies the host) ----
preflight() {
  if [ -n "$ROOT" ]; then
    log "root prefix $ROOT: skipping host prerequisite checks"
    return 0
  fi
  [ "$(id -u)" -eq 0 ] || die "must run as root (sudo)"
  local missing=()
  command -v podman >/dev/null 2>&1 || missing+=("podman")
  command -v systemctl >/dev/null 2>&1 || missing+=("systemd")
  command -v curl >/dev/null 2>&1 || missing+=("curl")
  if [ "${#missing[@]}" -gt 0 ]; then
    die "missing prerequisites: ${missing[*]} (see deploy/README.md;" \
      "this script does not install host packages)"
  fi
  if [ -r /etc/os-release ]; then
    # shellcheck disable=SC1091
    . /etc/os-release
    case "${ID:-}:${VERSION_ID:-}" in
      almalinux:10* | rocky:10* | rhel:10* | fedora:*) ;;
      *) warn "untested OS ${ID:-unknown} ${VERSION_ID:-}; EL10 family expected" ;;
    esac
  fi
  if command -v ss >/dev/null 2>&1; then
    local port
    for port in 80 443; do
      if ss -tln "sport = :$port" | grep -q LISTEN &&
        ! systemctl is-active --quiet traefik.service; then
        warn "port $port already in use by something other than this stack"
      fi
    done
  fi
  if command -v getent >/dev/null 2>&1; then
    getent hosts "$DOMAIN" >/dev/null 2>&1 ||
      warn "$DOMAIN does not resolve yet; ACME will fail until DNS is set"
  fi
}

# ---- secrets ----
ensure_bouncer_key() {
  local key_file="$ROOT/etc/traefik/secrets/crowdsec-lapi-key"
  ensure_dir "etc/traefik/secrets"
  ensure_dir "etc/crowdsec"
  if [ -s "$key_file" ]; then
    log "reusing existing CrowdSec bouncer key"
  elif [ "$DRY_RUN" = true ]; then
    log "dry-run: generate CrowdSec bouncer key (mode 600)"
    MANIFEST_CREATED["etc/traefik/secrets/crowdsec-lapi-key"]=600
    MANIFEST_CREATED["etc/crowdsec/crowdsec.env"]=600
    return 0
  else
    local key
    if command -v openssl >/dev/null 2>&1; then
      key="$(openssl rand -hex 32)"
    else
      key="$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
    fi
    (umask 077 && printf '%s' "$key" >"$key_file")
    chmod 600 "$key_file"
    RUN_CREATED+=("etc/traefik/secrets/crowdsec-lapi-key")
    MANIFEST_CREATED["etc/traefik/secrets/crowdsec-lapi-key"]=600
    log "generated CrowdSec bouncer key (stored mode 600, not shown)"
  fi
  # CrowdSec-side copy. Enrolment key, if supplied via environment,
  # is written only here and never logged.
  local tmp
  tmp="$(mktemp)"
  {
    printf 'BOUNCER_KEY_traefik=%s\n' "$(cat "$key_file")"
    if [ -n "${CROWDSEC_ENROLL_KEY:-}" ]; then
      printf 'ENROLL_KEY=%s\n' "$CROWDSEC_ENROLL_KEY"
    fi
  } >"$tmp"
  install_file "$tmp" "etc/crowdsec/crowdsec.env" 600
  rm -f "$tmp"
}

fetch_ranges() {
  # Populate trusted-proxy-ranges.txt from --trusted-proxy-ranges.
  local dest_rel="etc/linesman-gci/trusted-proxy-ranges.txt"
  [ "$PROXY" = external ] || return 0
  [ -n "$RANGES_SOURCE" ] || return 0
  ensure_dir "etc/linesman-gci"
  local tmp
  tmp="$(mktemp)"
  case "$RANGES_SOURCE" in
    http://* | https://*)
      if [ "$DRY_RUN" = true ]; then
        log "dry-run: fetch trusted proxy ranges from $RANGES_SOURCE"
        rm -f "$tmp"
        return 0
      fi
      curl -fsSL --max-time 30 "$RANGES_SOURCE" -o "$tmp.raw" ||
        die "could not fetch trusted proxy ranges"
      ;;
    *)
      [ -f "$RANGES_SOURCE" ] ||
        die "trusted proxy ranges file not found: $RANGES_SOURCE"
      cp "$RANGES_SOURCE" "$tmp.raw"
      ;;
  esac
  grep -E '^[0-9a-fA-F:.]+/[0-9]{1,3}$' "$tmp.raw" >"$tmp" || true
  rm -f "$tmp.raw"
  [ -s "$tmp" ] || die "no valid CIDR ranges in $RANGES_SOURCE"
  install_file "$tmp" "$dest_rel" 644
  rm -f "$tmp"
}

write_deploy_env() {
  # Contains the ACME email: mode 600. A local ranges file is
  # recorded as the installed copy so the refresh timer does not
  # depend on the operator's original file persisting.
  local recorded_source="$RANGES_SOURCE"
  case "$RANGES_SOURCE" in
    http://* | https://* | "") ;;
    *) recorded_source="$ROOT/etc/linesman-gci/trusted-proxy-ranges.txt" ;;
  esac
  install_content "$DEPLOY_ENV_REL" 600 <<EOF2
DOMAIN=$DOMAIN
ACME_EMAIL=$ACME_EMAIL
PROXY=$PROXY
RANGES_SOURCE=$recorded_source
CLIENT_IP_HEADER=$CLIENT_IP_HEADER
ACME_STAGING=$ACME_STAGING
FAIL_CLOSED=$FAIL_CLOSED
IMAGE_TAG=$IMAGE_TAG
PLUGIN_VERSION=$PLUGIN_VERSION
EOF2
}

install_templates_copy() {
  # Host keeps a copy of the templates for the maintenance timers.
  local src rel
  while IFS= read -r src; do
    rel="${src#"$TEMPLATES_DIR"/}"
    install_file "$src" "usr/local/share/linesman-deploy/templates/$rel" 644
  done <<EOF2
$(find "$TEMPLATES_DIR" -name '*.tmpl' -type f | sort)
EOF2
}

validate_quadlet_units() {
  # MemoryMax-style invalid keys make the Quadlet generator reject
  # units silently at daemon-reload; dry-run it so generator errors
  # fail the install loudly, before any service starts. Skipped
  # when the generator binary is absent (e.g. stubbed tests).
  [ "$DRY_RUN" = true ] && return 0
  local quadlet="" candidate
  for candidate in /usr/libexec/podman/quadlet /usr/lib/podman/quadlet; do
    if [ -x "$candidate" ]; then
      quadlet="$candidate"
      break
    fi
  done
  if [ -z "$quadlet" ]; then
    warn "quadlet generator not found; skipping unit validation"
    return 0
  fi
  log "validating Quadlet units with $quadlet -dryrun"
  QUADLET_UNIT_DIRS="$ROOT/etc/containers/systemd" \
    "$quadlet" -dryrun >/dev/null ||
    die "Quadlet unit validation failed (see generator output above)"
}

wait_for_health() {
  # $1 description, $2 url
  [ "$DRY_RUN" = true ] && return 0
  local _
  for _ in $(seq 1 30); do
    if curl -fsS --max-time 5 "$2" >/dev/null 2>&1; then
      log "$1 healthy"
      return 0
    fi
    sleep 2
  done
  die "$1 did not become healthy: $2"
}

cmd_install() {
  validate_config
  preflight
  load_manifest
  confirm "Install Linesman GCI stack for $DOMAIN?"
  trap rollback_run ERR

  # Directories (data dirs are kept on uninstall, removed on purge).
  local d
  for d in \
    etc/containers/systemd etc/traefik/dynamic etc/traefik/secrets \
    etc/crowdsec/acquis.d etc/linesman-gci etc/logrotate.d \
    etc/systemd/system usr/local/sbin \
    var/lib/traefik/acme var/lib/traefik/plugins var/log/traefik \
    var/lib/linesman-deploy; do
    ensure_dir "$d"
  done
  if [ "$DRY_RUN" != true ]; then
    chmod 700 "$ROOT/var/lib/traefik/acme" "$ROOT/etc/traefik/secrets" ||
      true
    touch "$ROOT/var/log/traefik/access.log"
    chmod 644 "$ROOT/var/log/traefik/access.log"
  fi

  fetch_ranges
  ensure_bouncer_key
  write_deploy_env

  # Quadlet units.
  local unit
  for unit in edge.network crowdsec-config.volume crowdsec-data.volume \
    crowdsec.container linesman-gci.container traefik.container; do
    install_template "etc/containers/systemd/$unit" 644
  done

  # Service configuration.
  install_template "etc/traefik/traefik.yml" 644
  install_template "etc/traefik/dynamic/linesman.yml" 644
  install_template "etc/crowdsec/acquis.d/traefik.yaml" 644
  install_template "etc/crowdsec/acquis.d/appsec.yaml" 644
  install_template "etc/linesman-gci/linesman.env" 644
  install_template "etc/logrotate.d/linesman-traefik" 644

  # Maintenance scripts + timers.
  local script
  for script in linesman-render linesman-proxy-ranges \
    linesman-plugin-update; do
    install_template "usr/local/sbin/$script" 755
  done
  local timer
  for timer in linesman-crowdsec-hub-update linesman-plugin-update \
    linesman-proxy-ranges linesman-image-prune; do
    install_template "etc/systemd/system/$timer.service" 644
    install_template "etc/systemd/system/$timer.timer" 644
  done
  if [ "$IMAGE_TAG" = latest ]; then
    ensure_dir "etc/systemd/system/podman-auto-update.timer.d"
    install_template \
      "etc/systemd/system/podman-auto-update.timer.d/linesman.conf" 644
  fi
  install_templates_copy

  # Pull images, then start in dependency order.
  run_cmd podman pull "ghcr.io/aterfax/linesman-gci:$IMAGE_TAG"
  run_cmd podman pull "docker.io/library/traefik:$TRAEFIK_IMAGE_TAG"
  run_cmd podman pull "docker.io/crowdsecurity/crowdsec:$CROWDSEC_IMAGE_TAG"
  run_cmd systemctl daemon-reload
  validate_quadlet_units
  # Dependency oneshots left active(exited) by a previous install
  # satisfy Requires= without recreating the network/volumes;
  # restart them explicitly so the resources actually exist.
  run_cmd systemctl restart edge-network.service \
    crowdsec-config-volume.service crowdsec-data-volume.service
  run_cmd systemctl start crowdsec.service
  RUN_UNITS+=(crowdsec.service)
  run_cmd systemctl start linesman-gci.service
  RUN_UNITS+=(linesman-gci.service)
  wait_for_health "Linesman" "http://172.30.0.12:3000/api/health"
  run_cmd systemctl start traefik.service
  RUN_UNITS+=(traefik.service)

  local t
  for t in "${TIMERS[@]}"; do
    if [ "$t" = podman-auto-update.timer ] && [ "$IMAGE_TAG" != latest ]; then
      continue
    fi
    run_cmd systemctl enable --now "$t"
    MANIFEST_UNITS["$t"]=1
    RUN_UNITS+=("$t")
  done
  if [ "$PROXY" = external ] && [ -n "$RANGES_SOURCE" ]; then
    run_cmd systemctl enable --now "$PROXY_TIMER"
    MANIFEST_UNITS["$PROXY_TIMER"]=1
    RUN_UNITS+=("$PROXY_TIMER")
  fi
  for t in "${SERVICES[@]}"; do
    MANIFEST_UNITS["$t"]=1
  done

  save_manifest
  INSTALL_OK=true
  trap - ERR
  log ""
  log "Linesman GCI installed for https://$DOMAIN"
  log "Config:  $ROOT/etc/linesman-gci/deploy.env"
  log "Secrets: generated on-host, mode 600 (never printed)"
  log "Verify:  $0 verify"
  log "Remove:  $0 uninstall   (add --purge to also remove data/certs)"
}

cmd_uninstall() {
  load_manifest
  if [ "${#MANIFEST_CREATED[@]}" -eq 0 ]; then
    die "no install manifest found at $(state_path); nothing to uninstall"
  fi
  if [ "$PURGE" = true ]; then
    confirm "Uninstall Linesman GCI stack AND purge data/certs/secrets?"
  else
    confirm "Uninstall Linesman GCI stack (data/certs/secrets kept)?"
  fi

  local unit
  for unit in "${SERVICES[@]}" "${TIMERS[@]}" "$PROXY_TIMER"; do
    run_cmd systemctl disable --now "$unit" || true
  done

  # Remove created files, except data/secrets unless purging.
  local rel
  for rel in "${!MANIFEST_CREATED[@]}"; do
    case "$rel" in
      etc/traefik/secrets/* | etc/crowdsec/crowdsec.env)
        if [ "$PURGE" != true ]; then
          log "keeping $rel (use --purge to remove)"
          continue
        fi
        ;;
    esac
    if [ "$DRY_RUN" = true ]; then
      log "dry-run: rm $ROOT/$rel"
    else
      rm -f "$ROOT/$rel"
      log "removed $rel"
    fi
  done

  # Restore backups of pre-existing files.
  for rel in "${!MANIFEST_BACKUP[@]}"; do
    if [ "$DRY_RUN" = true ]; then
      log "dry-run: restore $ROOT/$rel from backup"
    elif [ -f "$ROOT/${MANIFEST_BACKUP[$rel]}" ]; then
      mv "$ROOT/${MANIFEST_BACKUP[$rel]}" "$ROOT/$rel"
      log "restored $rel"
    fi
  done

  if [ "$PURGE" = true ]; then
    local d
    for d in var/lib/traefik var/log/traefik etc/traefik/secrets; do
      if [ "$DRY_RUN" = true ]; then
        log "dry-run: rm -rf $ROOT/$d"
      else
        rm -rf "${ROOT:?}/$d"
        log "purged $d"
      fi
    done
    run_cmd podman volume rm linesman-crowdsec-config \
      linesman-crowdsec-data || true
  fi

  # Remove now-empty directories we created, deepest first.
  if [ "$DRY_RUN" != true ]; then
    local sorted
    sorted="$(printf '%s\n' "${!MANIFEST_DIRS[@]}" |
      awk -F/ '{print NF, $0}' | sort -rn | cut -d' ' -f2-)"
    while IFS= read -r rel; do
      if [ -n "$rel" ]; then
        rmdir "$ROOT/$rel" 2>/dev/null || true
      fi
    done <<EOF2
$sorted
EOF2
    rm -f "$(state_path)"
    rmdir "$ROOT/var/lib/linesman-deploy" 2>/dev/null || true
  else
    log "dry-run: rm $(state_path)"
  fi

  run_cmd systemctl daemon-reload || true
  log "Uninstall complete."
  if [ "$PURGE" != true ]; then
    log "Data, certificates and secrets kept; reinstall reuses them."
  fi
}

cmd_status() {
  load_manifest
  if [ -f "$(state_path)" ]; then
    grep -E '^(domain|proxy|image_tag|installed_at)=' "$(state_path)" ||
      true
  else
    log "not installed (no manifest at $(state_path))"
    return 0
  fi
  local unit
  for unit in "${SERVICES[@]}" "${TIMERS[@]}" "$PROXY_TIMER"; do
    printf '%-40s %s\n' "$unit" \
      "$(systemctl is-active "$unit" 2>/dev/null || echo inactive)"
  done
}

cmd_verify() {
  load_manifest
  [ -f "$(state_path)" ] || die "not installed (no manifest)"
  # Domain from deploy.env (non-secret config).
  if [ -f "$ROOT/$DEPLOY_ENV_REL" ]; then
    # shellcheck disable=SC1090
    . "$ROOT/$DEPLOY_ENV_REL"
  fi
  local failures=0 unit
  check() {
    # $1 description, rest = command
    local desc="$1"
    shift
    if "$@" >/dev/null 2>&1; then
      log "ok: $desc"
    else
      log "FAIL: $desc"
      failures=$((failures + 1))
    fi
  }
  for unit in "${SERVICES[@]}"; do
    check "$unit active" systemctl is-active --quiet "$unit"
  done
  for unit in "${TIMERS[@]}"; do
    check "$unit enabled" systemctl is-enabled --quiet "$unit"
  done
  check "Linesman health (internal)" \
    curl -fsS --max-time 5 http://172.30.0.12:3000/api/health
  if [ -n "$DOMAIN" ]; then
    check "HTTPS health for $DOMAIN" \
      curl -fsS --max-time 10 --resolve "$DOMAIN:443:127.0.0.1" \
      "https://$DOMAIN/api/health"
    # AppSec probe: a sensitive-file path must be blocked (403).
    local code
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 \
      --resolve "$DOMAIN:443:127.0.0.1" "https://$DOMAIN/.env" ||
      echo 000)"
    if [ "$code" = 403 ]; then
      log "ok: AppSec blocks sensitive-file probe (403)"
    else
      log "FAIL: AppSec probe returned $code, expected 403"
      failures=$((failures + 1))
    fi
  fi
  if [ "$failures" -gt 0 ]; then
    die "$failures verification check(s) failed"
  fi
  log "All verification checks passed."
}

main() {
  parse_args "$@"
  case "$COMMAND" in
    install) cmd_install ;;
    uninstall) cmd_uninstall ;;
    status) cmd_status ;;
    verify) cmd_verify ;;
  esac
}

main "$@"
