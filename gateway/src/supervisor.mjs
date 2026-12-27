import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import http from 'node:http';

const ANSI_PATTERN = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const LAUNCH_TOKEN_PATTERN = /(https?:\/\/[^\s"'`]*?[?&]token=([A-Za-z0-9_-]{16,}))/;
const LOOPBACK_TIMEOUT_MS = 10000;

export function stripAnsi(value) {
  return String(value).replace(ANSI_PATTERN, '');
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Extract the launch token from a DSH startup line (`dsh web: <url>?token=...`). */
export function extractLaunchToken(text) {
  const match = stripAnsi(text).match(LAUNCH_TOKEN_PATTERN);
  return match ? { url: match[1], token: match[2] } : undefined;
}

/** Parse Set-Cookie response headers into a single upstream Cookie header. */
export function collectCookieHeader(setCookieHeaders, now = Date.now()) {
  const list = Array.isArray(setCookieHeaders) ? setCookieHeaders : setCookieHeaders ? [setCookieHeaders] : [];
  const pairs = [];
  for (const raw of list) {
    const [pair, ...attributes] = String(raw).split(';');
    const index = pair.indexOf('=');
    if (index < 1) continue;
    const name = pair.slice(0, index).trim();
    const value = pair.slice(index + 1).trim();
    if (!name || !value) continue;
    let expired = false;
    for (const attribute of attributes) {
      const [key, val] = attribute.trim().split('=');
      if (key.toLowerCase() === 'max-age' && Number(val) <= 0) expired = true;
      if (key.toLowerCase() === 'expires') {
        const when = Date.parse(val);
        if (Number.isFinite(when) && when <= now) expired = true;
      }
    }
    if (!expired) pairs.push(`${name}=${value}`);
  }
  return pairs.join('; ');
}

/**
 * Runs the loopback DSH web server, scrapes its one-time launch token from
 * stdout, and exchanges that token for a DSH browser-session cookie for each
 * public Host authority on demand. The launch token never reaches a client or
 * a log line after redaction.
 */
export class DshSupervisor extends EventEmitter {
  constructor({ config, logger = console, startupTimeoutMs = 30000, restartDelaysMs = [1000, 2000, 5000, 10000, 15000] }) {
    super();
    this.config = config;
    this.logger = logger;
    this.startupTimeoutMs = startupTimeoutMs;
    this.restartDelaysMs = restartDelaysMs;
    this.child = null;
    this.token = null;
    this.stopping = false;
    this.restartAttempt = 0;
    this.restartTimer = null;
    this.childStartedAt = 0;
    this.cookies = new Map();
    this.exchanging = new Map();
    this.lastError = '';
    this.#buffer = { stdout: '', stderr: '' };
  }

  #buffer;

  get ready() {
    return Boolean(this.token) && this.child !== null && this.child.exitCode === null;
  }

  getStatus() {
    return {
      ready: this.ready,
      pid: this.child?.pid ?? null,
      tokenKnown: Boolean(this.token),
      restartAttempt: this.restartAttempt,
      lastError: this.lastError,
    };
  }

  start() {
    if (this.stopping || this.child) return;
    this.#spawn();
  }

  #spawn() {
    this.restartTimer = null;
    this.childStartedAt = Date.now();
    this.emit('status');

    const args = [...this.config.upstream.args];
    if (this.config.dshPublicUrl) {
      args.push('--public-url', this.config.dshPublicUrl);
    }
    const env = {
      ...process.env,
      NO_COLOR: '1',
      FORCE_COLOR: '0',
    };

    let child;
    try {
      child = spawn(this.config.upstream.command, args, {
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      this.logger.error(`[dsh] could not spawn: ${this.lastError}`);
      this.#scheduleRestart();
      return;
    }

    this.child = child;
    this.#buffer.stdout = '';
    this.#buffer.stderr = '';

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => this.#consume('stdout', chunk));
    child.stderr.on('data', (chunk) => this.#consume('stderr', chunk));

    child.on('error', (error) => {
      this.lastError = error instanceof Error ? error.message : String(error);
      this.logger.error(`[dsh] process error: ${this.lastError}`);
    });

    child.on('exit', (code, signal) => {
      if (this.child !== child) return;
      this.child = null;
      this.token = null;
      this.cookies.clear();
      this.exchanging.clear();
      this.emit('status');
      if (this.stopping) return;
      this.logger.error(`[dsh] exited (code=${code ?? 'null'}, signal=${signal ?? 'none'}); restarting`);
      this.#scheduleRestart();
    });

    this.logger.info(`[dsh] starting: ${this.config.upstream.command} ${args.join(' ')}`);
  }

  #scheduleRestart() {
    if (this.stopping || this.restartTimer) return;
    const index = Math.min(this.restartAttempt, this.restartDelaysMs.length - 1);
    const wait = this.restartDelaysMs[index];
    this.restartAttempt += 1;
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (!this.stopping) this.#spawn();
    }, wait);
    this.restartTimer.unref?.();
  }

  #consume(stream, chunk) {
    const combined = this.#buffer[stream] + chunk;
    const lines = combined.split(/\r?\n/);
    this.#buffer[stream] = lines.pop() ?? '';
    for (const line of lines) this.#handleLine(stream, line);
    if (this.#buffer[stream].length > 64 * 1024) {
      this.#buffer[stream] = this.#buffer[stream].slice(-64 * 1024);
    }
  }

  #handleLine(stream, rawLine) {
    const clean = stripAnsi(rawLine);
    if (!this.token) {
      const found = extractLaunchToken(clean);
      if (found) {
        this.token = found.token;
        this.restartAttempt = 0;
        this.lastError = '';
        this.logger.info(`[dsh] web server is ready (launch token captured)`);
        this.emit('status');
      }
    }
    if (!clean.trim()) return;
    const redacted = this.#redact(clean);
    if (stream === 'stderr') this.logger.error(`[dsh] ${redacted}`);
    else this.logger.info(`[dsh] ${redacted}`);
  }

  #redact(text) {
    let out = String(text);
    if (this.token) out = out.split(this.token).join('[redacted]');
    out = out.replace(/([?&]token=)[A-Za-z0-9_-]+/g, '$1[redacted]');
    return out;
  }

  async #waitForToken(timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (!this.token) {
      if (this.stopping) throw new Error('DSH gateway is shutting down');
      if (Date.now() >= deadline) throw new Error('DSH web server did not become ready in time');
      await delay(100);
    }
    return this.token;
  }

  /**
   * Returns an upstream DSH Cookie header for the browser-visible Host
   * authority, minting one from the launch token when necessary.
   */
  async getCookie(authority, { timeoutMs = this.startupTimeoutMs } = {}) {
    const cached = this.cookies.get(authority);
    if (cached) return cached;
    const pending = this.exchanging.get(authority);
    if (pending) return pending;

    const task = (async () => {
      const token = await this.#waitForToken(timeoutMs);
      const cookie = await this.#exchangeToken(authority, token);
      if (!this.stopping) {
        this.cookies.set(authority, cookie);
        this.logger.info(`[dsh] upstream session established for Host ${authority}`);
      }
      return cookie;
    })();
    this.exchanging.set(authority, task);
    try {
      return await task;
    } finally {
      this.exchanging.delete(authority);
    }
  }

  /** Drops a cached cookie (for example after an upstream 401). */
  invalidateCookie(authority) {
    this.cookies.delete(authority);
  }

  #exchangeToken(authority, token) {
    return new Promise((resolve, reject) => {
      const request = http.request(
        {
          host: this.config.upstream.host,
          port: this.config.upstream.port,
          method: 'GET',
          path: `/?token=${encodeURIComponent(token)}`,
          headers: {
            host: authority,
            connection: 'close',
            'user-agent': 'dsh-selfhosted-gateway',
          },
          setHost: false,
        },
        (response) => {
          const setCookies = response.headers['set-cookie'] ?? [];
          response.resume();
          response.on('end', () => {
            const cookie = collectCookieHeader(setCookies);
            if ((response.statusCode === 303 || response.statusCode === 302 || response.statusCode === 200) && cookie) {
              resolve(cookie);
            } else {
              reject(new Error(`DSH token exchange failed (HTTP ${response.statusCode ?? 'unknown'})`));
            }
          });
        },
      );
      request.setTimeout(LOOPBACK_TIMEOUT_MS, () => {
        request.destroy(new Error('DSH token exchange timed out'));
      });
      request.on('error', (error) => reject(error));
      request.end();
    });
  }

  async stop() {
    this.stopping = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    const child = this.child;
    if (!child || child.exitCode !== null) return;
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
        resolve();
      }, 5000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      try { child.kill('SIGTERM'); } catch { clearTimeout(timer); resolve(); }
    });
  }
}
