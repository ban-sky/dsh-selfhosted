import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { loadConfig } from '../src/config.mjs';
import { createGateway } from '../src/gateway.mjs';
import { SESSION_COOKIE_NAME } from '../src/security.mjs';

const quietLogger = { info() {}, error() {} };
const BASE_ENV = {
  HTTPS_ACCESS_HOST: 'localhost',
  DSH_AUTH_USERNAME: 'admin',
  DSH_AUTH_PASSWORD: 'correct horse battery staple',
  DSH_INTERNAL_PORT: '3080',
  DSH_PUBLIC_URL: 'https://localhost:8443',
};

class FakeSupervisor {
  constructor() {
    this.ready = true;
    this.cookie = 'dsh-session=fake';
    this.refreshCookie = 'dsh-session=refreshed';
    this.getCalls = 0;
    this.invalidations = 0;
    this.fail = false;
    this.authorities = [];
  }

  async getCookie(authority) {
    this.getCalls += 1;
    this.authorities.push(authority);
    if (this.fail) throw new Error('not ready');
    return this.cookie;
  }

  invalidateCookie() {
    this.invalidations += 1;
    if (this.refreshCookie) this.cookie = this.refreshCookie;
  }
}

function request(port, { method = 'GET', path = '/', headers = {}, body = '' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

function startFakeUpstream() {
  const requests = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://upstream.invalid');
    requests.push({ method: req.method, path: req.url, headers: req.headers });
    const cookie = String(req.headers.cookie || '');

    if (url.pathname === '/reject-once' && cookie.includes('dsh-session=fake')) {
      res.writeHead(401, { 'content-type': 'text/plain' });
      res.end('dsh web authentication required');
      return;
    }
    if (!cookie.includes('dsh-session=')) {
      res.writeHead(401, { 'set-cookie': 'dsh-session=should-not-reach; Path=/', 'content-type': 'text/plain' });
      res.end('upstream rejected');
      return;
    }
    if (url.pathname === '/api/echo' && req.method === 'POST') {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        res.writeHead(200, {
          'content-type': 'application/json',
          'set-cookie': 'dsh-session=rotated; Path=/; HttpOnly',
        });
        res.end(
          JSON.stringify({
            method: req.method,
            path: req.url,
            headers: req.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      });
      return;
    }
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'set-cookie': 'dsh-session=rotated; Path=/; HttpOnly',
    });
    res.end('<html><body>DSH APP</body></html>');
  });

  server.on('upgrade', (req, socket) => {
    const cookie = String(req.headers.cookie || '');
    if (!cookie.includes('dsh-session=')) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        'X-Upstream-WS: yes\r\n\r\n',
    );
    socket.on('data', (data) => socket.write(Buffer.concat([Buffer.from('echo:'), data])));
    socket.on('error', () => {});
  });

  return { server, requests };
}

async function createFixture(env = {}) {
  const upstream = startFakeUpstream();
  const sockets = new Set();
  const upstreamPort = await listen(upstream.server);
  const supervisor = new FakeSupervisor();
  const config = loadConfig({
    ...BASE_ENV,
    ...env,
    DSH_INTERNAL_PORT: String(upstreamPort),
  });
  const gateway = await createGateway({
    config,
    supervisor,
    logger: quietLogger,
  });
  gateway.server.on('connection', (socket) => sockets.add(socket));
  upstream.server.on('connection', (socket) => sockets.add(socket));
  const port = await listen(gateway.server);
  return {
    upstream,
    upstreamPort,
    supervisor,
    config,
    gateway,
    port,
    host: `localhost:${port}`,
    async close() {
      for (const socket of sockets) socket.destroy();
      gateway.server.closeAllConnections?.();
      upstream.server.closeAllConnections?.();
      await Promise.all([
        new Promise((resolve) => gateway.server.close(resolve)),
        new Promise((resolve) => upstream.server.close(resolve)),
      ]);
    },
  };
}

function form(fields) {
  return new URLSearchParams(fields).toString();
}

