#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatProjectVersion, parseProjectVersion, validateDshVersion } from './version-lib.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
function argValue(name) {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
}

function usage() {
  console.error(
    'usage: node scripts/bump-version.mjs --dsh <DSH版本> [--project <项目版本>]\n' +
      '  example: node scripts/bump-version.mjs --dsh 0.3.0-rc.5 --project 0.3.0-rc.5-r1\n' +
      '  (omit --project to use the DSH version as the project version)',
  );
  process.exit(1);
}

const dshRaw = argValue('dsh');
if (!dshRaw) usage();
let dshVersion;
try {
  dshVersion = validateDshVersion(dshRaw);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  usage();
}
const projectRaw = argValue('project') ?? dshVersion;
const project = parseProjectVersion(projectRaw);
if (!project || project.dshVersion !== dshVersion) {
  console.error(`invalid project version (${projectRaw}) for DSH ${dshVersion}`);
  usage();
}
const version = project.version;

function todayInShanghai() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function updateFile(relativePath, transform) {
  const file = join(ROOT, relativePath);
  const before = readFileSync(file, 'utf8');
  const after = transform(before);
  if (after !== before) {
    writeFileSync(file, after);
    console.log(`updated ${relativePath}`);
  }
}

// VERSION is the project/image/release version; UPSTREAM_VERSION is the DSH version.
updateFile('VERSION', () => `${version}\n`);
updateFile('UPSTREAM_VERSION', () => `${dshVersion}\n`);

// gateway/package.json
updateFile('gateway/package.json', (content) => {
  const pkg = JSON.parse(content);
  pkg.version = version;
  return `${JSON.stringify(pkg, null, 2)}\n`;
});

// Dockerfile default build argument (DSH upstream version)
updateFile('Dockerfile', (content) =>
  content.replace(/^ARG DSH_VERSION=.*$/m, `ARG DSH_VERSION=${dshVersion}`),
);

// .env.example image tag
updateFile('.env.example', (content) =>
  content.replace(/^DSH_IMAGE_TAG=.*$/m, `DSH_IMAGE_TAG=${version}`),
);

// docker-compose default image tag
updateFile('docker-compose.yml', (content) =>
  content.replace(/\$\{DSH_IMAGE_TAG:-[^}]+\}/g, `\${DSH_IMAGE_TAG:-${version}}`),
);

// README version headers
updateFile('README.md', (content) =>
  content.replace(
    /(当前版本：\*\*)[^*]+(\*\*（基于官方 `dsh-v)[^`]+(`)/,
    `$1${version}$2${dshVersion}$3`,
  ),
);
updateFile('README.en.md', (content) =>
  content.replace(
    /(Current version: \*\*)[^*]+(\*\* \(based on official `dsh-v)[^`]+(`)/,
    `$1${version}$2${dshVersion}$3`,
  ),
);

// CHANGELOG: add an entry only when this version does not have one yet.
updateFile('CHANGELOG.md', (content) => {
  if (content.includes(`## [${version}]`)) return content;
  const date = todayInShanghai();
  const change =
    project.revision > 0
      ? `- 基于 DeepSeek Harness 官方 \`dsh-v${dshVersion}\` 发布项目修订版 \`${version}\`，Docker 镜像、1Panel 应用模板与部署文件同步更新。`
      : `- 自动同步 DeepSeek Harness 官方版本至 \`dsh-v${dshVersion}\`，Docker 镜像、1Panel 应用配置与部署模板同步更新。`;
  const entry = `## [${version}] - ${date}\n\n### Changed\n\n${change}\n\n`;
  const header = '# 更新日志\n\n';
  if (content.startsWith(header)) {
    const index = content.indexOf('## [', header.length);
    if (index >= 0) return `${content.slice(0, index)}${entry}${content.slice(index)}`;
    return `${content.trimEnd()}\n\n${entry}`;
  }
  return `${entry}${content}`;
});

console.log(`versions updated: project ${version}, DSH ${dshVersion}`);
console.log(`next tag: v${version}`);
console.log(`(generated fallback project version for the same DSH base: ${formatProjectVersion(dshVersion, 1)})`);
