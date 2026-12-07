#!/usr/bin/env bash
# Deploy script tests: render checks + stubbed install/uninstall
# against a fake root. No root, no systemd, no network required.
set -uo pipefail

DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
INSTALL="$DEPLOY_DIR/install.sh"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

PASS=0
FAIL=0
ok() {
  PASS=$((PASS + 1))
  printf 'ok %d - %s\n' "$PASS" "$1"
}
not_ok() {
  FAIL=$((FAIL + 1))
  printf 'FAIL - %s\n' "$1" >&2
}
assert() {
  # $1 description, rest = command
  local desc="$1"
  shift
  if "$@" >/dev/null 2>&1; then ok "$desc"; else not_ok "$desc"; fi
}
assert_contains() {
  # $1 description, $2 file, $3 fixed string
  if grep -qF "$3" "$2" 2>/dev/null; then ok "$1"; else not_ok "$1"; fi
}
assert_not_contains() {
  if grep -qF "$3" "$2" 2>/dev/null; then not_ok "$1"; else ok "$1"; fi
}


assert_eq() {
  # $1 description, $2 expected, $3 actual
  if [ "$2" = "$3" ]; then ok "$1"; else not_ok "$1 (expected $2, got $3)"; fi
}

# ---- PATH stubs: log invocations, succeed, curl fakes health/403 ----
STUB_BIN="$WORK/bin"
mkdir -p "$STUB_BIN"
export STUB_LOG="$WORK/stub.log"
for cmd in systemctl podman; do
  cat >"$STUB_BIN/$cmd" <<'EOF'
#!/usr/bin/env bash
echo "$(basename "$0") $*" >>"$STUB_LOG"
case "$*" in
  *is-active* | *is-enabled*) echo active ;;
esac
exit 0
EOF
  chmod +x "$STUB_BIN/$cmd"
done
cat >"$STUB_BIN/curl" <<'EOF'
#!/usr/bin/env bash
echo "curl $*" >>"$STUB_LOG"
case "$*" in
  *'%{http_code}'*) printf '403' ;;
  *api.github.com*) echo '{"tag_name": "v9.9.9"}' ;;
  *) echo '{"status":"ok"}' ;;
esac
exit 0
EOF
chmod +x "$STUB_BIN/curl"
export PATH="$STUB_BIN:$PATH"

run_install() {
  # $1 root, rest = extra flags
  local root="$1"
  shift
  "$INSTALL" install --root "$root" --yes \
    --domain gci.example.com --acme-email admin@example.com "$@"
}

snapshot() {
  # File list + content hashes, excluding state timestamps and secrets.
  (cd "$1" && find . -type f \
    ! -path './var/lib/linesman-deploy/state' \
    ! -name 'crowdsec-lapi-key' ! -name 'crowdsec.env' \
    -print0 | sort -z | xargs -0 sha256sum 2>/dev/null)
}

# ================= direct mode install =================
ROOT1="$WORK/root1"
mkdir -p "$ROOT1/etc/traefik"
echo "pre-existing operator file" >"$ROOT1/etc/traefik/traefik.yml"
: >"$STUB_LOG"

assert "direct install succeeds" run_install "$ROOT1"
assert_contains "traefik router host rendered" \
  "$ROOT1/etc/traefik/dynamic/linesman.yml" "Host(\`gci.example.com\`)"
assert_contains "acme email rendered" \
  "$ROOT1/etc/traefik/traefik.yml" 'admin@example.com'
assert_not_contains "no trusted IPs in direct mode" \
  "$ROOT1/etc/traefik/traefik.yml" "trustedIPs"
assert_not_contains "no staging CA by default" \
  "$ROOT1/etc/traefik/traefik.yml" "acme-staging"
assert_contains "appsec fail-open by default" \
  "$ROOT1/etc/traefik/dynamic/linesman.yml" \
  "crowdsecAppsecUnreachableBlock: false"
assert_contains "only traefik publishes ports" \
  "$ROOT1/etc/containers/systemd/traefik.container" "PublishPort=443:443"
assert_not_contains "linesman publishes nothing" \
  "$ROOT1/etc/containers/systemd/linesman-gci.container" "PublishPort"
assert_contains "auto-update on latest" \
  "$ROOT1/etc/containers/systemd/linesman-gci.container" "AutoUpdate=registry"
assert "pre-existing file backed up" \
  bash -c "ls '$ROOT1'/etc/traefik/traefik.yml.linesman-backup-* >/dev/null"
assert "manifest exists" test -f "$ROOT1/var/lib/linesman-deploy/state"
assert_not_contains "manifest has no secret material" \
  "$ROOT1/var/lib/linesman-deploy/state" "BOUNCER_KEY"
