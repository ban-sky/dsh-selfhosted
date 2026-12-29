# dsh-selfhosted

[中文](README.md) | English

Self-hosted **DeepSeek Harness** that follows the DSH version used by the official 1Panel app, with a bundled HTTPS sign-in gateway, Docker Compose and a 1Panel app.

Current version: **0.4.0-rc.1-r1** (based on official `dsh-v0.4.0-rc.1`; project revision `r1`)

## Why this project

The official DeepSeek Harness 1Panel app and Docker image protect access with a Caddy HTTP Basic Auth popup, which is crude and a poor fit for public exposure. This project puts a Node.js sign-in gateway in front of the official version:

- Polished sign-in page (Chinese / English, mobile-friendly, password visibility toggle, error messages, and a dedicated sign-out confirmation page);
- Passwords are hashed with scrypt and compared in constant time; plaintext is never stored;
- Session cookie `__Host-dsh_session` with `HttpOnly`, `Secure`, `SameSite=Lax`, 7-day default lifetime and explicit sign-out;
- 5 consecutive failed sign-ins from the same source lock it for 5 minutes;
- `Host`, `Origin` and `Referer` validation; client cookies and proxy headers are stripped before forwarding;
- DSH listens only on `127.0.0.1:3080` inside the container; its launch token is used only by the gateway and redacted from logs;
- Self-signed certificate is generated automatically; custom certificates can be mounted.

Differences from the official 1Panel app:

| Item | Official `deepseek-harness` | This project `dsh-custom` |
| --- | --- | --- |
| Image | `1panel/deepseek-harness` | `ghcr.io/ban-sky/dsh-selfhosted` |
| Public port | 8443 via Caddy | 8443 via the bundled gateway |
| Sign-in | HTTP Basic Auth popup | Dedicated sign-in page + secure session cookie |
| 1Panel app key | `deepseek-harness` | `dsh-custom` (can coexist) |

## Quick start (Docker Compose)

Requires Docker 24+, Docker Compose v2 and an available host port (default `10443`).

```bash
git clone https://github.com/ban-sky/dsh-selfhosted.git
cd dsh-selfhosted
cp .env.example .env
# Edit .env: set HTTPS_ACCESS_HOST, DSH_AUTH_USERNAME and DSH_AUTH_PASSWORD (12+ characters)
docker compose pull
docker compose up -d
```

Open `https://<HTTPS_ACCESS_HOST>:<DSH_HOST_PORT>` and sign in with the credentials from `.env`. The initial certificate is self-signed, so browsers warn about it; you can continue on a trusted LAN. For public deployments, use a trusted certificate.

Alternatively, download `dsh-selfhosted-<version>.tar.gz` from Releases and extract it.

### Environment variables

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `HTTPS_ACCESS_HOST` | yes | — | Hostname or IPv4 used in the browser, without scheme or port |
| `DSH_AUTH_USERNAME` | yes | `admin` | Sign-in username (letters, digits, `.`, `_`, `-`; 1–64 chars) |
| `DSH_AUTH_PASSWORD` | yes | — | Sign-in password, at least 12 characters |
| `DSH_HOST_PORT` | no | `10443` | Host HTTPS port |
| `DSH_IMAGE_TAG` | no | current project version | Image tag (project version; defaults to `VERSION`) |
| `DSH_PUBLIC_URL` | no | `https://$HTTPS_ACCESS_HOST:$DSH_HOST_PORT` | URL users open in the browser |
| `DSH_TLS_CERT` / `DSH_TLS_KEY` | no | — | In-container paths to custom certificate/key; set together |
| `DSH_SESSION_TTL_HOURS` | no | `168` | Session lifetime (1–720 hours) |
| `DSH_LOGIN_MAX_FAILURES` | no | `5` | Failed sign-ins allowed per window (1–100) |
| `DSH_GATEWAY_PORT` | no | `8443` | HTTPS port inside the container |
| `DSH_GATEWAY_LOG_LEVEL` | no | `info` | Gateway log level |

When changing the container port, also set `DSH_PUBLIC_URL` (or `DSH_GATEWAY_PORT`) to match the browser URL; `HTTPS_ACCESS_HOST` remains a bare hostname/IPv4.

### Data directories

- `./data/dsh`: DeepSeek Harness data (`DSH_HOME`)
- `./data/workspace`: agent workspace
- `./data/certs`: generated `gateway.crt` / `gateway.key` (checked on startup and regenerated when the access host changes or less than 24 hours remain before expiry)

### Custom TLS certificates

