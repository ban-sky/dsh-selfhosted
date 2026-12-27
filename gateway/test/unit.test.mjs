import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LoginRateLimiter,
  SessionStore,
  clearSessionCookie,
  createCredentialVerifier,
  parseCookies,
  safeNext,
  serializeSessionCookie,
  SESSION_COOKIE_NAME,
} from '../src/security.mjs';
import {
  ConfigError,
  loadConfig,
  normalizeAccessHost,
  normalizeVersion,
  readVersion,
  validatePassword,
  validateUsername,
} from '../src/config.mjs';
import { formatError, pickLocale, renderLoginPage, renderLogoutPage } from '../src/login-page.mjs';
import { collectCookieHeader, extractLaunchToken, stripAnsi } from '../src/supervisor.mjs';
import { normalizeRequestHost, sameOriginRequest } from '../src/gateway.mjs';

const BASE_ENV = {
  HTTPS_ACCESS_HOST: 'dsh.example.com',
  DSH_AUTH_USERNAME: 'admin',
  DSH_AUTH_PASSWORD: 'correct horse battery staple',
  DSH_GATEWAY_PORT: '8443',
  DSH_INTERNAL_PORT: '3080',
  DSH_PUBLIC_URL: 'https://dsh.example.com:10443/',
};

test('config accepts valid values and derives defaults', () => {
  const config = loadConfig({ ...BASE_ENV });
  assert.equal(config.host, 'dsh.example.com');
  assert.equal(config.gateway.port, 8443);
  assert.equal(config.gateway.publicUrl, 'https://dsh.example.com:8443');
  assert.equal(config.dshPublicUrl, 'https://dsh.example.com:10443');
  assert.equal(config.upstream.host, '127.0.0.1');
  assert.equal(config.upstream.port, 3080);
  assert.deepEqual(
    config.upstream.args.slice(0, 7),
    ['web', '--host', '127.0.0.1', '--port', '3080', '--no-open', '--trusted-host'],
  );
  assert.equal(config.upstream.args[7], 'dsh.example.com');
  assert.equal(config.auth.sessionTtlMs, 168 * 3600 * 1000);
});

test('host validation rejects schemes, ports, paths and whitespace', () => {
  for (const bad of ['https://dsh.example.com', 'dsh.example.com:8443', 'dsh.example.com/x', 'dsh example.com', 'dsh.example.com@evil.com', '']) {
    assert.throws(() => normalizeAccessHost(bad), ConfigError, bad);
  }
  assert.equal(normalizeAccessHost('DSH.Example.COM'), 'dsh.example.com');
  assert.equal(normalizeAccessHost('192.168.1.20'), '192.168.1.20');
  assert.equal(normalizeAccessHost('localhost'), 'localhost');
  assert.throws(() => normalizeAccessHost('999.1.1.1'), ConfigError);
});

test('credential validation enforces username charset and password length', () => {
  assert.throws(() => validateUsername('bad name'), ConfigError);
  assert.throws(() => validateUsername(''), ConfigError);
  assert.equal(validateUsername('admin_1.ok'), 'admin_1.ok');
  assert.throws(() => validatePassword('short'), ConfigError);
  assert.equal(validatePassword('correct horse battery staple'), 'correct horse battery staple');
});

test('public URL and TLS pair validation', () => {
  assert.throws(() => loadConfig({ ...BASE_ENV, DSH_PUBLIC_URL: 'ftp://example.com' }), ConfigError);
  assert.throws(() => loadConfig({ ...BASE_ENV, DSH_TLS_CERT: '/only/cert' }), ConfigError);
  const config = loadConfig({ ...BASE_ENV, DSH_TLS_CERT: '/c.pem', DSH_TLS_KEY: '/k.pem' });
  assert.equal(config.gateway.certPath, '/c.pem');
  assert.equal(config.gateway.keyPath, '/k.pem');
});

