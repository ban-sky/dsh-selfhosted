# dsh-selfhosted

[中文](README.md) | English

Self-hosted **DeepSeek Harness** that follows official releases, with a bundled HTTPS sign-in gateway, Docker Compose and a 1Panel app.

Current version: **0.4.0-rc.1** (corresponds to official `dsh-v0.4.0-rc.1`)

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
| `DSH_VERSION` | no | current version | Image tag; defaults to the current version |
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
3. Install **DeepSeek Harness 自托管版**:
   - HTTPS Port: default `10443`
   - Access Address: IPv4 or hostname used in the browser
   - Web Username / Password: password at least 12 characters

The app key is `dsh-custom`, so it can coexist with the official `deepseek-harness` app. The image and `apps/dsh-custom` in `ban-sky/appstore` are updated automatically by the appstore repository's sync workflow.

## Build, release and daily updates

- **Versioning**: versions follow official DeepSeek Harness. Official tag `dsh-vX.Y.Z` / `dsh-vX.Y.Z-rc.N` maps to this project's tag `vX.Y.Z` / `vX.Y.Z-rc.N`.
- **CI** (`.github/workflows/ci.yml`): gateway unit/integration tests, version consistency, template rendering, shell syntax checks and Compose config validation.
- **Release** (`.github/workflows/release.yml`): runs on `v*` tag pushes, manual dispatch or calls from the sync workflow:
  1. verifies version files match the tag and runs tests;
  2. builds and pushes `ghcr.io/ban-sky/dsh-selfhosted:<version>` and `:latest` for `linux/amd64` and `linux/arm64`;
  3. attempts to make the GHCR package public and verifies anonymous pulls;
  4. runs a real sign-in smoke test against the published image;
  5. produces `dsh-selfhosted-<version>.tar.gz`, `SHA256SUMS` and the GitHub Release.
- **Daily sync** (`.github/workflows/sync-official.yml`): checks official GitHub tags daily at 03:23 Asia/Shanghai, selects the newest **stable or RC** version published to npm (not alpha/beta), bumps version files and `CHANGELOG`, commits to the default branch, tags and invokes the release workflow. A version can be requested manually; downgrades are refused.
- **Auto-release current version** (`.github/workflows/release-current.yml`): when `VERSION` on the default branch is updated but its tag does not exist, or its GitHub Release is missing / lacks assets, creates what is missing and invokes the release workflow; can also be triggered manually.
- If a version's GitHub Release exists but lacks assets (for example after a failed build), the sync workflow republishes it.

Release assets:

- `dsh-selfhosted-<version>.tar.gz`: Compose file, `.env.example`, VERSION, LICENSE, READMEs and the rendered 1Panel app directory;
- `SHA256SUMS`: SHA-256 checksum of the archive.

## Local development and tests

Node.js 24 is required (matching the image runtime).

```bash
# Gateway tests (no dependencies to install)
(cd gateway && npm test)

# Version consistency
node scripts/verify-version.mjs

# Render the 1Panel app template
node scripts/render-1panel.mjs --out dist/1panel --version "$(cat VERSION)"

# Maintainer: bump the version
node scripts/bump-version.mjs 0.4.0-rc.1

# Check the latest official version / a specific version
node scripts/check-upstream.mjs
node scripts/check-upstream.mjs --version 0.4.0-rc.1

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
