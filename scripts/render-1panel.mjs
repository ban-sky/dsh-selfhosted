#!/usr/bin/env node
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
function argValue(name) {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
}

const version = (argValue('version') ?? process.env.VERSION ?? '').trim();
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error('usage: node scripts/render-1panel.mjs --out <dir> --version <X.Y.Z[-pre.N]>');
  process.exit(1);
}

const outRoot = argValue('out') ?? join(ROOT, 'dist', '1panel');
const source = join(ROOT, '1panel', 'dsh-custom');
const target = join(outRoot, 'dsh-custom');

function renderPlaceholders(text, imageVersion) {
  return text.replaceAll('__DSH_VERSION__', imageVersion);
}

function copyRendered(name, destinationDir, imageVersion) {
  const fileName = basename(name);
  const sourceFile = join(source, name);
  const destinationFile = join(destinationDir, fileName);
  if (/\.(md|yml|yaml|txt)$/.test(fileName)) {
    writeFileSync(
      destinationFile,
      renderPlaceholders(readFileSync(sourceFile, 'utf8'), imageVersion),
    );
  } else {
    copyFileSync(sourceFile, destinationFile);
  }
}

function writeCompose(destinationDir, imageTag) {
  const compose = renderPlaceholders(
    readFileSync(join(source, 'version', 'docker-compose.yml'), 'utf8'),
    imageTag,
  );
  writeFileSync(join(destinationDir, 'docker-compose.yml'), compose);
}

mkdirSync(target, { recursive: true });
for (const file of ['data.yml', 'README.md', 'README_en.md', 'logo.png']) {
  copyRendered(file, target, version);
}

// 1Panel app stores each release in a directory named after its version
// (for example 0.3.0-rc.5/) and keeps a latest/ alias for convenience.
const versionDir = join(target, version);
mkdirSync(versionDir, { recursive: true });
copyRendered('version/data.yml', versionDir, version);
writeCompose(versionDir, version);

const latestDir = join(target, 'latest');
mkdirSync(latestDir, { recursive: true });
copyRendered('version/data.yml', latestDir, version);
writeCompose(latestDir, 'latest');

console.log(`rendered 1Panel app ${version} to ${target}`);
