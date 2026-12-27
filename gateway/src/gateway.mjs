import http from 'node:http';
import https from 'node:https';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SESSION_COOKIE_NAME,
  SessionStore,
  LoginRateLimiter,
  clearSessionCookie,
  createCredentialVerifier,
  parseCookies,
  safeNext,
  serializeSessionCookie,
} from './security.mjs';
import {
  formatError,
  pickLocale,
  renderLoginPage,
  renderLogoutPage,
} from './login-page.mjs';

const PUBLIC_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);
const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'content-security-policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
};
const ASSETS = {
  '/login/assets/login.css': { file: 'login.css', type: 'text/css; charset=utf-8' },
  '/login/assets/login.js': { file: 'login.js', type: 'text/javascript; charset=utf-8' },
  '/login/assets/favicon.svg': { file: 'favicon.svg', type: 'image/svg+xml' },
};

/**
 * Canonicalize the request Host and require it to match the configured public
 * hostname. Returns the authority form DSH uses (lowercase host, no explicit
 * 443 port) or null when the request must be rejected.
 */
export function normalizeRequestHost(rawHost, expectedHost) {
  if (typeof rawHost !== 'string' || !rawHost) return null;
  if (!/^[A-Za-z0-9.-]+(?::\d{1,5})?$/.test(rawHost)) return null;
  let url;
  try {
    url = new URL(`https://${rawHost}`);
  } catch {
    return null;
  }
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
  if (url.hostname.toLowerCase() !== expectedHost) return null;
  return url.host;
}

export function sameOriginRequest(req, host) {
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return false;
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  try {
    return new URL(String(origin)).origin === `https://${host}`;
  } catch {
    return false;
  }
}

function clientIp(req) {
  const raw = req.socket?.remoteAddress || '';
  return raw.startsWith('::ffff:') ? raw.slice(7) : raw || 'unknown';
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        fail(Object.assign(new Error('Request body too large'), { code: 'TOO_LARGE' }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('error', (error) => fail(error));
    req.on('aborted', () => fail(Object.assign(new Error('Request aborted'), { code: 'ABORTED' })));
  });
}

function readAsset(file) {
  return readFileSync(join(PUBLIC_DIR, file));
}

function sendText(req, res, status, text, extraHeaders = {}) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const body = Buffer.from(text, 'utf8');
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'content-type': 'text/plain; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  if (req.method === 'HEAD') res.end();
  else res.end(body);
}

function sendHtml(req, res, status, html, extraHeaders = {}) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const body = Buffer.from(html, 'utf8');
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'content-type': 'text/html; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  if (req.method === 'HEAD') res.end();
  else res.end(body);
}

function sendJson(req, res, status, payload, extraHeaders = {}) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  if (req.method === 'HEAD') res.end();
  else res.end(body);
}

function redirect(res, status, location, extraHeaders = {}) {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    location,
    'cache-control': 'no-store',
    'content-length': 0,
    ...extraHeaders,
  });
  res.end();
}

function wantsJson(req, pathname) {
  if (pathname === '/api' || pathname.startsWith('/api/')) return true;
  const accept = String(req.headers.accept || '').toLowerCase();
  if (accept.includes('application/json')) return true;
  if (req.headers['sec-fetch-mode'] === 'cors') return true;
  return req.method !== 'GET' && req.method !== 'HEAD';
}

function buildUpstreamHeaders(req, host) {
  const connectionTokens = new Set(
    String(req.headers.connection || '')
      .split(',')
      .map((token) => token.trim().toLowerCase())
      .filter(Boolean),
  );
  const headers = {};
  for (const [name, value] of Object.entries(req.headers)) {
    const lower = name.toLowerCase();
    if (hopByHop(lower, connectionTokens)) continue;
    if (
      lower === 'host' ||
      lower === 'cookie' ||
      lower === 'authorization' ||
      lower === 'x-forwarded-for' ||
      lower === 'x-forwarded-host' ||
      lower === 'x-forwarded-proto' ||
      lower === 'x-forwarded-port' ||
      lower === 'forwarded' ||
      lower === 'x-real-ip'
    ) {
      continue;
    }
    headers[lower] = value;
  }
  headers.host = host;
  headers['x-forwarded-for'] = clientIp(req);
  headers['x-forwarded-proto'] = 'https';
  headers['x-forwarded-host'] = host;
  return headers;
}

