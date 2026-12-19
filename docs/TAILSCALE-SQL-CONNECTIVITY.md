# Tailscale userspace SQL connectivity

The backend can optionally route approved SQL Server connections through a local
Tailscale SOCKS5 proxy. It uses userspace networking and does not require
`/dev/net/tun`.

## Runtime

The Railway service root is expected to be `server`. The `server/Dockerfile`
installs the Tailscale Debian package and starts `src/start.js`; that entry point
starts and supervises `tailscaled` before importing the Express API. The SOCKS5
listener is restricted to `127.0.0.1:1055`. Do not expose it as a Railway
public port.

Enable the feature only after the Tailscale identity, network policy, SQL login,
and SQL certificate have been verified:

- `TAILSCALE_ENABLED=true`
- `TAILSCALE_AUTH_KEY` — runtime secret for a narrowly scoped, tagged,
  ephemeral Tailscale node. The key is passed to the CLI through an inherited
  pipe-backed file descriptor; it is not included in command arguments or logs.
- `TAILSCALE_ALLOWED_SQL_DESTINATIONS` — comma-separated exact IP:port pairs
  permitted for SQL connections. The known shop endpoint is
  `100.99.201.49:51535`.
- `TAILSCALE_SQL_TLS_SERVER_NAME` — the verified DNS name or IP identity present
  in the Sigma/Website SQL Server certificate.
- `ADMIN_AUTH_SQL_TLS_SERVER_NAME` — set independently to the verified
  certificate identity if Admin Auth SQL is enabled through this tunnel.

The SOCKS proxy bind address and port default to `127.0.0.1` and `1055`.
`TAILSCALE_STARTUP_TIMEOUT_MS`, `TAILSCALE_RESTART_DELAY_MS`, and
`TAILSCALE_MAX_RESTARTS` control bounded readiness/recovery attempts.
`TAILSCALE_MAX_RESTARTS` counts retries after the initial startup attempt.
`GET /api/health` reports API, MongoDB, Tailscale, and SOCKS5 states without
returning addresses, error messages, or credentials.

SIGTERM and SIGINT stop accepting HTTP requests, drain connections with a
bounded timeout, close SQL pools and MongoDB, and then stop the Tailscale
daemon. Startup readiness failures retry up to the configured bound before the
service exits unsuccessfully.

Do not add an Admin Auth SQL endpoint to the allowlist unless its host has been
independently verified. Admin Auth has separate `ADMIN_AUTH_SQL_*` variables;
the application does not assume it shares the Sigma/Website SQL host or TLS
certificate identity.

## Network and SQL safeguards

The tailnet policy should allow only the tagged backend node to reach the shop
node on TCP port `51535`. Do not advertise subnet routes, enable an exit node, or
open SQL Server to the public internet. The backend requests no route acceptance
and enables Tailscale shields-up.

When Tailscale routing is enabled, every SQL config must use an explicit IP and
TCP port listed in `TAILSCALE_ALLOWED_SQL_DESTINATIONS`. SQL Browser/named
instance discovery is not supported. The connector fails closed when the
proxy is not ready, the destination is unapproved, or TLS encryption and
certificate verification are not enabled.

The Sigma database remains read-only through its existing SELECT-only query
guard and rolled-back transactions. Keep both commerce flags explicitly `NO`:

```text
COMMERCE_SQL_ENABLED=NO
CUSTOMER_COMMERCE_SQL_ENABLED=NO
```

## Local validation

`tests/socks5Connector.test.js` exercises SOCKS5 behavior against local mock
sockets only. It does not connect to Sigma, Website SQL, Admin Auth SQL,
Railway, or any production service. A production TLS handshake still requires
owner confirmation of the SQL certificate identity and a separately approved
staging environment.
