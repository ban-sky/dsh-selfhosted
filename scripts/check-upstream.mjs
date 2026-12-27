#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  compareDshVersions,
  formatProjectVersion,
  parseProjectVersion,
  validateDshVersion,
} from './version-lib.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SELF_REPO = process.env.GITHUB_REPOSITORY || '';
const TOKEN = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '';
const API = 'https://api.github.com';
const APPSTORE_REPO = process.env.APPSTORE_REPO || '1Panel-dev/appstore';
const APPSTORE_BRANCH = process.env.APPSTORE_BRANCH || 'dev';
const APP_PACKAGE = process.env.APP_PACKAGE || 'deepseek-harness';
const NPM_PACKAGE = '@deepseek-ai/dsh';

const args = process.argv.slice(2);
function argValue(name) {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
}

async function githubFetch(url, { auth = Boolean(TOKEN) } = {}) {
  const headers = {
    'user-agent': 'dsh-selfhosted-sync',
    accept: 'application/vnd.github+json',
  };
  if (auth && TOKEN) headers.authorization = `Bearer ${TOKEN}`;
  const response = await fetch(url, { headers });
  if (!response.ok) {
    throw new Error(`GitHub request failed: ${response.status} ${response.statusText} (${url})`);
  }
  return response.json();
}

async function npmHasVersion(version) {
  const response = await fetch(`https://registry.npmjs.org/${NPM_PACKAGE.replace('/', '%2F')}`, {
    headers: { accept: 'application/vnd.npm.install-v1+json' },
  });
  if (!response.ok) {
    throw new Error(`npm registry request failed: ${response.status} ${response.statusText}`);
  }
  const metadata = await response.json();
  return Boolean(metadata.versions && metadata.versions[version]);
}

/**
 * The sync target is the version directory shipped by the official 1Panel
 * deepseek-harness app, not the newest tag in the DSH repository. This keeps
 * the self-hosted app aligned with what 1Panel's app store offers.
 */
async function fetchOfficialAppVersions() {
  const url = `${API}/repos/${APPSTORE_REPO}/contents/apps/${APP_PACKAGE}?ref=${encodeURIComponent(APPSTORE_BRANCH)}`;
  const entries = await githubFetch(url, { auth: false });
  if (!Array.isArray(entries)) throw new Error(`unexpected contents response from ${url}`);
  const versions = [];
  for (const entry of entries) {
    if (entry.type !== 'dir') continue;
    const parsed = parseProjectVersion(entry.name);
    if (!parsed || parsed.revision !== 0) continue;
    try {
      if (validateDshVersion(parsed.dshVersion) !== parsed.dshVersion) continue;
    } catch {
      continue;
    }
    versions.push(parsed.dshVersion);
  }
  versions.sort((a, b) => compareDshVersions(b, a));
  return [...new Set(versions)];
}

async function resolveOfficialTarget() {
  const official = await fetchOfficialAppVersions();
  if (official.length === 0) {
    throw new Error(`no version directories found in ${APPSTORE_REPO} apps/${APP_PACKAGE}`);
  }
  console.log(`official 1Panel app versions: ${official.join(', ')}`);
  for (const version of official) {
    if (await npmHasVersion(version)) {
      if (version !== official[0]) {
        console.log(`newer official version ${official[0]} is not published on npm yet; using ${version}`);
      }
      return version;
    }
    console.log(`official version ${version} is not published on npm yet; trying an older one`);
  }
  throw new Error(`no version of ${NPM_PACKAGE} matching ${APPSTORE_REPO} apps/${APP_PACKAGE} is published`);
}

async function tagExists(tag) {
  if (!SELF_REPO) return false;
  const headers = {
    'user-agent': 'dsh-selfhosted-sync',
    accept: 'application/vnd.github+json',
  };
  if (TOKEN) headers.authorization = `Bearer ${TOKEN}`;
  const response = await fetch(`${API}/repos/${SELF_REPO}/git/ref/tags/${encodeURIComponent(tag)}`, {
    headers,
  });
  if (response.status === 404) return false;
  if (!response.ok) {
    throw new Error(`tag lookup failed: ${response.status} ${response.statusText} (${tag})`);
  }
  return true;
}

