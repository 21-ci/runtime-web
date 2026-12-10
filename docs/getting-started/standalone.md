# Standalone console

Run the console as its own web service and connect it to a 21 Cloud Runtime (rt) you already operate.
The [all-in-one install](install.md) runs the console as an App on rt; use this page when the console
should live elsewhere: another host, your own reverse proxy or a container platform.

The console keeps its own data (users, orgs, audit, sessions) in one SQLite file under the data directory.
The runtime's operator token stays on the console server, sealed at rest; browsers never see it.

## 1. Start the console

With Docker:

```sh
docker build -f Dockerfile.console -t runtime-web-console .
docker run -d --name rtweb-console -p 8080:8080 -v rtweb-console:/data \
  -e RTWEB_ORIGIN=https://console.example.com \
  -e RTWEB_APPS_URL=https://apps.example.com \
  runtime-web-console
```

Or with Node 22.13 or newer from a checkout:

```sh
npm --prefix web ci && npm --prefix web run build
npm --prefix server ci --omit=dev
RTWEB_ORIGIN=https://console.example.com RTWEB_APPS_URL=https://apps.example.com \
  npm --prefix server run start:standalone
```

Put TLS in front (Caddy, nginx, a load balancer) at `RTWEB_ORIGIN`. If the proxy adds `X-Forwarded-For`,
list its address in `RTWEB_TRUSTED_PROXIES` so rate limits see the real client address.

## 2. Create the admin

On first start the console prints a setup token (also kept in `<data>/setup.token`), unless you set
`RTWEB_SETUP_TOKEN`. Open `RTWEB_ORIGIN`, enter the token and create the first admin. A runtime is not
needed yet.

## 3. Connect the runtime

In the console, open the runtime connection settings and enter the control API URL (for example
`https://rt.example.com:8081`) and the operator (root) token. The console checks both against the runtime
before it saves them, and creates the default org once connected. A plain `http://` URL is accepted only
for loopback or private addresses.

To fix the connection in configuration instead, set `RTWEB_RUNTIME_URL` and `RTWEB_RUNTIME_TOKEN` (or
`RTWEB_RUNTIME_TOKEN_FILE`); the console then shows it read-only. Disconnecting forgets the token; it
deletes nothing on the runtime.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `RTWEB_ORIGIN` | required | Public console origin |
| `RTWEB_APPS_URL` | required | Apps origin (as for the all-in-one install) |
| `RTWEB_DATA_DIR` | `./data` (`/data` in Docker) | Database, blobs, generated seal key and setup token |
| `RTWEB_PORT` / `RTWEB_HOST` | `8080` / `0.0.0.0` | Listen address |
| `RTWEB_SEAL_KEY[_FILE]` | generated into `<data>/seal.key` | 32-byte base64 key sealing stored secrets |
| `RTWEB_SETUP_TOKEN[_FILE]` | generated into `<data>/setup.token` | First-run setup token |
| `RTWEB_RUNTIME_URL`, `RTWEB_RUNTIME_TOKEN[_FILE]` | unset | Runtime connection fixed by configuration |
| `RTWEB_TRUSTED_PROXIES` | unset | Comma-separated proxy IPs/CIDRs allowed to set `X-Forwarded-For` |
| `RTWEB_WEB_DIST` | `web/dist` | Built console assets |

Back up the whole data directory. Keep `RTWEB_SEAL_KEY` outside it in production (`RTWEB_SEAL_KEY_FILE`
from a secret store) so a copy of the database alone does not reveal the runtime token.