key_mode="$(stat -c '%a' "$ROOT1/etc/traefik/secrets/crowdsec-lapi-key")"
assert_eq "bouncer key mode 600" 600 "$key_mode"
env_mode="$(stat -c '%a' "$ROOT1/etc/crowdsec/crowdsec.env")"
assert_eq "crowdsec env mode 600" 600 "$env_mode"
assert "no unrendered placeholders anywhere" \
  bash -c "! grep -rE '@[A-Z_]+@' '$ROOT1/etc' '$ROOT1/usr' \
    --exclude-dir=templates"
assert_contains "services started in order" "$STUB_LOG" \
  "systemctl start crowdsec.service"
assert_contains "images pulled" "$STUB_LOG" \
  "podman pull ghcr.io/aterfax/linesman-gci:latest"
assert_not_contains "no invalid MemoryMax quadlet key" \
  "$ROOT1/etc/containers/systemd/traefik.container" "MemoryMax"
assert_contains "memory cap via PodmanArgs" \
  "$ROOT1/etc/containers/systemd/crowdsec.container" \
  "PodmanArgs=--memory=384m --memory-swap=384m"
assert_contains "collections env quoted" \
  "$ROOT1/etc/containers/systemd/crowdsec.container" \
  'Environment="COLLECTIONS=crowdsecurity/traefik'
assert_contains "dependency units restarted" "$STUB_LOG" \
  "systemctl restart edge-network.service"
deploy_env_mode="$(stat -c '%a' "$ROOT1/etc/linesman-gci/deploy.env")"
assert_eq "deploy.env mode 600" 600 "$deploy_env_mode"
assert_contains "alias headers deleted" \
  "$ROOT1/etc/traefik/traefik.yml" "aliasHeadersStrategy: delete"
assert_contains "stream startup not blocking" \
  "$ROOT1/etc/traefik/dynamic/linesman.yml" "streamStartupBlock: false"

# Idempotence: second install changes nothing (bar state timestamp).
before="$(snapshot "$ROOT1")"
key_before="$(cat "$ROOT1/etc/traefik/secrets/crowdsec-lapi-key")"
assert "second install succeeds" run_install "$ROOT1"
after="$(snapshot "$ROOT1")"
assert_eq "install is idempotent" "$before" "$after"
assert_eq "bouncer key reused on reinstall" "$key_before" \
  "$(cat "$ROOT1/etc/traefik/secrets/crowdsec-lapi-key")"

# Status + verify with stubs.
assert "status succeeds" "$INSTALL" status --root "$ROOT1"
assert "verify succeeds" "$INSTALL" verify --root "$ROOT1"

# Uninstall: stack gone, backup restored, data/secrets kept.
assert "uninstall succeeds" "$INSTALL" uninstall --root "$ROOT1" --yes
assert "quadlet removed" \
  test ! -e "$ROOT1/etc/containers/systemd/traefik.container"
assert_contains "pre-existing file restored" \
  "$ROOT1/etc/traefik/traefik.yml" "pre-existing operator file"
assert "secret kept without purge" \
  test -f "$ROOT1/etc/traefik/secrets/crowdsec-lapi-key"
assert "manifest removed" \
  test ! -e "$ROOT1/var/lib/linesman-deploy/state"

# Reinstall + purge uninstall: everything gone.
assert "reinstall after uninstall" run_install "$ROOT1"
assert "purge uninstall succeeds" \
  "$INSTALL" uninstall --root "$ROOT1" --yes --purge
assert "secret purged" \
  test ! -e "$ROOT1/etc/traefik/secrets/crowdsec-lapi-key"
assert "acme data purged" test ! -e "$ROOT1/var/lib/traefik"

# ================= external proxy mode =================
ROOT2="$WORK/root2"
mkdir -p "$ROOT2"
printf '192.0.2.0/24\n198.51.100.0/24\nnot-a-cidr\n' >"$WORK/ranges.txt"
assert "external install succeeds" run_install "$ROOT2" \
  --proxy external --trusted-proxy-ranges "$WORK/ranges.txt" \
  --client-ip-header X-Real-Client-IP --fail-closed --acme-staging
assert_contains "trusted ranges rendered" \
  "$ROOT2/etc/traefik/traefik.yml" '"192.0.2.0/24"'
assert_not_contains "invalid range filtered" \
  "$ROOT2/etc/traefik/traefik.yml" "not-a-cidr"
assert_contains "bouncer client-ip header wired" \
  "$ROOT2/etc/traefik/dynamic/linesman.yml" \
  "forwardedHeadersCustomName: X-Real-Client-IP"
assert_contains "linesman client-ip header wired" \
  "$ROOT2/etc/linesman-gci/linesman.env" \
  "CLIENT_IP_HEADER=x-real-client-ip"