async function releaseExists(version) {
  if (!SELF_REPO) return false;
  const headers = {
    'user-agent': 'dsh-selfhosted-sync',
    accept: 'application/vnd.github+json',
  };
  if (TOKEN) headers.authorization = `Bearer ${TOKEN}`;
  const response = await fetch(`${API}/repos/${SELF_REPO}/releases/tags/v${version}`, { headers });
  if (response.status === 404) return false;
  if (!response.ok) {
    throw new Error(`release lookup failed: ${response.status} ${response.statusText}`);
  }
  const release = await response.json();
  if (release.draft) return false;
  const names = new Set((release.assets ?? []).map((asset) => asset.name));
  return names.has(`dsh-selfhosted-${version}.tar.gz`) && names.has('SHA256SUMS');
}

function readCurrent() {
  const versionFile = join(ROOT, 'VERSION');
  if (!existsSync(versionFile)) throw new Error('VERSION file is missing');
  const current = parseProjectVersion(readFileSync(versionFile, 'utf8'));
  if (!current) throw new Error(`invalid VERSION file: ${readFileSync(versionFile, 'utf8').trim()}`);
  const upstreamFile = join(ROOT, 'UPSTREAM_VERSION');
  if (existsSync(upstreamFile)) {
    const upstream = validateDshVersion(readFileSync(upstreamFile, 'utf8'));
    if (upstream !== current.dshVersion) {
      throw new Error(`VERSION base (${current.dshVersion}) != UPSTREAM_VERSION (${upstream})`);
    }
  }
  return current;
}

async function nextUnusedProjectVersion(dshVersion) {
  for (let revision = 0; revision <= 100; revision += 1) {
    const candidate = formatProjectVersion(dshVersion, revision);
    if (!(await tagExists(`v${candidate}`))) return candidate;
  }
  throw new Error(`no free project version found for DSH ${dshVersion}`);
}

async function resolveTargetProjectVersion({ input, current }) {
  let targetDsh;
  let requestedRevision;
  if (input) {
    const parsedInput = parseProjectVersion(input);
    if (!parsedInput) throw new Error(`invalid version input: ${input}`);
    targetDsh = parsedInput.dshVersion;
    if (parsedInput.revision > 0) requestedRevision = parsedInput.revision;
    const comparison = compareDshVersions(targetDsh, current.dshVersion);
    if (comparison < 0) {
      throw new Error(`refusing to downgrade from ${current.dshVersion} to ${targetDsh}`);
    }
    if (comparison === 0) {
      const nextRevision = requestedRevision ?? current.revision;
      if (nextRevision < current.revision) {
        throw new Error(`refusing to downgrade project version from ${current.version}`);
      }
      return formatProjectVersion(targetDsh, nextRevision);
    }
    if (requestedRevision !== undefined) {
      const candidate = formatProjectVersion(targetDsh, requestedRevision);
      if (candidate !== current.version && (await tagExists(`v${candidate}`))) {
        throw new Error(`tag v${candidate} already exists; choose another revision`);
      }
      return candidate;
    }
    return nextUnusedProjectVersion(targetDsh);
  }

  const official = await resolveOfficialTarget();
  console.log(`latest published official 1Panel app version: ${official}`);
  const comparison = compareDshVersions(official, current.dshVersion);
  if (comparison < 0) {
    console.log(
      `official 1Panel app version (${official}) is older than the current DSH base (${current.dshVersion}); keeping ${current.version}`,
    );
    return current.version;
  }
  if (comparison === 0) return current.version;
  return nextUnusedProjectVersion(official);
}

async function main() {
  const current = readCurrent();
  const inputRaw = (argValue('version') ?? process.env.INPUT_VERSION ?? '').trim();

  const target = await resolveTargetProjectVersion({ input: inputRaw, current });
  const targetParsed = parseProjectVersion(target);
  if (!targetParsed) throw new Error(`invalid resolved version: ${target}`);
  const released = await releaseExists(target);
  const needsUpdate = target !== current.version;
  const needsRelease = !released;
  const outputs = {
    version: target,
    dsh_version: targetParsed.dshVersion,
    tag: `v${target}`,
    current: current.version,
    current_dsh_version: current.dshVersion,
    needs_update: String(needsUpdate),
    needs_release: String(needsRelease),
    release_exists: String(released),
  };

  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      Object.entries(outputs)
        .map(([key, value]) => `${key}=${value}\n`)
        .join(''),
    );
  }

  console.log(`current: ${current.version} (DSH ${current.dshVersion})`);
  console.log(`target: ${target} (DSH ${targetParsed.dshVersion})`);
  console.log(`release exists with assets: ${released}`);
  console.log(`needs update: ${needsUpdate}`);
  console.log(`needs release: ${needsRelease}`);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().catch((error) => {
    console.error(`check-upstream: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
