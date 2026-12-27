#!/usr/bin/env node
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseProjectVersion, validateDshVersion } from './version-lib.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
function argValue(name) {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
}

const projectVersion = (argValue('version') ?? process.env.VERSION ?? '').trim();
const dshVersion = (argValue('dsh-version') ?? process.env.UPSTREAM_VERSION ?? '').trim();
const project = parseProjectVersion(projectVersion);
let normalizedDsh = '';
try {
  normalizedDsh = validateDshVersion(dshVersion);
} catch {
  normalizedDsh = '';
}
if (!project || project.version !== projectVersion || project.dshVersion !== normalizedDsh) {
  console.error(
    'usage: node scripts/render-1panel.mjs --out <dir> --version <项目版本> --dsh-version <DSH版本>\n' +
      '  example: --version 0.3.0-rc.5-r1 --dsh-version 0.3.0-rc.5',
  );
  process.exit(1);
}

const outRoot = argValue('out') ?? join(ROOT, 'dist', '1panel');
const source = join(ROOT, '1panel', 'dsh-custom');
const target = join(outRoot, 'dsh-custom');

function renderPlaceholders(text, imageVersion) {
  return text
    .replaceAll('__PROJECT_VERSION__', projectVersion)
    .replaceAll('__DSH_VERSION__', normalizedDsh)
    .replaceAll('__DSH_IMAGE_TAG__', imageVersion);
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
  copyRendered(file, target, projectVersion);
}

// 1Panel app stores each release in a directory named after its version
// (for example 0.3.0-rc.5-r1/) and keeps a latest/ alias for convenience.
const versionDir = join(target, projectVersion);
mkdirSync(versionDir, { recursive: true });
copyRendered('version/data.yml', versionDir, projectVersion);
writeCompose(versionDir, projectVersion);

const latestDir = join(target, 'latest');
mkdirSync(latestDir, { recursive: true });
copyRendered('version/data.yml', latestDir, projectVersion);
writeCompose(latestDir, 'latest');

console.log(`rendered 1Panel app ${projectVersion} (DSH ${normalizedDsh}) to ${target}`);
