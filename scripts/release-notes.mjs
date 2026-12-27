#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseProjectVersion, validateDshVersion } from './version-lib.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
function argValue(name) {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
}

const version = argValue('version');
const parsed = version ? parseProjectVersion(version) : null;
if (!parsed) {
  console.error(
    'usage: node scripts/release-notes.mjs --version <项目版本> [--dsh-version <DSH版本>] --digest <sha256:...>',
  );
  process.exit(1);
}
const digest = argValue('digest') ?? '';
const tag = argValue('tag') ?? `v${parsed.version}`;
const dshVersion = validateDshVersion(
  argValue('dsh-version') ?? readFileSync(join(ROOT, 'UPSTREAM_VERSION'), 'utf8'),
);
if (dshVersion !== parsed.dshVersion) {
  console.error(`release-notes: DSH version ${dshVersion} != project base ${parsed.dshVersion}`);
  process.exit(1);
}

const changelog = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8');
const start = changelog.indexOf(`## [${parsed.version}]`);
let section = '';
if (start >= 0) {
  const next = changelog.indexOf('\n## [', start + 1);
  section = (next >= 0 ? changelog.slice(start, next) : changelog.slice(start)).trim();
}
if (!section) {
  section = `## [${parsed.version}]\n\n- 基于 DeepSeek Harness 官方版本 \`dsh-v${dshVersion}\` 发布项目修订版 \`${parsed.version}\`。`;
}

const lines = [
  `# DeepSeek Harness ${tag} · 自托管版`,
  '',
  `- 项目版本：\`${parsed.version}\`；上游 DeepSeek Harness：\`dsh-v${dshVersion}\``,
  `- 镜像（linux/amd64、linux/arm64）：\`ghcr.io/ban-sky/dsh-selfhosted:${parsed.version}\``,
  `- 镜像摘要（多架构索引）：${digest ? `\`${digest}\`` : '见 Actions 构建日志'}`,
  '- 1Panel 应用：`ban-sky/appstore` 中的 `dsh-custom`（应用商店同步工作流会自动更新）',
  '- 登录方式：自托管登录页（用户名 + 密码，安装时配置）',
  '',
  section,
  '',
  '## 发布资产',
  '',
  '- `dsh-selfhosted-<version>.tar.gz`：Docker Compose 文件、`.env` 示例、VERSION、UPSTREAM_VERSION 与 1Panel 应用目录；',
  '- `SHA256SUMS`：发布资产的 SHA-256 校验和。',
  '',
  '## 升级',
  '',
  '```bash',
  `# 在部署目录执行（1Panel 应用请在应用商店中更新）`,
  `DSH_IMAGE_TAG=${parsed.version} docker compose pull`,
  'docker compose up -d',
  '```',
  '',
  '首次访问使用安装时设置的用户名和密码；自签 TLS 证书提示可安全跳过，或在 `data/certs` 中替换证书。',
  '',
].join('\n');

process.stdout.write(lines);
