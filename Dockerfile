# syntax=docker/dockerfile:1

# DeepSeek Harness (dsh) self-hosted image.
# The official npm package is installed as-is; the self-hosted login gateway
# runs in front of the loopback-only DSH web server.
FROM node:24-bookworm-slim

ARG DSH_VERSION=0.4.0-rc.1

ENV DSH_VERSION=${DSH_VERSION} \
    DSH_HOME=/data/dsh \
    HOME=/data/dsh \
    DSH_BIN=/usr/local/bin/dsh \
    DSH_TELEMETRY_DISABLED=1 \
    NARB_DISABLE_NATIVE_CACHE=1 \
    NODE_ENV=production

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        bash \
        bubblewrap \
        ca-certificates \
        curl \
        git \
        gosu \
        openssh-client \
        openssl \
        ripgrep \
        tini \
    && rm -rf /var/lib/apt/lists/*

# npm 12 blocks dependency install scripts unless they are explicitly allowed.
# npm 11 and older run them by default. Allow only the packages that ship
# scripts in the DSH dependency tree, and fail early if the runtime is missing.
RUN set -eux; \
    node --version; \
    npm --version; \
    allow_scripts="@deepseek-ai/dsh-subprocess-local,koffi,node-pty,protobufjs"; \
    if npm install-scripts --help >/dev/null 2>&1; then \
      npm install --global --no-audit --no-fund --allow-scripts="${allow_scripts}" "@deepseek-ai/dsh@${DSH_VERSION}"; \
    else \
      npm install --global --no-audit --no-fund "@deepseek-ai/dsh@${DSH_VERSION}"; \
    fi; \
    dsh --version

COPY gateway/ /opt/dsh-gateway/
COPY VERSION /opt/dsh-gateway/VERSION
COPY docker/entrypoint.sh /usr/local/bin/docker-entrypoint.sh

RUN chmod 0755 /usr/local/bin/docker-entrypoint.sh \
    && mkdir -p /data/dsh /data/certs /workspace \
    && chown -R node:node /data /workspace /opt/dsh-gateway

EXPOSE 8443

VOLUME ["/data/dsh", "/data/certs", "/workspace"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=45s --retries=3 \
    CMD curl -fsSk --max-time 5 https://127.0.0.1:8443/healthz >/dev/null || exit 1

ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/docker-entrypoint.sh"]
