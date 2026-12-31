# 更新日志

本项目版本与 DeepSeek Harness 官方版本对应：首个版本直接使用上游版本（例如 `0.3.0-rc.5`），后续项目修订追加 `-r<修订号>`（例如 `0.3.0-rc.5-r1`）。上游 DSH 版本记录在 `UPSTREAM_VERSION`。日期均为 Asia/Shanghai 时区。

## [0.4.0-rc.2] - 2026-12-31

### Changed

- 自动同步 DeepSeek Harness 官方版本至 `dsh-v0.4.0-rc.2`，Docker 镜像、1Panel 应用配置与部署模板同步更新。

## [0.4.0-rc.1-r1] - 2026-12-29

### Changed

- 基于 DeepSeek Harness 官方 `dsh-v0.4.0-rc.1` 发布项目修订版 `0.4.0-rc.1-r1`，Docker 镜像、1Panel 应用模板与部署文件同步更新。

## [0.3.0-rc.5-r1] - 2026-12-28

### Changed

- 默认基线回到 1Panel 官方 `deepseek-harness` 应用当前版本 `0.3.0-rc.5`；版本文件拆分为 `VERSION`（项目/镜像版本）与 `UPSTREAM_VERSION`（DSH 上游版本），镜像标签使用项目版本。
- 每日同步改为跟随 `1Panel-dev/appstore` 的 `apps/deepseek-harness` 版本目录，并校验对应 DSH 版本已发布到 npm；不再直接跟随 DSH GitHub 最新标签。
- 1Panel 应用模板对齐官方结构：根 `data.yml` 与版本 `data.yml` 补充 11 种语言的名称/描述/表单标签，compose 对齐官方格式，README 补充访问、证书和数据目录说明；保留独立应用 key `dsh-custom` 与内置登录网关。
- Docker/Compose/README 文档改用 `DSH_IMAGE_TAG` 表示镜像标签，`DSH_VERSION` 仅表示镜像内 DSH 上游版本；`bump-version.mjs` 支持 `--dsh` 与 `--project`。

### Fixed

- 包含此前“通过 IP 直接访问时登录表单返回 403 Forbidden”的修复（登录页 `Referrer-Policy: same-origin`）。
- 自动同步在目标项目标签已被占用时自动递增 `-rN`，避免复用或移动已有标签；同步工作流同时提交 `UPSTREAM_VERSION` 与 `docker-compose.yml`。

## [0.4.0-rc.1] - 2026-12-27

### Changed

- 自动同步 DeepSeek Harness 官方版本至 `dsh-v0.4.0-rc.1`，Docker 镜像与 1Panel 应用配置同步更新。

### Fixed

- 修复通过 IP 直接访问时登录表单被误判为跨站请求、返回 403 `Forbidden` 的问题：登录页响应的 `Referrer-Policy` 由 `no-referrer` 改为 `same-origin`，避免 Chromium 在表单 POST 中发送 `Origin: null`；`Origin: null` 仍会被网关拒绝。
- 网关测试新增 `Referrer-Policy` 与 `Origin: null` 的回归断言。

## [0.3.0-rc.5] - 2026-12-27

### Added

- 初始发布：基于 DeepSeek Harness 官方 `dsh-v0.3.0-rc.5` 构建的自托管镜像，支持 `linux/amd64` 与 `linux/arm64`。
- 内置 HTTPS 登录网关：独立登录页（中文/英文、响应式、密码显示切换）、用户名 + 密码认证、scrypt 密码哈希与常量时间比较、登录失败锁定、会话 Cookie（`__Host-dsh_session`，HttpOnly / Secure / SameSite=Lax）、退出确认页。
- 网关与 DSH 内部认证衔接：自动捕获并脱敏 DSH 启动令牌，为每个浏览器 Host 换取 DSH 会话；校验 Host / Origin / Referer，反代时移除客户端 Cookie 与代理头。
- Docker Compose 部署文件与 `.env.example`；容器以非 root 用户 `node` 运行，文件系统只读、禁用提权、仅 `/tmp` 可写，健康检查 `GET /healthz`。
- 1Panel 应用模板 `dsh-custom`（应用 key 独立于官方 `deepseek-harness`）与 1Panel 商店同步脚本。
- 自动化：CI、发布工作流（多架构镜像、GHCR 公开校验、镜像冒烟测试、Release 资产与 SHA-256 校验和）、主分支版本未打标签时的自动补发布，以及每日检查官方稳定版 / RC 版本的同步工作流。
