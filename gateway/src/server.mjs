import { X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, chmodSync } from 'node:fs';
import { isIP } from 'node:net';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ConfigError, loadConfig } from './config.mjs';
import { createGateway } from './gateway.mjs';
import { DshSupervisor } from './supervisor.mjs';

function certCoversHost(certPem, host) {
  try {
    const certificate = new X509Certificate(certPem);
    const validTo = Date.parse(certificate.validTo);
    if (!Number.isFinite(validTo) || validTo - Date.now() < 24 * 3600 * 1000) return false;
    const san = String(certificate.subjectAltName || '');
    const entries = san.split(',').map((entry) => entry.trim());
    if (isIP(host)) return entries.includes(`IP Address:${host}`);
    return entries.includes(`DNS:${host}`);
  } catch {
    return false;
  }
}

function generateCertificate(host, keyPath, certPath, days) {
  const san = isIP(host) ? `IP:${host}` : `DNS:${host}`;
  try {
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey', 'rsa:2048',
        '-nodes',
        '-keyout', keyPath,
        '-out', certPath,
        '-days', String(days),
        '-subj', `/CN=${host}`,
        '-addext', `subjectAltName=${san}`,
        '-addext', 'basicConstraints=critical,CA:FALSE',
        '-addext', 'keyUsage=critical,digitalSignature,keyEncipherment',
        '-addext', 'extendedKeyUsage=serverAuth',
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    chmodSync(keyPath, 0o600);
  } catch (error) {
    const detail = error?.stderr ? String(error.stderr).trim() : error instanceof Error ? error.message : String(error);
    throw new Error(`failed to generate the TLS certificate with openssl: ${detail}`);
  }
}

/**
 * Uses DSH_TLS_CERT/DSH_TLS_KEY when supplied; otherwise keeps a self-signed
 * certificate for the public host in the certificate data directory.
 */
export function ensureTls(config, logger = console) {
  const { certPath, keyPath, certDir, certDays } = config.gateway;
  if (certPath && keyPath) {
    return {
      cert: readFileSync(certPath),
      key: readFileSync(keyPath),
    };
  }

  mkdirSync(certDir, { recursive: true, mode: 0o700 });
  const keyFile = join(certDir, 'gateway.key');
  const certFile = join(certDir, 'gateway.crt');

  if (existsSync(keyFile) && existsSync(certFile)) {
    const cert = readFileSync(certFile, 'utf8');
    if (certCoversHost(cert, config.host)) {
      return { cert, key: readFileSync(keyFile, 'utf8') };
    }
    logger.info('[gateway] existing self-signed certificate does not cover the configured host; regenerating');
  }

  logger.info(`[gateway] generating a self-signed TLS certificate for ${config.host}`);
  generateCertificate(config.host, keyFile, certFile, certDays);
  return { cert: readFileSync(certFile, 'utf8'), key: readFileSync(keyFile, 'utf8') };
}

function shutdown(logger, server, supervisor) {
  let closing = false;
  return () => {
    if (closing) return;
    closing = true;
    logger.info('[gateway] shutting down');
    server.close();
    const force = setTimeout(() => process.exit(0), 8000);
    force.unref?.();
    supervisor.stop().finally(() => process.exit(0));
  };
}

export async function main(env = process.env, logger = console) {
  let config;
  try {
    config = loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) {
      logger.error(`dsh-selfhosted: configuration error: ${error.message}`);
      process.exitCode = 1;
      return;
    }
    throw error;
  }

  let tlsOptions;
  try {
    tlsOptions = ensureTls(config, logger);
  } catch (error) {
    logger.error(`dsh-selfhosted: TLS setup failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    return;
  }

  const supervisor = new DshSupervisor({ config, logger });
  supervisor.start();

  const gateway = await createGateway({ config, supervisor, tlsOptions, logger });
  const { server } = gateway;

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.gateway.port, config.gateway.bind, () => {
      server.off('error', reject);
      resolve();
    });
  }).catch((error) => {
    logger.error(`dsh-selfhosted: could not listen on ${config.gateway.bind}:${config.gateway.port}: ${error instanceof Error ? error.message : String(error)}`);
    return supervisor.stop().finally(() => {
      process.exitCode = 1;
    });
  });
  if (process.exitCode) return;

  logger.info(`[gateway] dsh-selfhosted v${config.version} listening on https://${config.gateway.bind}:${config.gateway.port}`);
  logger.info(`[gateway] public host: ${config.host}; upstream DSH: http://${config.upstream.host}:${config.upstream.port}`);
  logger.info("[gateway] sign-in is required; DSH's own launch token stays between the gateway and the loopback server");

  const onSignal = shutdown(logger, server, supervisor);
  process.once('SIGTERM', onSignal);
  process.once('SIGINT', onSignal);
}

const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : '';
if (entry === import.meta.url) {
  main().catch((error) => {
    console.error(`dsh-selfhosted: fatal error: ${error instanceof Error ? error.stack || error.message : String(error)}`);
    process.exit(1);
  });
}
