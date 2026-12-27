# dsh-selfhosted

中文 | [English](README.en.md)

自托管版 **DeepSeek Harness**：跟随 1Panel 官方应用所用的 DSH 版本，自带独立的 HTTPS 登录网关，提供 Docker Compose 与 1Panel 应用。

当前版本：**0.3.0-rc.5-r1**（基于官方 `dsh-v0.3.0-rc.5`；项目修订号 `r1`）

## 为什么有这个项目

DeepSeek Harness 官方已提供 1Panel 应用与 Docker 镜像，但其登录方式只是 Caddy 的 HTTP Basic Auth 弹窗，交互简陋，也不适合直接暴露到公网。本项目在官方版本前增加一个 Node.js 登录网关：

- 现代化登录页（中文 / English，移动端适配，支持密码显示切换、错误提示与退出确认页）；
- 密码使用 scrypt 哈希与常量时间比较，不保存明文；
- 会话 Cookie 名为 `__Host-dsh_session`，设置 `HttpOnly`、`Secure`、`SameSite=Lax`，默认 7 天过期，可退出；
- 同一来源连续 5 次登录失败锁定 5 分钟；
- 校验 `Host`、`Origin`、`Referer`，反向代理时剥离客户端 Cookie 与代理相关请求头；
- DSH 只监听容器内 `127.0.0.1:3080`，启动令牌仅由网关用于换取会话，日志中自动脱敏；
- 自动生成自签证书，也支持挂载自己的证书。

与官方 1Panel 应用的区别：

| 项目 | 官方 `deepseek-harness` | 本项目 `dsh-custom` |
| --- | --- | --- |
| 镜像 | `1panel/deepseek-harness` | `ghcr.io/ban-sky/dsh-selfhosted` |
| 对外端口 | 8443 经 Caddy 暴露 | 8443 经内置网关暴露 |
| 登录 | HTTP Basic Auth 弹窗 | 独立登录页 + 安全会话 Cookie |
| 1Panel 应用 key | `deepseek-harness` | `dsh-custom`（可与官方版共存） |

## 快速开始（Docker Compose）

要求：Docker 24+、Docker Compose v2，宿主机有可用端口（默认 `10443`）。

```bash
git clone https://github.com/ban-sky/dsh-selfhosted.git
cd dsh-selfhosted
cp .env.example .env
# 编辑 .env：设置 HTTPS_ACCESS_HOST、DSH_AUTH_USERNAME、DSH_AUTH_PASSWORD（至少 12 位）
docker compose pull
docker compose up -d
```

然后访问 `https://<HTTPS_ACCESS_HOST>:<DSH_HOST_PORT>`，使用 `.env` 中设置的用户名和密码登录。首次使用自签证书，浏览器会提示不受信任；仅限内网时可继续访问，公网环境请换用可信证书。

也可以不克隆仓库，只下载 Release 中的 `dsh-selfhosted-<版本>.tar.gz` 并解压使用。

### 环境变量

| 变量 | 必填 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `HTTPS_ACCESS_HOST` | 是 | — | 浏览器访问用主机名或 IPv4，不含 `https://` 和端口 |
| `DSH_AUTH_USERNAME` | 是 | `admin` | 登录用户名（字母、数字、`.`、`_`、`-`，1–64 位） |
| `DSH_AUTH_PASSWORD` | 是 | — | 登录密码，至少 12 位 |
| `DSH_HOST_PORT` | 否 | `10443` | 宿主机 HTTPS 端口映射 |
| `DSH_IMAGE_TAG` | 否 | 当前项目版本 | 镜像标签（项目版本，默认与 `VERSION` 一致） |
| `DSH_PUBLIC_URL` | 否 | `https://$HTTPS_ACCESS_HOST:$DSH_HOST_PORT` | 浏览器最终访问的 URL |
| `DSH_TLS_CERT` / `DSH_TLS_KEY` | 否 | — | 自定义证书与私钥的容器内路径，需同时设置 |
| `DSH_SESSION_TTL_HOURS` | 否 | `168` | 会话有效期（1–720 小时） |
| `DSH_LOGIN_MAX_FAILURES` | 否 | `5` | 失败窗口内允许的登录失败次数（1–100） |
| `DSH_GATEWAY_PORT` | 否 | `8443` | 容器内 HTTPS 端口 |
| `DSH_GATEWAY_LOG_LEVEL` | 否 | `info` | 网关日志级别 |

说明：使用非默认容器端口时，请同时设置 `DSH_PUBLIC_URL`（或 `DSH_GATEWAY_PORT`），且 `DSH_PUBLIC_URL` 应与浏览器实际地址一致；`HTTPS_ACCESS_HOST` 仍只填主机名或 IPv4。

### 数据目录

- `./data/dsh`：DeepSeek Harness 数据（`DSH_HOME`）
- `./data/workspace`：智能体工作区
- `./data/certs`：自动生成的 `gateway.crt` / `gateway.key`（启动时检查，访问地址变化或证书剩余有效期不足 24 小时会重新生成）

### 使用自定义 TLS 证书

在 `docker-compose.yml` 的 `environment` 中增加（路径为容器内路径，并通过 `volumes` 挂载）：

