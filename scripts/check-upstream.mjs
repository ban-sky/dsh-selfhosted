#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const UPSTREAM_REPO = process.env.UPSTREAM_REPO || 'deepseek-ai/deepseek-harness';
const SELF_REPO = process.env.GITHUB_REPOSITORY || '';
const TOKEN = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '';
const API = 'https://api.github.com';

const args = process.argv.slice(2);
function argValue(name) {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
}

function normalizeVersion(value) {
  return String(value ?? '').trim().replace(/^dsh-v/i, '').replace(/^v/i, '');
}

function validateVersion(version) {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`invalid version: ${version}`);
  }
  return version;
}

/** Parse an official tag (dsh-vX.Y.Z[-pre.N]); returns null for other tags. */
export function parseUpstreamTag(name) {
  const match = /^dsh-v(\d+)\.(\d+)\.(\d+)(?:-(alpha|beta|rc)\.(\d+))?$/.exec(name);
  if (!match) return null;
  const [, major, minor, patch, pre, preNumber] = match;
  return {
    version: `${major}.${minor}.${patch}${pre ? `-${pre}.${preNumber}` : ''}`,
    major: Number(major),
    minor: Number(minor),
    patch: Number(patch),
    prerelease: pre ? { name: pre, number: Number(preNumber) } : null,
  };
}

function compareParsed(a, b) {
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] - b[key];
  }
  if (a.prerelease && !b.prerelease) return -1;
  if (!a.prerelease && b.prerelease) return 1;
  if (!a.prerelease && !b.prerelease) return 0;
  const order = { alpha: 0, beta: 1, rc: 2 };
  const byName = (order[a.prerelease.name] ?? 0) - (order[b.prerelease.name] ?? 0);
  if (byName !== 0) return byName;
  return a.prerelease.number - b.prerelease.number;
}

export function compareVersions(a, b) {
  const parsedA = parseUpstreamTag(`dsh-v${a}`) ?? parseUpstreamTag(`dsh-v${a}-rc.0`);
  const parsedB = parseUpstreamTag(`dsh-v${b}`) ?? parseUpstreamTag(`dsh-v${b}-rc.0`);
  if (!parsedA || !parsedB) throw new Error(`cannot compare versions: ${a}, ${b}`);
  const result = compareParsed(parsedA, parsedB);
  if (result === 0 && a !== b) return a < b ? -1 : 1;
  return result;
}

async function githubFetch(url) {
  const headers = {
    'user-agent': 'dsh-selfhosted-sync',
    accept: 'application/vnd.github+json',
  };
  if (TOKEN) headers.authorization = `Bearer ${TOKEN}`;
  const response = await fetch(url, { headers });
  if (!response.ok) {
    throw new Error(`GitHub request failed: ${response.status} ${response.statusText} (${url})`);
  }
  return response.json();
}

async function fetchUpstreamTags() {
  const tags = [];
  for (let page = 1; page <= 5; page += 1) {
    const batch = await githubFetch(`${API}/repos/${UPSTREAM_REPO}/tags?per_page=100&page=${page}`);
    tags.push(...batch);
    if (batch.length < 100) break;
  }
  return tags;
}

async function npmHasVersion(version) {
  const response = await fetch('https://registry.npmjs.org/@deepseek-ai%2Fdsh', {
    headers: { accept: 'application/vnd.npm.install-v1+json' },
  });
  if (!response.ok) {
    throw new Error(`npm registry request failed: ${response.status} ${response.statusText}`);
  }
  const metadata = await response.json();
  return Boolean(metadata.versions && metadata.versions[version]);
}

async function resolveLatestUpstreamVersion() {
  const tags = await fetchUpstreamTags();
  const candidates = [];
  const seen = new Set();
  for (const tag of tags) {
    const parsed = parseUpstreamTag(tag.name);
    if (!parsed) continue;
    if (parsed.prerelease && parsed.prerelease.name !== 'rc') continue; // stable releases and rc only
    if (seen.has(parsed.version)) continue;
    seen.add(parsed.version);
    candidates.push(parsed);
  }
  candidates.sort((a, b) => compareParsed(b, a));
  for (const candidate of candidates) {
    if (await npmHasVersion(candidate.version)) return candidate.version;
  }
  throw new Error(`no published stable/rc version found in ${UPSTREAM_REPO}`);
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

function readCurrentVersion() {
  const candidate = join(ROOT, 'VERSION');
  if (!existsSync(candidate)) throw new Error('VERSION file is missing');
  return validateVersion(normalizeVersion(readFileSync(candidate, 'utf8')));
}

async function main() {
  const current = readCurrentVersion();
  const inputRaw = argValue('version') ?? process.env.INPUT_VERSION ?? '';
  const input = inputRaw ? validateVersion(normalizeVersion(inputRaw)) : '';

  let target;
  if (input) {
    target = input;
    if (compareVersions(target, current) < 0) {
      throw new Error(`refusing to downgrade from ${current} to ${target}`);
    }
    console.log(`requested version: ${target}`);
  } else {
    const upstream = await resolveLatestUpstreamVersion();
    target = compareVersions(upstream, current) < 0 ? current : upstream;
    console.log(`latest upstream stable/rc release: ${upstream}`);
    if (compareVersions(upstream, current) < 0) {
      console.log(`upstream (${upstream}) is older than the current version (${current}); keeping ${current}`);
    }
  }

  const released = await releaseExists(target);
  const needsUpdate = target !== current;
  const needsRelease = !released;
  const outputs = {
    version: target,
    tag: `v${target}`,
    current,
    needs_update: String(needsUpdate),
    needs_release: String(needsRelease),
    release_exists: String(released),
  };

  if (process.env.GITHUB_OUTPUT) {
    const { appendFileSync } = await import('node:fs');
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      Object.entries(outputs)
        .map(([key, value]) => `${key}=${value}\n`)
        .join(''),
    );
  }

  console.log(`current: ${current}`);
  console.log(`target: ${target}`);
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