Add to the `environment` section of `docker-compose.yml` (paths inside the container; mount them through `volumes`):

```yaml
      DSH_TLS_CERT: /data/certs/fullchain.pem
      DSH_TLS_KEY: /data/certs/privkey.pem
```

## 1Panel

1. Open **App Store** in 1Panel.
2. Add the local app store [`ban-sky/appstore`](https://github.com/ban-sky/appstore) by following its README (copy `apps/` into 1Panel's local app directory).
3. Install **DeepSeek Harness（DSH）自托管版**:
   - HTTPS Port: default `10443`
   - Access Address: IPv4 or hostname used in the browser
   - Web Username / Password: password at least 12 characters

The app key is `dsh-custom`, so it can coexist with the official `deepseek-harness` app. The image and `apps/dsh-custom` in `ban-sky/appstore` are updated automatically by the appstore repository's sync workflow.

## Build, release and daily updates

- **Versioning**: project versions map to official DeepSeek Harness versions. The first release uses the upstream version (for example `0.3.0-rc.5`); later project builds use `<upstream>-r<revision>` (for example `0.3.0-rc.5-r1`). The upstream version is stored separately in `UPSTREAM_VERSION`. Project tags are `v<project version>` and image tags use the project version.
- **CI** (`.github/workflows/ci.yml`): gateway unit/integration tests, version consistency, template rendering, shell syntax checks and Compose config validation.
- **Release** (`.github/workflows/release.yml`): runs on `v*` tag pushes, manual dispatch or calls from the sync workflow:
  1. verifies version files match the tag and runs tests;
  2. builds and pushes `ghcr.io/ban-sky/dsh-selfhosted:<version>` and `:latest` for `linux/amd64` and `linux/arm64`;
  3. attempts to make the GHCR package public and verifies anonymous pulls;
  4. runs a real sign-in smoke test against the published image;
  5. produces `dsh-selfhosted-<version>.tar.gz`, `SHA256SUMS` and the GitHub Release.
- **Daily sync** (`.github/workflows/sync-official.yml`): checks the `apps/deepseek-harness` version directory in `1Panel-dev/appstore` daily at 03:23 Asia/Shanghai, follows the DSH version shipped by the official 1Panel app (which must also be published to npm), bumps `VERSION`, `UPSTREAM_VERSION`, other version files and `CHANGELOG`, commits to the default branch, tags and invokes the release workflow. If the target tag is already taken it increments `-rN`; a project version or DSH version can be requested manually, and downgrades are refused.
- **Auto-release current version** (`.github/workflows/release-current.yml`): when `VERSION` on the default branch is updated but its tag does not exist, or its GitHub Release is missing / lacks assets, creates what is missing and invokes the release workflow; can also be triggered manually.
- If a version's GitHub Release exists but lacks assets (for example after a failed build), the sync workflow republishes it. The `v0.4.0-rc.1` tag is kept as an optional build and is not followed by default.

Release assets:

- `dsh-selfhosted-<version>.tar.gz`: Compose file, `.env.example`, VERSION, UPSTREAM_VERSION, LICENSE, READMEs and the rendered 1Panel app directory;
- `SHA256SUMS`: SHA-256 checksum of the archive.

## Local development and tests

Node.js 24 is required (matching the image runtime).

```bash
# Gateway tests (no dependencies to install)
(cd gateway && npm test)

# Version consistency and version helper tests
node scripts/verify-version.mjs
node --test scripts/version-lib.test.mjs

# Render the 1Panel app template
node scripts/render-1panel.mjs --out dist/1panel --version "$(cat VERSION)" --dsh-version "$(cat UPSTREAM_VERSION)"

# Maintainer: bump the version
node scripts/bump-version.mjs --dsh 0.3.0-rc.5 --project 0.3.0-rc.5-r1

# Check the official 1Panel app version / a specific project version
node scripts/check-upstream.mjs
node scripts/check-upstream.mjs --version 0.3.0-rc.5-r2

# Sign-in smoke test against the published image (needs Docker + Compose v2)
bash scripts/smoke-test.sh
```

## Security notes

- The container runs as the non-root `node` user with a read-only root filesystem and no new privileges; only `/tmp` is writable;
- DSH binds only to loopback inside the container; external traffic goes through the gateway;
- The gateway generates a 2048-bit RSA self-signed certificate when no custom certificate is configured;
- Session tokens are 32 random bytes, and only their SHA-256 is kept server-side; sessions end on restart;
- Change the example password and never expose default credentials publicly. Report security issues privately through GitHub Security Advisories.

## License

[MIT](LICENSE)
