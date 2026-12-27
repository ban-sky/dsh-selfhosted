#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function read(relativePath) {
  return readFileSync(join(ROOT, relativePath), 'utf8');
}

function normalize(value) {
  return String(value ?? '').trim().replace(/^dsh-v/i, '').replace(/^v/i, '');
}

const version = normalize(read('VERSION'));
const failures = [];

if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
  failures.push(`VERSION is not a valid version: ${version}`);
}

const packageVersion = JSON.parse(read('gateway/package.json')).version;
if (packageVersion !== version) {
  failures.push(`gateway/package.json version (${packageVersion}) != VERSION (${version})`);
}

const dockerfileArg = /^ARG DSH_VERSION=(.*)$/m.exec(read('Dockerfile'));
if (!dockerfileArg || dockerfileArg[1].trim() !== version) {
  failures.push(`Dockerfile ARG DSH_VERSION (${dockerfileArg?.[1]?.trim() ?? 'missing'}) != VERSION (${version})`);
}

const envVersion = /^DSH_VERSION=(.*)$/m.exec(read('.env.example'));
if (!envVersion || envVersion[1].trim() !== version) {
  failures.push(`.env.example DSH_VERSION (${envVersion?.[1]?.trim() ?? 'missing'}) != VERSION (${version})`);
}

if (!read('CHANGELOG.md').includes(`## [${version}]`)) {
  failures.push(`CHANGELOG.md has no entry for ${version}`);
}

for (const [file, pattern] of [
  ['README.md', /当前版本：\*\*([^*]+)\*\*（对应官方 `dsh-v([^`]+)`）/],
  ['README.en.md', /Current version: \*\*([^*]+)\*\* \(corresponds to official `dsh-v([^`]+)`\)/],
]) {
  const match = pattern.exec(read(file));
  if (!match) {
    failures.push(`${file} has no current-version line`);
  } else if (match[1] !== version || match[2] !== version) {
    failures.push(`${file} current version (${match[1]} / ${match[2]}) != VERSION (${version})`);
  }
}

const expectedTag = process.env.EXPECTED_TAG || '';
if (expectedTag && expectedTag !== `v${version}`) {
  failures.push(`tag (${expectedTag}) != v${version}`);
}

if (!read('1panel/dsh-custom/version/docker-compose.yml').includes('__DSH_VERSION__')) {
  failures.push('1panel template is missing the __DSH_VERSION__ placeholder');
}

if (failures.length > 0) {
  console.error('version verification failed:');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log(`version verification passed: ${version}`);