test('gateway end-to-end: auth redirect, login page, session, proxy, logout', async (t) => {
  const fixture = await createFixture();
  t.after(() => fixture.close());
  const { port, host, upstream, supervisor } = fixture;
  const baseHeaders = { host };

  let res = await request(port, { path: '/healthz', headers: { host: '127.0.0.1:8443' } });
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(res.body).status, 'ok');

  res = await request(port, { path: '/healthz', headers: baseHeaders });
  assert.equal(res.status, 200);

  res = await request(port, { path: '/', headers: baseHeaders });
  assert.equal(res.status, 302);
  assert.equal(res.headers.location, '/login');

  res = await request(port, { path: '/session/abc?x=1', headers: baseHeaders });
  assert.equal(res.status, 302);
  assert.equal(res.headers.location, '/login?next=%2Fsession%2Fabc%3Fx%3D1');

  res = await request(port, { path: '/api/state', headers: baseHeaders });
  assert.equal(res.status, 401);
  assert.deepEqual(JSON.parse(res.body), { error: 'authentication_required' });

  res = await request(port, { path: '/login', headers: { host: 'evil.example.com' } });
  assert.equal(res.status, 421);

  res = await request(port, { path: '/login', headers: { ...baseHeaders, 'accept-language': 'en-US,en;q=0.9' } });
  assert.equal(res.status, 200);
  assert.match(res.headers['content-type'], /text\/html/);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.match(res.headers['content-security-policy'], /default-src 'none'/);
  assert.match(res.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.equal(res.headers['x-frame-options'], 'DENY');
  // no-referrer makes Chromium send "Origin: null" on form POSTs, which would
  // be rejected by the Origin check when the login page posts to /login.
  assert.equal(res.headers['referrer-policy'], 'same-origin');
  assert.match(res.body, /Sign in · DeepSeek Harness/);
  assert.match(res.body, /action="\/login"/);
  assert.match(res.body, /dsh-selfhosted v/);
  assert.ok(!res.body.includes('launch-token'));
  assert.ok(!res.body.includes('dsh-session'));

  res = await request(port, {
    method: 'POST',
    path: '/login',
    headers: { ...baseHeaders, 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(res.status, 415);

  res = await request(port, {
    method: 'POST',
    path: '/login',
    headers: {
      ...baseHeaders,
      'content-type': 'application/x-www-form-urlencoded',
      origin: 'https://evil.example.com',
    },
    body: form({ username: 'admin', password: 'correct horse battery staple', next: '/' }),
  });
  assert.equal(res.status, 403);

  res = await request(port, {
    method: 'POST',
    path: '/login',
    headers: {
      ...baseHeaders,
      'content-type': 'application/x-www-form-urlencoded',
      origin: 'null',
    },
    body: form({ username: 'admin', password: 'correct horse battery staple', next: '/' }),
  });
  assert.equal(res.status, 403);

  res = await request(port, {
    method: 'POST',
    path: '/login',
    headers: {
      ...baseHeaders,
      'content-type': 'application/x-www-form-urlencoded',
      origin: `https://${host}`,
      'accept-language': 'en-US,en;q=0.9',
    },
    body: form({ username: '<script>alert(1)</script>', password: 'wrong password!!!', next: '//evil.com' }),
  });
  assert.equal(res.status, 401);
  assert.match(res.body, /That username or password is incorrect\./);
  assert.ok(!res.body.includes('<script>alert(1)</script>'));
  assert.match(res.body, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.equal(res.headers['set-cookie'], undefined);

  res = await request(port, {
    method: 'POST',
    path: '/login',
    headers: {
      ...baseHeaders,
      'content-type': 'application/x-www-form-urlencoded',
      origin: `https://${host}`,
      'accept-language': 'en-US,en;q=0.9',
    },
    body: form({ username: 'admin', password: 'short', next: '/' }),
  });
  assert.equal(res.status, 401);

  res = await request(port, {
    method: 'POST',
    path: '/login',
    headers: {
      ...baseHeaders,
      'content-type': 'application/x-www-form-urlencoded',
      origin: `https://${host}`,
    },
    body: form({ username: 'admin', password: 'correct horse battery staple', next: '/session/abc?x=1' }),
  });
  assert.equal(res.status, 303);
  assert.equal(res.headers.location, '/session/abc?x=1');
  const setCookie = res.headers['set-cookie'];
  assert.ok(Array.isArray(setCookie));
  assert.match(setCookie[0], new RegExp(`^${SESSION_COOKIE_NAME}=`));
  assert.match(setCookie[0], /Path=\//);
  assert.match(setCookie[0], /HttpOnly/);
  assert.match(setCookie[0], /Secure/);
  assert.match(setCookie[0], /SameSite=Lax/);
  assert.match(setCookie[0], /Max-Age=604800/);
  const sessionCookie = setCookie[0].split(';')[0];

  res = await request(port, { path: '/login?next=%2Ffoo', headers: { ...baseHeaders, cookie: sessionCookie } });
  assert.equal(res.status, 303);
  assert.equal(res.headers.location, '/foo');

  res = await request(port, {
    path: '/',
    headers: { ...baseHeaders, cookie: `${sessionCookie}; dsh-session=evil; foo=bar`, authorization: 'Bearer client-token' },
  });
  assert.equal(res.status, 200);
  assert.match(res.body, /DSH APP/);
  assert.equal(res.headers['set-cookie'], undefined, 'upstream Set-Cookie must never reach the browser');
  let seen = upstream.requests.at(-1);
  assert.equal(seen.headers.host, host);
  assert.equal(seen.headers.cookie, 'dsh-session=fake');
  assert.equal(seen.headers.authorization, undefined);
  assert.equal(seen.headers['x-forwarded-proto'], 'https');
  assert.equal(seen.headers['x-forwarded-host'], host);
  assert.ok(seen.headers['x-forwarded-for']);

  res = await request(port, {
    method: 'POST',
    path: '/api/echo?x=1',
    headers: {
      ...baseHeaders,
      cookie: sessionCookie,
      'content-type': 'text/plain',
      authorization: 'Bearer client-token',
    },
    body: 'hello body',
  });
  assert.equal(res.status, 200);
  const echo = JSON.parse(res.body);
  assert.equal(echo.method, 'POST');
  assert.equal(echo.path, '/api/echo?x=1');
  assert.equal(echo.body, 'hello body');
  assert.equal(echo.headers.authorization, undefined);
  assert.equal(echo.headers.cookie, 'dsh-session=fake');
  assert.equal(echo.headers.host, host);

  res = await request(port, { path: '/reject-once', headers: { ...baseHeaders, cookie: sessionCookie } });
  assert.equal(res.status, 200);
  assert.match(res.body, /DSH APP/);
  assert.equal(supervisor.invalidations, 1);
  assert.ok(
    upstream.requests.filter((entry) => entry.path === '/reject-once').length === 2,
    'a GET after an upstream 401 is retried once with a re-minted cookie',
  );

  const beforeLogout = upstream.requests.length;
  res = await request(port, { method: 'POST', path: '/logout', headers: { ...baseHeaders, cookie: sessionCookie, origin: `https://${host}` } });
  assert.equal(res.status, 303);
  assert.equal(res.headers.location, '/login?logged_out=1');
  assert.match(res.headers['set-cookie'][0], /Max-Age=0/);
  assert.equal(upstream.requests.length, beforeLogout, 'logout never reaches the upstream');

  res = await request(port, { path: '/', headers: { ...baseHeaders, cookie: sessionCookie } });
  assert.equal(res.status, 302);
  assert.equal(res.headers.location, '/login');

  res = await request(port, { path: '/login?logged_out=1', headers: baseHeaders });
  assert.equal(res.status, 200);
  assert.match(res.body, /你已安全退出登录。/);

  res = await request(port, { method: 'POST', path: '/logout', headers: { ...baseHeaders, origin: 'https://evil.example.com' } });
  assert.equal(res.status, 403);
});

test('login rate limiting returns 429 and Retry-After', async (t) => {
  const fixture = await createFixture({ DSH_LOGIN_MAX_FAILURES: '2' });
  t.after(() => fixture.close());
  const { port, host } = fixture;
  const headers = {
    host,
    'content-type': 'application/x-www-form-urlencoded',
    origin: `https://${host}`,
    'accept-language': 'en-US,en;q=0.9',
  };
  const attempt = (password) =>
    request(port, { method: 'POST', path: '/login', headers, body: form({ username: 'admin', password }) });

  let res = await attempt('first wrong password');
  assert.equal(res.status, 401);
  res = await attempt('second wrong password');
  assert.equal(res.status, 429);
  assert.match(res.headers['retry-after'], /^\d+$/);
  assert.match(res.body, /Too many attempts/);
  res = await attempt('correct horse battery staple');
  assert.equal(res.status, 429, 'the lockout applies before credential verification');
  assert.equal(res.headers['set-cookie'], undefined);
});

test('gateway returns 503 when the upstream session is unavailable', async (t) => {
  const fixture = await createFixture();
  fixture.supervisor.fail = true;
  t.after(() => fixture.close());
  const { port, host } = fixture;
  const login = await request(port, {
    method: 'POST',
    path: '/login',
    headers: { host, 'content-type': 'application/x-www-form-urlencoded' },
    body: form({ username: 'admin', password: 'correct horse battery staple', next: '/' }),
  });
  const cookie = login.headers['set-cookie'][0].split(';')[0];

  const browser = await request(port, { path: '/', headers: { host, cookie } });
  assert.equal(browser.status, 503);
  assert.match(browser.body, /temporarily unavailable/);
  assert.equal(browser.headers['retry-after'], '2');

  const api = await request(port, { path: '/api/state', headers: { host, cookie } });
  assert.equal(api.status, 503);
  assert.deepEqual(JSON.parse(api.body), { error: 'upstream_unavailable' });
});

test('websocket upgrade is proxied only with a valid gateway session', async (t) => {
  const fixture = await createFixture();
  t.after(() => fixture.close());
  const { port, host } = fixture;

  const login = await request(port, {
    method: 'POST',
    path: '/login',
    headers: { host, 'content-type': 'application/x-www-form-urlencoded' },
    body: form({ username: 'admin', password: 'correct horse battery staple', next: '/' }),
  });
  const cookie = login.headers['set-cookie'][0].split(';')[0];

  const upgrade = (withCookie) =>
    new Promise((resolve, reject) => {
      const socket = net.connect(port, '127.0.0.1');
      let data = '';
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error('websocket test timed out'));
      }, 4000);
      socket.on('connect', () => {
        socket.write(
          'GET /ws HTTP/1.1\r\n' +
            `Host: ${host}\r\n` +
            'Connection: Upgrade\r\n' +
            'Upgrade: websocket\r\n' +
            'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n' +
            'Sec-WebSocket-Version: 13\r\n' +
            (withCookie ? `Cookie: ${cookie}\r\n` : '') +
            '\r\n',
        );
        if (withCookie) {
          setTimeout(() => {
            if (!socket.destroyed) socket.write('ping');
          }, 100);
        }
      });
      socket.on('data', (chunk) => {
        data += chunk.toString('utf8');
        if (withCookie && data.includes('echo:ping')) {
          clearTimeout(timer);
          socket.destroy();
          resolve(data);
        }
      });
      socket.on('close', () => {
        clearTimeout(timer);
        resolve(data);
      });
      socket.on('error', () => {
        clearTimeout(timer);
        resolve(data);
      });
    });

  const unauth = await upgrade(false);
  assert.match(unauth, /^HTTP\/1\.1 401 Unauthorized/);

  const auth = await upgrade(true);
  assert.match(auth, /^HTTP\/1\.1 101 Switching Protocols/);
  assert.match(auth, /X-Upstream-WS: yes/i);
  assert.match(auth, /echo:ping/);
});