test('version helpers normalize prefixes', () => {
  assert.equal(normalizeVersion('dsh-v0.4.0-rc.1'), '0.4.0-rc.1');
  assert.equal(normalizeVersion('v1.2.3'), '1.2.3');
  assert.equal(readVersion({ DSH_VERSION: 'dsh-v9.9.9' }), '9.9.9');
});

test('credential verifier accepts only the configured pair', async () => {
  const verifier = await createCredentialVerifier({ username: 'admin', password: 'correct horse battery staple' });
  assert.equal(await verifier.verify('admin', 'correct horse battery staple'), true);
  assert.equal(await verifier.verify('admin', 'wrong password!!!'), false);
  assert.equal(await verifier.verify('other', 'correct horse battery staple'), false);
  assert.equal(await verifier.verify('', ''), false);
});

test('sessions create, expire and delete', () => {
  let now = 1_000_000;
  const store = new SessionStore({ ttlMs: 1000, now: () => now });
  const token = store.create('admin');
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(store.get(token).username, 'admin');
  assert.equal(store.get('bogus'), undefined);
  now += 999;
  assert.ok(store.get(token));
  now += 1;
  assert.equal(store.get(token), undefined);
  const second = store.create('admin');
  assert.equal(store.delete(second), true);
  assert.equal(store.delete(second), false);
});

test('rate limiter locks after the configured failures and clears on success', () => {
  let now = 0;
  const limiter = new LoginRateLimiter({ maxFailures: 3, windowMs: 60_000, lockoutMs: 30_000, now: () => now });
  assert.equal(limiter.check('1.2.3.4').allowed, true);
  limiter.recordFailure('1.2.3.4');
  limiter.recordFailure('1.2.3.4');
  assert.equal(limiter.check('1.2.3.4').allowed, true);
  const locked = limiter.recordFailure('1.2.3.4');
  assert.equal(locked.locked, true);
  assert.equal(limiter.check('1.2.3.4').allowed, false);
  assert.ok(limiter.check('1.2.3.4').retryAfterMs > 0);
  assert.equal(limiter.check('5.6.7.8').allowed, true);
  now += 30_000;
  assert.equal(limiter.check('1.2.3.4').allowed, true);
  limiter.recordFailure('5.6.7.8');
  limiter.recordSuccess('5.6.7.8');
  limiter.recordFailure('5.6.7.8');
  limiter.recordFailure('5.6.7.8');
  assert.equal(limiter.check('5.6.7.8').allowed, true, 'failures before a success must not count');
});

