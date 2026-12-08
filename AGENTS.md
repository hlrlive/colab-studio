# Colab Studio 智能体协作指南 (AGENTS.md)

> 本文档为 AI Coding Agent 与开发者提供统一的构建、双轨部署、容器权限/Keyring 防御及内置浏览器验收规范。

---

## 1. 核心架构速览

- **后端**：Go Web 服务 + 本地 MCP 服务（`/mcp`），复用官方 `google-colab-cli`（通过 `uv` 管理）与原生 OpenSSH。
- **容器运行时**：非 root 用户 `colab-studio` 运行，持久化目录挂载至 `/home/colab-studio`。
- **环境隔离**：
  - 开发环境：`env/.envdev`（默认端口 `4781`，容器 `colab-studio-dev`）
  - 正式环境：`env/.envprod`（默认端口 `4780`，容器 `colab-studio`）
  - 两份文件均被 `.gitignore` 忽略，**严禁提交至 Git**；仓库内仅保留 `env/.envdev.example` 与 `env/.envprod.example`。

---

## 2. 双轨制部署管线（Dual-Track Deployment Pipeline）

统一通过 [`scripts/deploy-remote.ps1`](file:///e:/WorkProject/Go/colab-studio/scripts/deploy-remote.ps1) 执行：

| 维度 | 开发环境 (`-Mode Dev`) | 正式环境 (`-Mode Official`) |
| :--- | :--- | :--- |
| **容器名** | `colab-studio-dev` | `colab-studio` |
| **默认端口** | `4781:4780` | `4780:4780` |
| **数据目录** | `/var/docker/colab-studio-dev-data` | `/var/docker/colab-studio-data` |
| **同步/构建策略** | `Auto`（干净走 `GitArchive`，有修改走 `Direct` tar 流 + BuildKit） | `Direct`（本地直推 BuildKit）或 `Ghcr`（拉取官方镜像） |
| **容灾保障** | 独立卷与端口，零影响正式环境 | FSM 状态机：旧镜像快照 `:previous` + 探活失败自动回滚 |

### 常用命令

```powershell
# 1. 开发环境快速构建与部署（自动感知脏工作区）
powershell -ExecutionPolicy Bypass -File scripts/deploy-remote.ps1 -Mode Dev

# 2. 正式环境极速直推发布（本地代码直推远端 BuildKit 构建 + 自动回滚保护）
powershell -ExecutionPolicy Bypass -File scripts/deploy-remote.ps1 -Mode Official -Source Direct

# 3. 正式环境拉取 GHCR 官方镜像发布
powershell -ExecutionPolicy Bypass -File scripts/deploy-remote.ps1 -Mode Official -Source Ghcr

# 4. 正式环境秒级回滚至上一稳定版本
powershell -ExecutionPolicy Bypass -File scripts/deploy-remote.ps1 -Mode Official -Rollback

# 5. 远程只读巡检 / 执行诊断命令
powershell -ExecutionPolicy Bypass -File scripts/deploy-remote.ps1 -Mode Official -CheckOnly
powershell -ExecutionPolicy Bypass -File scripts/deploy-remote.ps1 -Mode Official -RemoteExec "docker logs --tail 50 colab-studio"
```

---

## 3. 容器运行时防御规范

1. **挂载卷 UID 权限对齐**：部署脚本在启动容器前自动探测镜像 `UID:GID`，对宿主机 `DOCKER_DATA_DIR` 执行 `chown -R <uid>:<gid>`，彻底杜绝 `mkdir /home/colab-studio/.ssh: permission denied`。
2. **无头容器 Keyring 后端**：Linux Docker 容器无桌面 Secret Service，必须通过 `COLAB_STUDIO_KEYRING_BACKEND=file`（或镜像内置加密文件后端）避免 `no usable keyring backend`。
3. **换行符防御**：`.gitattributes` 强制 `*.sh` / `Dockerfile` / `*.go` 使用 `LF`。

---

## 4. 内置浏览器自动化验收规范 (Chrome DevTools MCP)

每次部署完成后，Agent 应使用 `chrome-devtools-mcp` 执行自动验收：

1. **打开目标地址**：
   - 开发环境：`WEB_BASE_URL`（如 `http://127.0.0.1:4781/`）
   - 正式环境：`WEB_BASE_URL`（如 `http://127.0.0.1:4780/`）
2. **Guided Setup 自检核验**：
   - `uv: ✓`、`ssh: ✓` 正常显示；
   - `google-colab-cli` 已安装且显示版本号；
   - `Ed25519 SSH 密钥` 正常存在，无 `permission denied` 告警；
   - `系统钥匙串 Keyring` 无 `no usable keyring backend` 报错。
3. **质量红线**：
   - `list_console_messages` 不得存在未捕获的 `error` / `pageerror`；
   - `list_network_requests` 不得存在核心接口 `5xx` 错误；
   - 点击「重新检测」与「添加新 Google 账号」流程响应正常。

---

## 5. 凭据安全红线

- **严禁**将真实 SSH 私钥、Keyring Passphrase、Google OAuth Token 或 `env/.envdev`、`env/.envprod` 写入文档或提交至 Git。
- 文档与示例统一使用占位符（如 `your_secure_passphrase_here`、`127.0.0.1`）。
