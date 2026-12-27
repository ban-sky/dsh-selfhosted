#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeVersion, parseProjectVersion, validateDshVersion } from './version-lib.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function read(relativePath) {
  return readFileSync(join(ROOT, relativePath), 'utf8');
}

const failures = [];
const project = parseProjectVersion(read('VERSION'));
const dshVersion = (() => {
  try {
    return validateDshVersion(read('UPSTREAM_VERSION'));
  } catch (error) {
    failures.push(`UPSTREAM_VERSION is invalid: ${error instanceof Error ? error.message : String(error)}`);
    return '';
  }
})();

if (!project) {
  failures.push(`VERSION is not a valid project version: ${normalizeVersion(read('VERSION'))}`);
}
const version = project?.version ?? normalizeVersion(read('VERSION'));

if (project && project.dshVersion !== dshVersion) {
  failures.push(`VERSION base (${project.dshVersion}) != UPSTREAM_VERSION (${dshVersion})`);
}

const packageVersion = JSON.parse(read('gateway/package.json')).version;
if (packageVersion !== version) {
  failures.push(`gateway/package.json version (${packageVersion}) != VERSION (${version})`);
}

const dockerfileArg = /^ARG DSH_VERSION=(.*)$/m.exec(read('Dockerfile'));
if (!dockerfileArg || dockerfileArg[1].trim() !== dshVersion) {
  failures.push(
    `Dockerfile ARG DSH_VERSION (${dockerfileArg?.[1]?.trim() ?? 'missing'}) != UPSTREAM_VERSION (${dshVersion})`,
  );
}

const envVersion = /^DSH_IMAGE_TAG=(.*)$/m.exec(read('.env.example'));
if (!envVersion || envVersion[1].trim() !== version) {
  failures.push(`.env.example DSH_IMAGE_TAG (${envVersion?.[1]?.trim() ?? 'missing'}) != VERSION (${version})`);
}

const composeTag = /\$\{DSH_IMAGE_TAG:-([^}]+)\}/.exec(read('docker-compose.yml'));
if (!composeTag || composeTag[1].trim() !== version) {
  failures.push(
    `docker-compose.yml default image tag (${composeTag?.[1]?.trim() ?? 'missing'}) != VERSION (${version})`,
  );
}

if (!read('CHANGELOG.md').includes(`## [${version}]`)) {
  failures.push(`CHANGELOG.md has no entry for ${version}`);
}

for (const [file, pattern] of [
  ['README.md', /当前版本：\*\*([^*]+)\*\*（基于官方 `dsh-v([^`]+)`/],
  ['README.en.md', /Current version: \*\*([^*]+)\*\* \(based on official `dsh-v([^`]+)`/],
]) {
  const match = pattern.exec(read(file));
  if (!match) {
    failures.push(`${file} has no current-version line`);
  } else if (match[1] !== version || match[2] !== dshVersion) {
    failures.push(
      `${file} current version (${match[1]} / ${match[2]}) != ${version} / ${dshVersion}`,
    );
  }
}

const expectedTag = process.env.EXPECTED_TAG || '';
if (expectedTag && expectedTag !== `v${version}`) {
  failures.push(`tag (${expectedTag}) != v${version}`);
}

const templateCompose = read('1panel/dsh-custom/version/docker-compose.yml');
if (!templateCompose.includes('__DSH_IMAGE_TAG__')) {
  failures.push('1panel template is missing the __DSH_IMAGE_TAG__ placeholder');
}
for (const templateReadme of ['1panel/dsh-custom/README.md', '1panel/dsh-custom/README_en.md']) {
  const text = read(templateReadme);
  if (!text.includes('__PROJECT_VERSION__') || !text.includes('__DSH_VERSION__')) {
    failures.push(`${templateReadme} is missing version placeholders`);
  }
}

if (failures.length > 0) {
  console.error('version verification failed:');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log(`version verification passed: ${version} (DSH ${dshVersion})`);