function hopByHop(lowerName, connectionTokens) {
  return HOP_BY_HOP.has(lowerName) || connectionTokens.has(lowerName);
}

function rejectUpgrade(socket, statusCode, phrase) {
  if (!socket || socket.destroyed) return;
  const body = `${phrase}\n`;
  socket.write(
    `HTTP/1.1 ${statusCode} ${phrase}\r\n` +
      'Connection: close\r\n' +
      'Content-Type: text/plain; charset=utf-8\r\n' +
      `Content-Length: ${Buffer.byteLength(body)}\r\n` +
      '\r\n' +
      body,
  );
  socket.destroy();
}

export async function createGateway({
  config,
  supervisor,
  tlsOptions = null,
  logger = console,
  verifier,
  sessions,
  limiter,
}) {
  const credentialVerifier =
    verifier ?? (await createCredentialVerifier(config.auth));
  const sessionStore = sessions ?? new SessionStore({ ttlMs: config.auth.sessionTtlMs });
  const rateLimiter =
    limiter ??
    new LoginRateLimiter({
      maxFailures: config.auth.maxFailures,
      windowMs: config.auth.failureWindowMs,
      lockoutMs: config.auth.lockoutMs,
    });

  const assetCache = new Map();
  for (const [route, asset] of Object.entries(ASSETS)) {
    assetCache.set(route, { ...asset, body: readAsset(asset.file) });
  }
  const favicon = assetCache.get('/login/assets/favicon.svg');

  function serveAsset(req, res, asset) {
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'content-type': asset.type,
      'content-length': asset.body.length,
      'cache-control': 'public, max-age=300',
    });
    if (req.method === 'HEAD') res.end();
    else res.end(asset.body);
  }

  async function handleLogin(req, res, url, host) {
    const pathname = url.pathname;
    if (pathname === '/login/assets/' || pathname.startsWith('/login/assets/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendText(req, res, 405, 'Method Not Allowed\n', { allow: 'GET, HEAD' });
        return;
      }
      const asset = assetCache.get(pathname);
      if (!asset) sendText(req, res, 404, 'Not Found\n');
      else serveAsset(req, res, asset);
      return;
    }
    if (pathname !== '/login' && pathname !== '/login/') {
      sendText(req, res, 404, 'Not Found\n');
      return;
    }
    if (pathname === '/login/') {
      const search = url.searchParams.toString();
      redirect(res, 308, search ? `/login?${search}` : '/login');
      return;
    }

    const cookies = parseCookies(req.headers.cookie);
    const existing = sessionStore.get(cookies[SESSION_COOKIE_NAME]);

    if (req.method === 'GET' || req.method === 'HEAD') {
      if (existing) {
        redirect(res, 303, safeNext(url.searchParams.get('next')));
        return;
      }
      const locale = pickLocale(req.headers['accept-language']);
      const notice =
        url.searchParams.get('logged_out') === '1' ? formatError(locale, 'loggedOut') : '';
      const html = renderLoginPage({
        locale,
        notice,
        next: safeNext(url.searchParams.get('next') || '/'),
        version: config.version,
      });
      sendHtml(req, res, 200, html);
      return;
    }

    if (req.method !== 'POST') {
      sendText(req, res, 405, 'Method Not Allowed\n', { allow: 'GET, HEAD, POST' });
      return;
    }

    if (!sameOriginRequest(req, host)) {
      sendText(req, res, 403, 'Forbidden\n');
      return;
    }

    const locale = pickLocale(req.headers['accept-language']);
    const ip = clientIp(req);
    const state = rateLimiter.check(ip);
    if (!state.allowed) {
      const seconds = Math.max(1, Math.ceil(state.retryAfterMs / 1000));
      sendHtml(
        req,
        res,
        429,
        renderLoginPage({
          locale,
          error: formatError(locale, 'errorRate', { seconds }),
          version: config.version,
        }),
        { 'retry-after': String(seconds) },
      );
      return;
    }

    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    if (!contentType.startsWith('application/x-www-form-urlencoded')) {
      sendText(req, res, 415, 'Unsupported Media Type\n');
      return;
    }

    let body;
    try {
      body = await readBody(req, config.auth.maxBodyBytes);
    } catch (error) {
      if (error?.code === 'TOO_LARGE') {
        sendText(req, res, 413, 'Payload Too Large\n', { connection: 'close' });
        req.destroy();
        return;
      }
      sendText(req, res, 400, 'Bad Request\n', { connection: 'close' });
      return;
    }

    const params = new URLSearchParams(body.toString('utf8'));
    const username = params.get('username') ?? '';
    const password = params.get('password') ?? '';
    const next = safeNext(params.get('next') ?? '/');

    if (!username || !password) {
      sendHtml(
        req,
        res,
        400,
        renderLoginPage({
          locale,
          error: formatError(locale, 'errorMissing'),
          username,
          next,
          version: config.version,
        }),
      );
      return;
    }

    let ok = false;
    try {
      ok = await credentialVerifier.verify(username, password);
    } catch (error) {
      logger.error(`[gateway] credential verification failed: ${error instanceof Error ? error.message : String(error)}`);
      sendHtml(
        req,
        res,
        500,
        renderLoginPage({
          locale,
          error: formatError(locale, 'errorGeneric'),
          username,
          next,
          version: config.version,
        }),
      );
      return;
    }

    if (ok) {
      rateLimiter.recordSuccess(ip);
      const token = sessionStore.create(username);
      const maxAgeSec = Math.floor(config.auth.sessionTtlMs / 1000);
      redirect(res, 303, next, {
        'set-cookie': serializeSessionCookie(token, { maxAgeSec }),
      });
      return;
    }

    const failure = rateLimiter.recordFailure(ip);
    const seconds = Math.max(1, Math.ceil(failure.retryAfterMs / 1000));
    const error = failure.locked
      ? formatError(locale, 'errorRate', { seconds })
      : formatError(locale, 'errorInvalid');
    sendHtml(
      req,
      res,
      failure.locked ? 429 : 401,
      renderLoginPage({
        locale,
        error,
        username,
        next,
        version: config.version,
      }),
      failure.locked ? { 'retry-after': String(seconds) } : {},
    );
  }

  function handleLogout(req, res, url, host) {
    if (url.pathname !== '/logout' && url.pathname !== '/logout/') {
      sendText(req, res, 404, 'Not Found\n');
      return;
    }
    const cookies = parseCookies(req.headers.cookie);
    const existingToken = cookies[SESSION_COOKIE_NAME];
    const existing = sessionStore.get(existingToken);

    if (req.method === 'GET' || req.method === 'HEAD') {
      if (!existing) {
        redirect(res, 303, '/login');
        return;
      }
      const locale = pickLocale(req.headers['accept-language']);
      sendHtml(
        req,
        res,
        200,
        renderLogoutPage({ locale, version: config.version, username: existing.username }),
      );
      return;
    }

    if (req.method !== 'POST') {
      sendText(req, res, 405, 'Method Not Allowed\n', { allow: 'GET, HEAD, POST' });
      return;
    }

    if (!sameOriginRequest(req, host)) {
      sendText(req, res, 403, 'Forbidden\n');
      return;
    }

    if (existingToken) sessionStore.delete(existingToken);
    redirect(res, 303, '/login?logged_out=1', {
      'set-cookie': clearSessionCookie(),
    });
  }

  function proxyRequest(req, res, host, { retried = false } = {}) {
    const headers = buildUpstreamHeaders(req, host);
    supervisor
      .getCookie(host)
      .then((cookie) => {
        if (res.destroyed || res.writableEnded) return;
        headers.cookie = cookie;
        const upstream = http.request(
          {
            host: config.upstream.host,
            port: config.upstream.port,
            method: req.method,
            path: req.url,
            headers,
          },
          (upstreamRes) => {
            if (upstreamRes.statusCode === 401) {
              supervisor.invalidateCookie(host);
              if (!retried && (req.method === 'GET' || req.method === 'HEAD')) {
                upstreamRes.resume();
                proxyRequest(req, res, host, { retried: true });
                return;
              }
              // Let a later request re-authenticate in the background.
              supervisor.getCookie(host).catch(() => {});
            }

            const responseHeaders = {};
            for (const [name, value] of Object.entries(upstreamRes.headers)) {
              const lower = name.toLowerCase();
              if (lower === 'set-cookie' || lower === 'connection' || lower === 'transfer-encoding') continue;
              if (hopByHop(lower, new Set())) continue;
              responseHeaders[lower] = value;
            }
            responseHeaders['x-content-type-options'] =
              responseHeaders['x-content-type-options'] ?? 'nosniff';
            if (upstreamRes.statusCode === 401) responseHeaders['cache-control'] = 'no-store';

            if (res.destroyed || res.writableEnded) {
              upstreamRes.resume();
              return;
            }
            res.writeHead(upstreamRes.statusCode ?? 502, responseHeaders);
            upstreamRes.pipe(res);
          },
        );
        upstream.on('error', () => {
          if (!res.headersSent) {
            sendText(req, res, 502, 'Bad Gateway\n');
          } else {
            res.destroy();
          }
        });
        res.on('close', () => {
          if (!res.writableEnded) upstream.destroy();
        });
        req.on('aborted', () => upstream.destroy());
        req.pipe(upstream);
      })
      .catch((error) => {
        logger.error(`[gateway] upstream unavailable: ${error instanceof Error ? error.message : String(error)}`);
        if (res.headersSent) {
          res.destroy();
          return;
        }
        if (wantsJson(req, new URL(req.url || '/', 'https://gateway.invalid').pathname)) {
          sendJson(req, res, 503, { error: 'upstream_unavailable' }, { 'retry-after': '2' });
        } else {
          sendText(
            req,
            res,
            503,
            'DeepSeek Harness is starting or temporarily unavailable. Retry shortly.\n',
            { 'retry-after': '2' },
          );
        }
      });
  }

  function handleRequest(req, res) {
    let url;
    try {
      url = new URL(req.url || '/', 'https://gateway.invalid');
    } catch {
      sendText(req, res, 400, 'Bad Request\n');
      return;
    }

    if (url.pathname === '/healthz') {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendText(req, res, 405, 'Method Not Allowed\n', { allow: 'GET, HEAD' });
        return;
      }
      const status = supervisor.ready ? 'ok' : 'starting';
      if (supervisor.ready) sendJson(req, res, 200, { status, version: config.version });
      else sendJson(req, res, 503, { status, version: config.version }, { 'retry-after': '2' });
      return;
    }

    const host = normalizeRequestHost(req.headers.host, config.host);
    if (!host) {
      sendText(req, res, 421, 'Misdirected Request\n');
      return;
    }

    if (url.pathname === '/favicon.ico') {
      serveAsset(req, res, favicon);
      return;
    }

    if (url.pathname === '/login' || url.pathname === '/login/' || url.pathname.startsWith('/login/assets/')) {
      handleLogin(req, res, url, host).catch((error) => {
        logger.error(`[gateway] login request failed: ${error instanceof Error ? error.message : String(error)}`);
        if (!res.headersSent) sendText(req, res, 500, 'Internal Server Error\n');
        else res.destroy();
      });
      return;
    }

    if (url.pathname === '/logout' || url.pathname === '/logout/') {
      try {
        handleLogout(req, res, url, host);
      } catch (error) {
        logger.error(`[gateway] logout request failed: ${error instanceof Error ? error.message : String(error)}`);
        if (!res.headersSent) sendText(req, res, 500, 'Internal Server Error\n');
        else res.destroy();
      }
      return;
    }

    const cookies = parseCookies(req.headers.cookie);
    const session = sessionStore.get(cookies[SESSION_COOKIE_NAME]);
    if (!session) {
      if (wantsJson(req, url.pathname)) {
        sendJson(req, res, 401, { error: 'authentication_required' });
        return;
      }
      const next = safeNext(req.url || '/');
      redirect(res, 302, next === '/' ? '/login' : `/login?next=${encodeURIComponent(next)}`);
      return;
    }

    try {
      proxyRequest(req, res, host);
    } catch (error) {
      logger.error(`[gateway] proxy request failed: ${error instanceof Error ? error.message : String(error)}`);
      if (!res.headersSent) sendText(req, res, 500, 'Internal Server Error\n');
      else res.destroy();
    }
  }

  function handleUpgrade(req, socket, head) {
    let url;
    try {
      url = new URL(req.url || '/', 'https://gateway.invalid');
    } catch {
      rejectUpgrade(socket, 400, 'Bad Request');
      return;
    }
    const host = normalizeRequestHost(req.headers.host, config.host);
    if (!host) {
      rejectUpgrade(socket, 421, 'Misdirected Request');
      return;
    }
    if (url.pathname === '/login' || url.pathname.startsWith('/login/') || url.pathname === '/logout') {
      rejectUpgrade(socket, 404, 'Not Found');
      return;
    }
    const cookies = parseCookies(req.headers.cookie);
    const session = sessionStore.get(cookies[SESSION_COOKIE_NAME]);
    if (!session) {
      rejectUpgrade(socket, 401, 'Unauthorized');
      return;
    }

    supervisor
      .getCookie(host)
      .then((cookie) => {
        if (socket.destroyed) return;
        const headers = buildUpstreamHeaders(req, host);
        headers.cookie = cookie;
        headers.connection = 'Upgrade';
        headers.upgrade = req.headers.upgrade || 'websocket';

        const upstream = http.request({
          host: config.upstream.host,
          port: config.upstream.port,
          method: req.method || 'GET',
          path: req.url,
          headers,
          agent: false,
        });

        upstream.on('upgrade', (upstreamRes, upstreamSocket, upstreamHead) => {
          let response = `HTTP/1.1 ${upstreamRes.statusCode} ${upstreamRes.statusMessage}\r\n`;
          for (let index = 0; index < upstreamRes.rawHeaders.length; index += 2) {
            response += `${upstreamRes.rawHeaders[index]}: ${upstreamRes.rawHeaders[index + 1]}\r\n`;
          }
          response += '\r\n';
          socket.write(response);
          if (upstreamHead?.length) socket.write(upstreamHead);
          if (head?.length) upstreamSocket.write(head);
          upstreamSocket.pipe(socket);
          socket.pipe(upstreamSocket);
          socket.on('error', () => upstreamSocket.destroy());
          upstreamSocket.on('error', () => socket.destroy());
          socket.on('close', () => upstreamSocket.destroy());
          upstreamSocket.on('close', () => socket.destroy());
        });

        upstream.on('response', (upstreamRes) => {
          if (upstreamRes.statusCode === 401) {
            supervisor.invalidateCookie(host);
            supervisor.getCookie(host).catch(() => {});
          }
          upstreamRes.resume();
          rejectUpgrade(socket, upstreamRes.statusCode || 502, upstreamRes.statusMessage || 'Upgrade Failed');
        });

        upstream.on('error', () => rejectUpgrade(socket, 502, 'Bad Gateway'));
        upstream.end();
      })
      .catch(() => rejectUpgrade(socket, 503, 'Service Unavailable'));
  }

  const server = tlsOptions
    ? https.createServer(tlsOptions, handleRequest)
    : http.createServer(handleRequest);
  server.on('upgrade', handleUpgrade);

  return {
    server,
    verifier: credentialVerifier,
    sessions: sessionStore,
    limiter: rateLimiter,
  };
}