test('cookies parse and serialize with hardened flags', () => {
  const cookies = parseCookies('a=1; b=hello%20world; c="quoted"; a=ignored; =empty');
  assert.deepEqual(cookies, { a: '1', b: 'hello world', c: 'quoted' });
  const serialized = serializeSessionCookie('tok', { maxAgeSec: 120 });
  assert.match(serialized, /^__Host-dsh_session=tok; /);
  assert.match(serialized, /Path=\//);
  assert.match(serialized, /HttpOnly/);
  assert.match(serialized, /SameSite=Lax/);
  assert.match(serialized, /Secure/);
  assert.match(serialized, /Max-Age=120/);
  assert.equal(SESSION_COOKIE_NAME, '__Host-dsh_session');
  assert.match(clearSessionCookie(), /Max-Age=0/);
  assert.match(clearSessionCookie(), /__Host-dsh_session=;/);
});

test('safeNext only allows same-origin paths', () => {
  assert.equal(safeNext('/workspace?x=1#frag'), '/workspace?x=1#frag');
  for (const bad of ['https://evil.com', '//evil.com', '/\\evil.com', 'javascript:alert(1)', '/login', '/login?x=1', '/logout', '/healthz', 'relative', '', '/a\nb']) {
    assert.equal(safeNext(bad), '/', bad);
  }
  assert.equal(safeNext(undefined), '/');
  assert.equal(safeNext('/login-ish'), '/login-ish');
});

test('login page escapes reflected values and has no inline scripts', () => {
  const html = renderLoginPage({
    locale: 'zh',
    error: '<b>bad</b>',
    notice: '',
    username: '"<script>alert(1)</script>',
    next: '/x?a=1&b=2',
    version: '0.3.0-rc.5',
  });
  assert.match(html, /<title>登录 · DeepSeek Harness<\/title>/);
  assert.match(html, /action="\/login"/);
  assert.match(html, /dsh-selfhosted v0\.3\.0-rc\.5/);
  assert.match(html, /&lt;b&gt;bad&lt;\/b&gt;/);
  assert.match(html, /value="&quot;&lt;script&gt;alert\(1\)&lt;\/script&gt;"/);
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.match(html, /value="\/x\?a=1&amp;b=2"/);
  assert.match(html, /<script src="\/login\/assets\/login\.js" defer><\/script>/);
  assert.match(html, /class="password-toggle"/);
  assert.match(html, /aria-controls="password"/);
  assert.ok(!/style=/.test(html));
  assert.ok(!/onclick=/.test(html));
});

test('locale selection and messages', () => {
  assert.equal(pickLocale('zh-CN,zh;q=0.9,en;q=0.8'), 'zh');
  assert.equal(pickLocale('en-US,en;q=0.9'), 'en');
  assert.equal(pickLocale('fr-FR'), 'zh');
  assert.equal(pickLocale(''), 'zh');
  assert.equal(formatError('en', 'errorRate', { seconds: 12 }), 'Too many attempts. Try again in 12 seconds.');
  assert.equal(formatError('zh', 'errorInvalid'), '用户名或密码不正确。');
  assert.match(renderLogoutPage({ locale: 'en', version: '1.2.3', username: 'admin' }), /Signed in as admin/);
});

test('launch token extraction and cookie collection', () => {
  const line = '\u001b[32mdsh web:\u001b[0m http://127.0.0.1:3080/?token=abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG';
  assert.equal(stripAnsi(line).includes('\u001b'), false);
  const found = extractLaunchToken(line);
  assert.equal(found.token, 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG');
  assert.equal(found.url.endsWith(`?token=${found.token}`), true);
  assert.equal(extractLaunchToken('no url here'), undefined);

  const cookie = collectCookieHeader([
    '__dsh-session-1=abc; Path=/; HttpOnly; Secure; Max-Age=3600',
    '__dsh-session-old=; Path=/; Max-Age=0',
    'other=value; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    'plain=yes',
  ], Date.parse('2026-12-27T00:00:00Z'));
  assert.equal(cookie, '__dsh-session-1=abc; plain=yes');
});

test('request Host normalization and same-origin checks', () => {
  assert.equal(normalizeRequestHost('DSH.example.com:10443', 'dsh.example.com'), 'dsh.example.com:10443');
  assert.equal(normalizeRequestHost('dsh.example.com:443', 'dsh.example.com'), 'dsh.example.com');
  assert.equal(normalizeRequestHost('dsh.example.com', 'dsh.example.com'), 'dsh.example.com');
  assert.equal(normalizeRequestHost('evil.example.com', 'dsh.example.com'), null);
  assert.equal(normalizeRequestHost('dsh.example.com/path', 'dsh.example.com'), null);
  assert.equal(normalizeRequestHost('', 'dsh.example.com'), null);
  assert.equal(normalizeRequestHost('127.0.0.1:8443', 'dsh.example.com'), null);

  const host = 'dsh.example.com:10443';
  assert.equal(sameOriginRequest({ headers: { origin: `https://${host}`, 'sec-fetch-site': 'same-origin' } }, host), true);
  assert.equal(sameOriginRequest({ headers: { origin: 'https://evil.example.com' } }, host), false);
  assert.equal(sameOriginRequest({ headers: { origin: 'http://dsh.example.com:10443' } }, host), false);
  assert.equal(sameOriginRequest({ headers: { origin: 'null' } }, host), false);
  assert.equal(sameOriginRequest({ headers: {} }, host), true);
  assert.equal(sameOriginRequest({ headers: { 'sec-fetch-site': 'cross-site' } }, host), false);
});
