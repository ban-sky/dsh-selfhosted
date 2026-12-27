#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const raw = process.argv[2] ?? '';
const version = raw.trim().replace(/^dsh-v/i, '').replace(/^v/i, '');

if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error('usage: node scripts/bump-version.mjs <X.Y.Z[-pre.N]>');
  process.exit(1);
}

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

// VERSION
updateFile('VERSION', () => `${version}\n`);

// gateway/package.json
updateFile('gateway/package.json', (content) => {
  const pkg = JSON.parse(content);
  pkg.version = version;
  return `${JSON.stringify(pkg, null, 2)}\n`;
});

// Dockerfile default build argument
updateFile('Dockerfile', (content) =>
  content.replace(/^ARG DSH_VERSION=.*$/m, `ARG DSH_VERSION=${version}`),
);

// .env.example
updateFile('.env.example', (content) =>
  content.replace(/^DSH_VERSION=.*$/m, `DSH_VERSION=${version}`),
);

// README version headers
updateFile('README.md', (content) =>
  content.replace(
    /(当前版本：\*\*)[^*]+(\*\*（对应官方 `dsh-v)[^`]+(`）)/,
    `$1${version}$2${version}$3`,
  ),
);
updateFile('README.en.md', (content) =>
  content.replace(
    /(Current version: \*\*)[^*]+(\*\* \(corresponds to official `dsh-v)[^`]+(`\))/,
    `$1${version}$2${version}$3`,
  ),
);

// CHANGELOG: add an entry only when this version does not have one yet.
updateFile('CHANGELOG.md', (content) => {
  if (content.includes(`## [${version}]`)) return content;
  const date = todayInShanghai();
  const entry =
    `## [${version}] - ${date}\n\n` +
    '### Changed\n\n' +
    `- 自动同步 DeepSeek Harness 官方版本至 \`dsh-v${version}\`，Docker 镜像与 1Panel 应用配置同步更新。\n\n`;
  const header = '# 更新日志\n\n';
  if (content.startsWith(header)) {
    const index = content.indexOf('## [', header.length);
    if (index >= 0) return `${content.slice(0, index)}${entry}${content.slice(index)}`;
    return `${content.trimEnd()}\n\n${entry}`;
  }
  return `${entry}${content}`;
});
