import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const GATEWAY_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

export function readVersion(env = process.env) {
  if (env.DSH_VERSION && env.DSH_VERSION.trim()) {
    return normalizeVersion(env.DSH_VERSION);
  }
  for (const candidate of [join(GATEWAY_ROOT, 'VERSION'), join(GATEWAY_ROOT, '..', 'VERSION')]) {
    if (existsSync(candidate)) {
      const value = readFileSync(candidate, 'utf8').trim();
      if (value) return normalizeVersion(value);
    }
  }
  return '0.0.0';
}

export function normalizeVersion(value) {
  return String(value).trim().replace(/^dsh-v/i, '').replace(/^v/i, '');
}

/**
 * 1Panel only accepts a bare hostname in HTTPS_ACCESS_HOST. Keep that
 * restriction here as well so standalone Docker deployments get the same
 * validation and a clear error message.
 */
export function normalizeAccessHost(raw) {
  const value = String(raw ?? '').trim();
  if (!value) {
    throw new ConfigError('HTTPS_ACCESS_HOST is required (for example: dsh.example.com or 192.168.1.10).');
  }
  if (value.length > 253) {
    throw new ConfigError('HTTPS_ACCESS_HOST is too long.');
  }
  if (/[\s/\\@:?#[\]%]/.test(value) || value.includes('://')) {
    throw new ConfigError(
      'HTTPS_ACCESS_HOST must be a hostname or IPv4 address without scheme, port, or path.',
    );
  }
  const lower = value.toLowerCase();
  const octets = lower.split('.');
  const isIPv4 = octets.length === 4 && octets.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255);
  const isHostname =
    /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/.test(lower);
  if ((/^[0-9.]+$/.test(lower) && !isIPv4) || (!isIPv4 && !isHostname)) {
    throw new ConfigError('HTTPS_ACCESS_HOST is not a valid hostname or IPv4 address.');
  }
  return lower;
}

export function validateUsername(raw) {
  const value = String(raw ?? '');
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(value)) {
    throw new ConfigError(
      'DSH_AUTH_USERNAME is required and may only contain letters, digits, ".", "_" and "-" (1-64 characters).',
    );
  }
  return value;
}

export function validatePassword(raw) {
  const value = String(raw ?? '');
  if (value.length < 12) {
    throw new ConfigError('DSH_AUTH_PASSWORD must be at least 12 characters long.');
  }
  if (value.length > 1024) {
    throw new ConfigError('DSH_AUTH_PASSWORD must not exceed 1024 characters.');
  }
  return value;
}

function parseInteger(env, name, fallback, { min, max }) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  if (!/^\d+$/.test(raw)) {
    throw new ConfigError(`${name} must be an integer.`);
  }
  const value = Number(raw);
  if (value < min || value > max) {
    throw new ConfigError(`${name} must be between ${min} and ${max}.`);
  }
  return value;
}

function parseOptionalUrl(raw, name) {
  if (!raw || !raw.trim()) return '';
  const value = raw.trim();
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new ConfigError(`${name} must be an absolute URL (for example https://dsh.example.com:10443).`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new ConfigError(`${name} must use http:// or https://.`);
  }
  return value.replace(/\/+$/, '');
}

export function loadConfig(env = process.env) {
  const accessHost = normalizeAccessHost(env.HTTPS_ACCESS_HOST);
  const username = validateUsername(env.DSH_AUTH_USERNAME);
  const password = validatePassword(env.DSH_AUTH_PASSWORD);

  const gatewayPort = parseInteger(env, 'DSH_GATEWAY_PORT', 8443, { min: 1, max: 65535 });
  const upstreamPort = parseInteger(env, 'DSH_INTERNAL_PORT', 3080, { min: 1, max: 65535 });
  const sessionTtlHours = parseInteger(env, 'DSH_SESSION_TTL_HOURS', 168, { min: 1, max: 720 });

  const certPath = (env.DSH_TLS_CERT || '').trim();
  const keyPath = (env.DSH_TLS_KEY || '').trim();
  if (Boolean(certPath) !== Boolean(keyPath)) {
    throw new ConfigError('DSH_TLS_CERT and DSH_TLS_KEY must be set together.');
  }

  const bind = (env.DSH_GATEWAY_BIND || '0.0.0.0').trim();
  if (!bind) throw new ConfigError('DSH_GATEWAY_BIND must not be empty.');

  return {
    version: readVersion(env),
    host: accessHost,
    gateway: {
      bind,
      port: gatewayPort,
      publicUrl: `https://${accessHost}:${gatewayPort}`,
      certPath: certPath || '',
      keyPath: keyPath || '',
      certDir: (env.DSH_TLS_DIR || '/data/certs').trim(),
      certDays: 825,
    },
    upstream: {
      host: '127.0.0.1',
      port: upstreamPort,
      command: (env.DSH_BIN || 'dsh').trim() || 'dsh',
      args: [
        'web',
        '--host', '127.0.0.1',
        '--port', String(upstreamPort),
        '--no-open',
        '--trusted-host', accessHost,
      ],
    },
    // DSH_PUBLIC_URL is the URL users see in their browser. 1Panel maps the
    // container's 8443 to an arbitrary host port, so the compose file passes
    // the real host port here. When absent, fall back to the gateway default.
    dshPublicUrl:
      parseOptionalUrl(env.DSH_PUBLIC_URL, 'DSH_PUBLIC_URL') || `https://${accessHost}:${gatewayPort}`,
    auth: {
      username,
      password,
      sessionTtlMs: sessionTtlHours * 3600 * 1000,
      maxFailures: parseInteger(env, 'DSH_LOGIN_MAX_FAILURES', 5, { min: 1, max: 100 }),
      failureWindowMs: 5 * 60 * 1000,
      lockoutMs: 5 * 60 * 1000,
      maxBodyBytes: 16 * 1024,
    },
    logLevel: (env.DSH_GATEWAY_LOG_LEVEL || 'info').trim(),
  };
}
