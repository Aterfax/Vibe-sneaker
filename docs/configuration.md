# Configuration and relay security

Server roster, relay security model, proxy headers and limits. For an overview and quick start, see the [README](../README.md).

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
viewers of that server may see, for example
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
`persian-gulf`, `syria`, `afghanistan`, `falklands`, `germany`, `iraq`,
`kola`, `marianas`, `marianas-wwii`, `nevada`, `normandy`, `sinai`,
`the-channel`.

Endpoint addresses, whitelist patterns and passwords are **not** sent to
browsers. If a roster entry needs a password, put it in a git-ignored
`config/*.local.json` file and set `TACVIEW_CONFIG_PATH` accordingly ,
never commit real passwords. Note the Tacview handshake itself sends the
password in clear text over TCP; only use it on networks you trust.

The relay is unauthenticated by design, for public telemetry feeds. The
caps above bound abuse, but if you deploy it publicly and want access
control, put it behind an authenticating reverse proxy. If that proxy sets
`X-Forwarded-For`, also set `TRUST_PROXY=true` so per-IP limits use the
real client address; leave it unset otherwise, as the header is spoofable
by direct clients. Note some CDNs append the real address
to a client-supplied `X-Forwarded-For` instead of replacing it, leaving
its first entry spoofable; behind such a CDN also set `CLIENT_IP_HEADER`
to the header your CDN overwrites with the real client address, so limits
use that header instead. For defence in depth, set `TRUSTED_PROXY_IPS` to a
comma-separated list of your proxy's peer IPs/CIDRs (IPv4 and IPv6, e.g.
`127.0.0.1,::1` for a same-host proxy): when set it supersedes
`TRUST_PROXY`, and forwarded headers are honoured only from listed peers,
so a direct client cannot spoof them even if it can reach the process.
Invalid entries are ignored with a startup warning, and a list with no
valid entries trusts nobody. Behind a CDN the list would be its published
ranges, which change over time, keep it updated and still restrict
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

## Container configuration

Configuration is via environment variables (see `.env.example` in the
repo root), for example `-e TRUST_PROXY=true` behind a trusted reverse
proxy. To use a custom server roster, mount it into the container and
point `TACVIEW_CONFIG_PATH` at it:

```sh
docker run --rm -p 3000:3000 \
  -v "$PWD/servers.local.json:/app/config/servers.local.json:ro" \
  -e TACVIEW_CONFIG_PATH=config/servers.local.json \
  ghcr.io/aterfax/linesman-gci:latest
```

`HOST` and `PORT` control the listen address (defaults `0.0.0.0:3000`).
For a full production stack, see [deploy/README.md](../deploy/README.md).