assert_contains "fail-closed rendered" \
  "$ROOT2/etc/traefik/dynamic/linesman.yml" \
  "crowdsecAppsecUnreachableBlock: true"
assert_contains "staging CA rendered" \
  "$ROOT2/etc/traefik/traefik.yml" "acme-staging-v02"
assert_contains "proxy ranges timer enabled" "$STUB_LOG" \
  "enable --now linesman-proxy-ranges.timer"
assert_contains "bouncer trusted IPs rendered" \
  "$ROOT2/etc/traefik/dynamic/linesman.yml" \
  "forwardedHeadersTrustedIPs:"
assert_contains "access log keeps client-ip header" \
  "$ROOT2/etc/traefik/traefik.yml" "X-Real-Client-IP: keep"
assert_contains "local ranges source recorded as installed copy" \
  "$ROOT2/etc/linesman-gci/deploy.env" \
  "RANGES_SOURCE=$ROOT2/etc/linesman-gci/trusted-proxy-ranges.txt"

# Pinned image tag disables auto-update.
ROOT3="$WORK/root3"
mkdir -p "$ROOT3"
assert "pinned install succeeds" run_install "$ROOT3" \
  --image-tag sha-0123456
assert_contains "pinned tag rendered" \
  "$ROOT3/etc/containers/systemd/linesman-gci.container" \
  "linesman-gci:sha-0123456"
assert_contains "auto-update disabled when pinned" \
  "$ROOT3/etc/containers/systemd/linesman-gci.container" \
  "AutoUpdate=disabled"

# Dry-run changes nothing.
ROOT4="$WORK/root4"
mkdir -p "$ROOT4"
assert "dry-run succeeds" run_install "$ROOT4" --dry-run
assert "dry-run wrote no files" \
  bash -c "[ -z \"\$(find '$ROOT4' -type f)\" ]"

# Validation failures.
assert "bad domain rejected" \
  bash -c "! '$INSTALL' install --root '$WORK/root5' --yes \
    --domain 'bad domain!' --acme-email admin@example.com"
assert "missing domain rejected" \
  bash -c "! '$INSTALL' install --root '$WORK/root5' --yes \
    --acme-email admin@example.com"

# Failure injection: podman pull fails -> rollback of created files.
cat >"$STUB_BIN/podman" <<'EOF'
#!/usr/bin/env bash
echo "podman $*" >>"$STUB_LOG"
exit 1
EOF
chmod +x "$STUB_BIN/podman"
ROOT6="$WORK/root6"
mkdir -p "$ROOT6"
if run_install "$ROOT6" >/dev/null 2>&1; then
  not_ok "failing install exits non-zero"
else
  ok "failing install exits non-zero"
fi
assert "rollback removed created quadlet" \
  test ! -e "$ROOT6/etc/containers/systemd/traefik.container"
assert "rollback removed created config" \
  test ! -e "$ROOT6/etc/traefik/traefik.yml"
# Restore podman stub.
cat >"$STUB_BIN/podman" <<'EOF'
#!/usr/bin/env bash
echo "podman $*" >>"$STUB_LOG"
exit 0
EOF
chmod +x "$STUB_BIN/podman"

# ================= secret / personal-info scan =================
# No real-looking emails (example.com only), no public IPv4 literals
# (private/container/documentation ranges allowed), no key material.
scan_fail=0
if grep -rEo '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}' \
  "$DEPLOY_DIR" --exclude-dir=tests |
  grep -v '@example\.com$' | grep -q .; then
  scan_fail=1
fi
if grep -rEo '\b([0-9]{1,3}\.){3}[0-9]{1,3}\b' "$DEPLOY_DIR" |
  grep -vE ':(172\.(1[6-9]|2[0-9]|3[01])\.|192\.0\.2\.|198\.51\.100\.|203\.0\.113\.|127\.0\.0\.1|0\.0\.0\.0)' |
  grep -q .; then
  scan_fail=1
fi
if grep -rqE 'BEGIN [A-Z ]*PRIVATE KEY|ssh-(rsa|ed25519) AAAA' \
  "$DEPLOY_DIR"; then
  scan_fail=1
fi
assert_eq "secret/personal-info scan clean" 0 "$scan_fail"

# Shell syntax on everything.
syntax_fail=0
for f in "$INSTALL" "$DEPLOY_DIR"/templates/usr/local/sbin/*.tmpl \
  "$DEPLOY_DIR/tests/run.sh"; do
  bash -n "$f" || syntax_fail=1
done
assert_eq "bash syntax clean" 0 "$syntax_fail"

echo
echo "passed: $PASS, failed: $FAIL"
[ "$FAIL" -eq 0 ]