```yaml
      DSH_TLS_CERT: /data/certs/fullchain.pem
      DSH_TLS_KEY: /data/certs/privkey.pem
```

公网部署建议将 `DSH_PUBLIC_URL` 与证书域名保持一致，并在前面再放一层反向代理（可选）。

## 1Panel 安装

1. 登录 1Panel，打开「应用商店」。
2. 安装或添加本地应用商店 [`ban-sky/appstore`](https://github.com/ban-sky/appstore)；按该仓库 README 将 `apps/` 复制到 1Panel 的本地应用目录。
3. 在商店中搜索「DeepSeek Harness（DSH）自托管版」并安装：
   - HTTPS 端口：默认 `10443`
   - 访问地址：浏览器实际使用的 IPv4 或主机名
   - Web 用户名 / 密码：密码至少 12 位

应用 key 为 `dsh-custom`，与官方商店的 `deepseek-harness` 不冲突，可同时安装。镜像与 `ban-sky/appstore` 中的 `apps/dsh-custom` 会通过 `appstore` 仓库的同步工作流自动更新。

## 构建、发布与自动更新

- **版本号**：项目版本与 DeepSeek Harness 官方版本对应。首个版本直接使用上游版本（例如 `0.3.0-rc.5`），之后使用 `<上游版本>-r<修订号>`（例如 `0.3.0-rc.5-r1`）；上游版本单独记录在 `UPSTREAM_VERSION`。项目标签为 `v<项目版本>`，镜像标签使用项目版本。
- **CI**（`.github/workflows/ci.yml`）：运行网关单元/集成测试、版本一致性校验、模板渲染、Shell 语法检查与 Compose 配置校验。
- **发布**（`.github/workflows/release.yml`）：在 `v*` 标签推送时运行，也可手动指定标签或由同步工作流调用：
  1. 校验版本文件与标签一致并运行测试；
  2. 构建并推送 `ghcr.io/ban-sky/dsh-selfhosted:<版本>` 与 `:latest`（`linux/amd64`、`linux/arm64`）；
  3. 尝试将 GHCR 包设为公开，并验证匿名可拉取；
  4. 用真实镜像运行登录冒烟测试；
  5. 生成 `dsh-selfhosted-<版本>.tar.gz`、`SHA256SUMS` 与 Release。
- **每日同步官方版本**（`.github/workflows/sync-official.yml`）：每天北京时间 03:23 检查 `1Panel-dev/appstore` 的 `apps/deepseek-harness` 版本目录，跟随 1Panel 官方应用所提供的 DSH 版本（并要求该版本已发布到 npm），自动更新 `VERSION`、`UPSTREAM_VERSION` 等版本文件与 `CHANGELOG`、提交到主分支、打标签并调用发布工作流。若目标版本标签已被占用会自动递增 `-rN`；支持手动指定项目版本或 DSH 版本，且拒绝降级。
- **自动补发布**（`.github/workflows/release-current.yml`）：主分支的 `VERSION` 被更新但对应标签尚不存在，或对应版本的 Release 缺失 / 资产不完整时，自动补齐并调用发布工作流；也可以手动触发。
- 首次使用某个版本号时，如果 Release 已存在但资产不完整（例如上一次构建失败），同步工作流会重新发布。`v0.4.0-rc.1` 作为可选标签保留，不参与默认跟进。

发布资产：

- `dsh-selfhosted-<版本>.tar.gz`：Compose 文件、`.env.example`、VERSION、UPSTREAM_VERSION、LICENSE、README 与渲染后的 1Panel 应用目录；
- `SHA256SUMS`：上述压缩包的 SHA-256 校验和。

## 本地开发与测试

需要 Node.js 24（与镜像内运行时一致）。

```bash
# 网关测试（无需安装依赖）
(cd gateway && npm test)

# 版本一致性检查与版本脚本测试
node scripts/verify-version.mjs
node --test scripts/version-lib.test.mjs

# 渲染 1Panel 应用模板
node scripts/render-1panel.mjs --out dist/1panel --version "$(cat VERSION)" --dsh-version "$(cat UPSTREAM_VERSION)"

# 升级版本（维护者）
node scripts/bump-version.mjs --dsh 0.3.0-rc.5 --project 0.3.0-rc.5-r1

# 检查 1Panel 官方应用版本 / 指定项目版本
node scripts/check-upstream.mjs
node scripts/check-upstream.mjs --version 0.3.0-rc.5-r2

# 用已发布的镜像做登录冒烟测试（需要 Docker 与 Docker Compose v2）
bash scripts/smoke-test.sh
```

## 安全说明

- 应用容器默认以 `node` 用户运行，根文件系统只读，启用 `no-new-privileges`，仅 `/tmp` 可写；
- DSH 进程只绑定容器内回环地址，外部流量只能经过网关；
- 网关自动生成 2048 位 RSA 自签证书（未配置自定义证书时）；
- 登录会话令牌为 32 字节随机值，服务端只保存其 SHA-256，重启后会话失效；
- 请务必修改示例密码，不要把默认密码暴露到公网；如发现安全问题请通过 GitHub Security Advisory 私下报告。

## 许可证

[MIT](LICENSE)
