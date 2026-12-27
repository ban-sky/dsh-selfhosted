import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(crypto.scrypt);
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const KEY_LENGTH = 64;

function sha256(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest();
}

/**
 * Verifies credentials with a fixed amount of work regardless of whether the
 * username matches, so response timing does not reveal valid usernames.
 */
export async function createCredentialVerifier({ username, password }) {
  const usernameDigest = sha256(username);
  const passwordSalt = crypto.randomBytes(16);
  const passwordKey = await scryptAsync(Buffer.from(password, 'utf8'), passwordSalt, KEY_LENGTH, SCRYPT_OPTIONS);

  const dummySalt = crypto.randomBytes(16);
  const dummyKey = await scryptAsync(Buffer.from(crypto.randomUUID(), 'utf8'), dummySalt, KEY_LENGTH, SCRYPT_OPTIONS);

  return {
    async verify(candidateUsername, candidatePassword) {
      const candidateName = String(candidateUsername ?? '');
      const candidateSecret = String(candidatePassword ?? '');
      const candidateDigest = sha256(candidateName);

      const actualKey = await scryptAsync(Buffer.from(candidateSecret, 'utf8'), passwordSalt, KEY_LENGTH, SCRYPT_OPTIONS);
      const decoyKey = await scryptAsync(Buffer.from(candidateSecret, 'utf8'), dummySalt, KEY_LENGTH, SCRYPT_OPTIONS);

      const usernameOk = crypto.timingSafeEqual(candidateDigest, usernameDigest);
      const passwordOk = crypto.timingSafeEqual(actualKey, passwordKey);
      const decoyOk = crypto.timingSafeEqual(decoyKey, dummyKey);
      // decoyOk is always false; folding it in keeps both scrypt runs on the path.
      return usernameOk && passwordOk && !decoyOk;
    },
  };
}

/**
 * Server-side session store. Only a SHA-256 digest of each random session
 * token is kept in memory, so leaking the map does not leak usable cookies.
 */
export class SessionStore {
  constructor({ ttlMs, maxSessions = 2000, now = () => Date.now() }) {
    this.ttlMs = ttlMs;
    this.maxSessions = maxSessions;
    this.now = now;
    this.sessions = new Map();
  }

  static #tokenId(token) {
    return crypto.createHash('sha256').update(String(token), 'utf8').digest('base64url');
  }

  #prune() {
    const now = this.now();
    for (const [id, session] of this.sessions) {
      if (session.expiresAt <= now) this.sessions.delete(id);
    }
  }

  create(username) {
    this.#prune();
    while (this.sessions.size >= this.maxSessions) {
      const oldest = this.sessions.keys().next().value;
      this.sessions.delete(oldest);
    }
    const token = crypto.randomBytes(32).toString('base64url');
    this.sessions.set(SessionStore.#tokenId(token), {
      username,
      createdAt: this.now(),
      expiresAt: this.now() + this.ttlMs,
    });
    return token;
  }

  get(token) {
    if (typeof token !== 'string' || !token || token.length > 256) return undefined;
    const id = SessionStore.#tokenId(token);
    const session = this.sessions.get(id);
    if (!session) return undefined;
    if (session.expiresAt <= this.now()) {
      this.sessions.delete(id);
      return undefined;
    }
    return { username: session.username, expiresAt: session.expiresAt };
  }

  delete(token) {
    if (typeof token !== 'string' || !token) return false;
    return this.sessions.delete(SessionStore.#tokenId(token));
  }

  get size() {
    this.#prune();
    return this.sessions.size;
  }
}

/**
 * Per-client failed-login throttling: after maxFailures within windowMs the
 * client is locked out for lockoutMs. Success clears the record.
 */
export class LoginRateLimiter {
  constructor({ maxFailures = 5, windowMs = 5 * 60 * 1000, lockoutMs = 5 * 60 * 1000, now = () => Date.now(), maxKeys = 5000 }) {
    this.maxFailures = maxFailures;
    this.windowMs = windowMs;
    this.lockoutMs = lockoutMs;
    this.now = now;
    this.maxKeys = maxKeys;
    this.records = new Map();
  }

  #pruneRecord(record, now) {
    if (!record) return null;
    if (record.lockedUntil > now) return record;
    record.lockedUntil = 0;
    record.failures = record.failures.filter((t) => now - t < this.windowMs);
    return record.failures.length || record.lockedUntil ? record : null;
  }

  #get(key) {
    const now = this.now();
    const existing = this.records.get(key);
    const pruned = this.#pruneRecord(existing, now);
    if (pruned !== existing) {
      if (pruned) this.records.set(key, pruned);
      else this.records.delete(key);
    }
    return pruned;
  }

  check(key) {
    const record = this.#get(key);
    const now = this.now();
    if (record && record.lockedUntil > now) {
      return { allowed: false, retryAfterMs: record.lockedUntil - now };
    }
    return { allowed: true, retryAfterMs: 0 };
  }

  recordFailure(key) {
    const now = this.now();
    let record = this.#get(key);
    if (!record) {
      record = { failures: [], lockedUntil: 0 };
      this.records.set(key, record);
      while (this.records.size > this.maxKeys) {
        const oldest = this.records.keys().next().value;
        this.records.delete(oldest);
      }
    }
    record.failures.push(now);
    record.failures = record.failures.filter((t) => now - t < this.windowMs);
    if (record.failures.length >= this.maxFailures) {
      record.lockedUntil = now + this.lockoutMs;
      record.failures = [];
    }
    return {
      locked: record.lockedUntil > now,
      retryAfterMs: Math.max(0, record.lockedUntil - now),
      remaining: record.lockedUntil > now ? 0 : Math.max(0, this.maxFailures - record.failures.length),
    };
  }

  recordSuccess(key) {
    this.records.delete(key);
  }
}

export function parseCookies(header) {
  const cookies = {};
  if (typeof header !== 'string' || !header) return cookies;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 1) continue;
    const name = part.slice(0, index).trim();
    if (!name || name in cookies) continue;
    let value = part.slice(index + 1).trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) value = value.slice(1, -1);
    try {
      cookies[name] = decodeURIComponent(value);
    } catch {
      cookies[name] = value;
    }
  }
  return cookies;
}

export const SESSION_COOKIE_NAME = '__Host-dsh_session';

export function serializeSessionCookie(value, { maxAgeSec, secure = true }) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${value}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function clearSessionCookie({ secure = true } = {}) {
  return serializeSessionCookie('', { maxAgeSec: 0, secure });
}

/**
 * Only same-origin path redirects are allowed after login/logout.
 */
export function safeNext(raw) {
  if (typeof raw !== 'string') return '/';
  const value = raw.trim();
  if (!value || value.length > 2048) return '/';
  if (!value.startsWith('/') || value.startsWith('//')) return '/';
  if (value.includes('\\') || /[\u0000-\u001f\u007f]/.test(value)) return '/';
  const lower = value.toLowerCase();
  if (
    lower === '/login' || lower.startsWith('/login?') || lower.startsWith('/login/') ||
    lower === '/logout' || lower.startsWith('/logout?') || lower.startsWith('/logout/') ||
    lower === '/login' ||
    lower.startsWith('/healthz')
  ) {
    return '/';
  }
  return value;
}
