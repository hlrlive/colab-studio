# Colab Studio 快速构建、双轨部署与内置浏览器验收可行性调研与架构方案

> 参考基准：`E:\WorkProject\CSharp\PrivateProject\Web\WebToolForLinux`（`AGENTS.md`、`docs/production-deployment-pipeline-and-fsm-rollout-plan.md`、`env/.envdev` & `env/.envprod`）  
> 目标项目：`colab-studio`（Go 后端 + Web 控制台 + `google-colab-cli` + OpenSSH + 多账号 Keyring 保险库）

---

## 一、 背景与核心诉求

在 `colab-studio` 的容器化开发与真实环境验收中，传统“本地改代码 → Git Push → GitHub Actions 构建镜像 → 远程 `docker pull` → 手动重启容器 → 人工点页面”的链路存在明显痛点：

1. **反馈周期过长**：云端 CI 构建与公网拉取 `ghcr.io` 镜像动辄数分钟，且易受网络抖动影响。
2. **容器运行时环境坑点频发（已实测暴露）**：
   - **挂载卷 UID 权限冲突**：宿主机 `/var/docker/colab-studio-data` 默认属主为 `root:root`，挂载到 `/home/colab-studio` 后导致非 root 容器进程报 `mkdir /home/colab-studio/.ssh: permission denied`，进而阻塞 SSH 密钥生成与 `uv` 安装 CLI。
   - **无头容器 Keyring 缺失**：Linux 容器无桌面 D-Bus / GNOME Keyring 服务，添加 Google 账号时触发 `no usable keyring backend`。
3. **缺乏安全回滚与前置门禁**：直接 `docker rm -f && docker run` 若新版本启动崩溃，会导致服务直接不可用。
4. **验收依赖人工**：每次发版需手动打开浏览器检查自检项、控制台报错与交互流程，缺乏可复用的自动化验收标准。

因此，借鉴 `WebToolForLinux` 的成熟实践，为 `colab-studio` 设计一套**双轨制快速构建部署管线（Dev / Official）+ 内置浏览器（Chrome DevTools MCP）自动化验收闭环**。

---

## 二、 头脑风暴：可行性、逻辑、性能与欠缺点分析

### 1. 双轨制部署架构（Dev vs Official）

| 维度 | 方案 A：极速开发管线 (`-Mode Dev`) | 方案 B：正式发布管线 (`-Mode Official`) |
| :--- | :--- | :--- |
| **目标定位** | 日常开发、联调、Bug 修复、敏捷验收 | 正式环境交付、缺陷热修复、版本发布 |
| **容器实例** | `colab-studio-dev` | `colab-studio` |
| **访问端口** | 独立开发端口（如 `4781:4780`） | 正式端口（如 `4780:4780`） |
| **数据卷** | 独立隔离卷 `/var/docker/colab-studio-dev-data` | 正式持久化卷 `/var/docker/colab-studio-data` |
| **构建方式** | ① 本地 Go 交叉编译直推二进制（**~5~10s**）<br>② 远程 BuildKit 增量构建（**~25~40s**） | ① 现场极速直推 BuildKit 构建（`-Source Direct`，**~30~45s**）<br>② GitHub Actions 官方镜像（`-Source Ghcr`，**~3~8m**） |
| **停机时间** | 仅重启 `colab-studio-dev`（正式环境零影响） | **原子切换 < 1.5s**（构建期零停机 + 失败自动回滚） |
| **环境配置** | `env/.envdev`（`.gitignore` 忽略） | `env/.envprod`（`.gitignore` 忽略） |

### 2. 逻辑、性能与现有欠缺点剖析

| 维度 | 潜在欠缺 / 风险点 | 根因分析 | 针对性优化方案 |
| :--- | :--- | :--- | :--- |
| **构建性能** | 每次全量 `docker build` 重复下载 Go 模块和 Python `uv` / `google-colab-cli` | 未利用 BuildKit Cache Mount，且 Go 业务代码与静态工具链（`uv`/`ssh`）耦合在同一层 | 1. Dockerfile 分层：将 `uv`、`openssh-client`、`google-colab-cli` 固化在基础运行时层；<br>2. Go 编译层启用 `--mount=type=cache,target=/go/pkg/mod` 与 `/root/.cache/go-build`；<br>3. 开发态支持 **Go 交叉编译直推二进制（`CGO_ENABLED=0 GOOS=linux GOARCH=amd64`）** + 原子 Inode 替换，耗时压至 **5~10 秒**。 |
| **目录权限逻辑** | Bind Mount 宿主机目录属主为 `root`，导致容器内 `colab-studio` 用户无写权限 | 容器以非 root 运行，未在部署管线或入口脚本中做权限对齐 | **双重保障**：<br>1. 部署管线在启动前自动探测镜像 `UID:GID` 并对宿主机数据目录执行 `chown`；<br>2. 镜像提供轻量 `entrypoint.sh`（或改用命名卷）在启动前校验 `/home/colab-studio` 可写性并给出明确自检提示。 |
| **无头 Keyring 逻辑** | 容器内报错 `no usable keyring backend`，无法保存 Google OAuth 凭据 | Linux 容器无 D-Bus / Secret Service 守护进程 | 引入 **Keyring 后端适配器**：优先探测系统 Keyring，无桌面环境自动降级/切换为 **加密文件后端（File Backend，如 `99designs/keyring` 的 `file` 后端或 `keyrings.alt`）**，主密钥通过环境变量或持久化密钥文件注入。 |
| **可用性与回滚** | 先删旧容器再起新容器，失败即服务中断 | 缺少前置镜像校验、快照备份与探活回滚状态机 | 部署前先将当前镜像打标为 `colab-studio:previous`；新镜像构建就绪后再瞬时切换；持续探活 `/health`，超时或 Crash 自动拉起 `previous` 镜像。 |
| **静态前端效率** | 仅修改前端页面却触发 Go 重新编译和容器重启 | 若前端通过 `go:embed` 打入二进制则必须重编；若支持外部静态目录覆盖则可秒级热更 | 开发态支持通过环境变量（如 `COLAB_STUDIO_STATIC_DIR`）加载外部前端目录，实现 **3~5 秒前端热更**（零容器重启）。 |
| **跨平台与安全** | Windows 推送脚本携带 CRLF 导致 Linux Shell 报错；`.env` 凭据误提交 Git | Windows/Linux 换行符差异；缺少提交门禁 | 1. `.gitattributes` 强制 `*.sh text eol=lf`；<br>2. 复用 `security-gate.cjs` 作为 Git `pre-commit` 与部署前门禁。 |

---

## 三、 设计模式优化方案

为避免部署脚本演变成难以维护的面条式 Shell/PowerShell，建议采用 **策略模式 + 有限状态机（FSM）+ 适配器模式** 三层解耦架构：

### 1. 策略模式（Deployment & Sync Strategy）

将“源码同步”与“镜像/产物交付”抽象为可插拔策略，按变更粒度自动或显式选择最优路径：

```mermaid
classDiagram
    class IDeployStrategy {
        <<interface>>
        +PrepareArtifact(ctx)
        +ValidateArtifact(ctx)
        +GetStrategyName()
    }
    class CrossCompileBinaryStrategy {
        +PrepareArtifact() Local Go cross-compile & atomic swap
        +ValidateArtifact() Verify ELF & SHA256
    }
    class DirectBuildKitStrategy {
        +PrepareArtifact() Stream tar over SSH & BuildKit build
        +ValidateArtifact() Inspect image & entrypoint
    }
    class CloudGhcrStrategy {
        +PrepareArtifact() Pull ghcr.io tagged image
        +ValidateArtifact() Verify image digest
    }
    class FrontendHotSyncStrategy {
        +PrepareArtifact() Tar static assets & sync to container
        +ValidateArtifact() Verify asset hash
    }

    IDeployStrategy <|-- CrossCompileBinaryStrategy
    IDeployStrategy <|-- DirectBuildKitStrategy
    IDeployStrategy <|-- CloudGhcrStrategy
    IDeployStrategy <|-- FrontendHotSyncStrategy
```

### 2. 有限状态机（Deployment FSM）

用确定性状态机管理部署全流程，任何阶段失败均触发可预测的终止或自动回滚：

```mermaid
stateDiagram-v2
    [*] --> Idle

    state "1. 前置门禁 (PreflightCheck)" as S1
    state "2. 状态快照 (SnapshotPrevious)" as S2
    state "3. 产物准备 (PrepareArtifact)" as S3
    state "4. 权限与Keyring预检 (EnvGuard)" as S4
    state "5. 容器原子切换 (ContainerCutover)" as S5
    state "6. 健康探活 (HealthProbe)" as S6
    state "7. 浏览器验收 (BrowserAcceptance)" as S7
    state "8. 终态清理 (Finalize)" as S8
    state "9. 自动回滚 (AutoRollback)" as S9

    Idle --> S1: 触发部署
    S1 --> S2: 安全门禁 + SSH连通性通过
    S1 --> [*]: 拦截中止

    S2 --> S3: 旧镜像标记为 :previous
    S3 --> S4: 构建/拉取成功
    S3 --> [*]: 构建失败 (旧服务无影响)

    S4 --> S5: 挂载目录 UID 对齐 + Keyring 配置校验
    S5 --> S6: 停旧起新 (<1.5s)

    S6 --> S7: /health 返回 200 OK
    S6 --> S9: 探活超时 / 容器 Crash

    S7 --> S8: 浏览器自检通过 & 无 Console Error
    S7 --> S9: 关键验收红线失败 (可选回滚)

    S8 --> [*]: 发布完成
    S9 --> [*]: 恢复 :previous 并告警
```

### 3. 适配器模式（Infrastructure Adapters）

- **`RemoteSshTransportAdapter`**：封装 SSH/SCP/Tar 流式传输、ANSI/OSC 终端转义字符清洗与超时重试。
- **`DockerHostEngineAdapter`**：封装远程 Docker 构建（`DOCKER_BUILDKIT=1`）、容器生命周期、UID 权限修正、镜像快照与回滚。
- **`KeyringBackendAdapter`**（应用层）：屏蔽操作系统差异（Windows Credential Manager / macOS Keychain / Linux Secret Service / Docker 无头加密文件后端）。
- **`BrowserAcceptanceAdapter`**：对接内置 **Chrome DevTools MCP**，提供标准化的页面导航、控制台错误收集、DOM 断言与截图留证。

---

## 四、 现有库与业界主流方案对比

### 1. 部署与内循环构建方案对比

| 方案 | 核心机制 | 优点 | 局限性 | 对 `colab-studio` 的适用性 |
| :--- | :--- | :--- | :--- | :--- |
| **37signals Kamal (Mrsk)** | SSH + Docker + `kamal-proxy` 零停机切换 | 工业级标准、自带健康检查与回滚 | 依赖 Ruby 运行时与额外常驻 proxy 容器，内网单机略重 | 借鉴其快照与回滚理念，不直接引入 |
| **Google `ko`** | 专为 Go 设计，无 Dockerfile 直接构建 OCI 镜像 | 纯 Go 构建极快（秒级） | `colab-studio` 依赖 `uv`、`OpenSSH`、`google-colab-cli` 等外部工具，非纯静态单一二进制 | 不适合作为唯一方案，可借鉴其增量思想 |
| **Tilt / Skaffold** | 文件监听 + 容器内 Live Update | K8s 开发体验极佳 | 重度绑定 Kubernetes 生态，单机 Docker 场景杀鸡用牛刀 | 不适用 |
| **Docker BuildKit + Remote SSH Context** | `docker context` 远程构建 + 缓存挂载 | 原生支持、跨平台、增量缓存快 | 本机 Windows 无原生 Docker CLI 时需通过 SSH 管道转发 | **核心底层引擎（采用）** |
| **轻量级自研 FSM 管线（参考 `WebToolForLinux`）** | PowerShell/Go 脚本 + SSH Tar 流 + BuildKit + FSM 回滚 | 零额外常驻依赖、完美适配 Windows 开发机 + Linux 宿主机、支持秒级热更与回滚 | 需维护约 200~400 行管线脚本 | **最契合当前场景（推荐采用）** |

### 2. Go 与自动化验收生态可借鉴库

- **状态机**：Go 侧可用 [`looplab/fsm`](https://github.com/looplab/fsm) 实现标准有限状态机；部署脚本侧用 PowerShell 枚举 + 状态转移表实现零依赖 FSM。
- **跨平台无头 Keyring**：[`99designs/keyring`](https://github.com/99designs/keyring) 原生支持 `keychain`、`wincred`、`secret-service` 以及 **`file`（AES 加密文件）** 后端，可直接彻底解决 Docker 容器 `no usable keyring backend` 问题。
- **浏览器自动化验收**：
  - **AI Agent 实时验收（首选）**：直接使用当前环境已集成的 **`chrome-devtools-mcp`**（零额外安装，支持导航、点击、截图、抓取 Console Error 与 Network 请求）。
  - **CI 无人值守回归（可选补充）**：[`playwright-go`](https://github.com/playwright-community/playwright-go) 或 [`chromedp`](https://github.com/chromedp/chromedp)。

---

## 五、 当前系统已有基础设施与可复用资产盘点

经实际环境检测，当前开发机与参考仓库已具备以下可直接复用的基础设施：

### 1. 本机已安装工具链（实测确认）

| 工具 | 状态 | 路径 / 说明 | 复用方式 |
| :--- | :--- | :--- | :--- |
| **Go** | 已安装 | `C:\Users\hlr\bin\go.cmd` | 本地单元测试、Linux 静态交叉编译（`GOOS=linux GOARCH=amd64`） |
| **OpenSSH (`ssh`/`scp`)** | 已安装 | `C:\WINDOWS\System32\OpenSSH\` | 远程宿主机免密连接、流式传输源码与执行 Docker 命令 |
| **Tar** | 已安装 | `C:\WINDOWS\system32\tar.exe` | 毫秒级打包本地脏工作区（排除 `.git`/`env` 等）通过 SSH 管道直推 |
| **PowerShell (`pwsh` / `powershell`)** | 已安装 | 系统自带 + PowerShell 7 | 运行跨环境统一部署脚本 `scripts/deploy-remote.ps1` |
| **Git & Node.js** | 已安装 | `git.exe` / `node.exe` | 运行 `git archive` 与凭据安全扫描门禁 `security-gate.cjs` |
| **Chrome DevTools MCP** | 已集成 | MCP Server `chrome-devtools-mcp` | 直接驱动内置浏览器执行端到端功能验收与控制台报错检查 |
| **本地 Docker** | 未安装原生桌面版 | 无需强依赖本地 Docker | 通过 SSH 在远端 Linux 宿主机直接执行 `docker build` / `docker run` |

### 2. 参考项目 `WebToolForLinux` 可直接复用的资产

1. **环境变量隔离规范**：参考 `env/.envdev` 与 `env/.envprod` 的字段结构，统一管理宿主机连接与容器参数，并由 `.gitignore` 严格忽略。
2. **部署脚本骨架**：直接参考 `scripts/deploy-remote.ps1` 的双轨制（`-Mode Dev` / `-Mode Official`）、`-SyncMethod Auto|Direct|GitArchive`、`-CheckOnly`、`-Rollback` 架构。
3. **凭据安全门禁**：直接复用 `.githooks/security-gate.cjs` 与 `.githooks/pre-commit`，防止密钥或 `.env` 文件误提交。
4. **AI 协作规范**：参考 `AGENTS.md` 编写本项目的 `AGENTS.md`，固化部署决策矩阵与浏览器验收红线。

> **注**：当前检测 `e:\WorkProject\Go\colab-studio` 目录为空（尚未检出源码），待项目源码迁入后，可按以下规范直接落地对应脚本与配置。

---

## 六、 具体落地方案

### 1. 环境变量模板（`env/.envdev` 与 `env/.envprod`）

在项目根目录创建 `env/`（并在 `.gitignore` 中添加 `env/`），严禁提交真实凭据：

```bash
# env/.envdev (开发环境示例，正式环境使用 env/.envprod)
DEPLOY_HOST=127.0.0.1
DEPLOY_PORT=22
DEPLOY_USER=root
DEPLOY_SSH_KEY=~/.ssh/id_ed25519

# Web 访问配置
WEB_BASE_URL=http://127.0.0.1:4781/
WEB_PORT=4781

# Docker 容器配置
DOCKER_CONTAINER_NAME=colab-studio-dev
DOCKER_IMAGE=colab-studio:dev
DOCKER_DATA_DIR=/var/docker/colab-studio-dev-data

# 无头容器 Keyring 文件后端配置（占位符，实际由本地安全生成）
COLAB_STUDIO_KEYRING_BACKEND=file
COLAB_STUDIO_KEYRING_PASSPHRASE=your_secure_passphrase_here
```

### 2. 标准化快速构建与部署指令集

落地 `scripts/deploy-remote.ps1` 后，日常开发与发布统一为以下命令：

```powershell
# 1. 开发环境极速部署（默认 Auto：工作区干净走 GitArchive，有修改走 Direct tar 流式直推）
powershell -ExecutionPolicy Bypass -File scripts/deploy-remote.ps1 -Mode Dev

# 2. 开发环境仅更新 Go 二进制（本地交叉编译 + 原子替换，~5-10s）
powershell -ExecutionPolicy Bypass -File scripts/deploy-remote.ps1 -Mode Dev -BinaryOnly

# 3. 正式环境极速直推发布（BuildKit 增量构建 + 权限对齐 + 原子切换 + 探活失败自动回滚）
powershell -ExecutionPolicy Bypass -File scripts/deploy-remote.ps1 -Mode Official -Source Direct

# 4. 正式环境拉取 GHCR 官方镜像发布
powershell -ExecutionPolicy Bypass -File scripts/deploy-remote.ps1 -Mode Official -Source Ghcr

# 5. 正式环境一键回滚至上一稳定版本（~2-3s）
powershell -ExecutionPolicy Bypass -File scripts/deploy-remote.ps1 -Mode Official -Rollback

# 6. 仅巡检远程状态（只读，不做任何变更）
powershell -ExecutionPolicy Bypass -File scripts/deploy-remote.ps1 -Mode Official -CheckOnly
```

### 3. 内置浏览器自动化验收流程（Chrome DevTools MCP SOP）

每次 `-Mode Dev` 或 `-Mode Official` 部署完成后，由 AI Agent 通过 `chrome-devtools-mcp` 自动执行以下验收闭环：

1. **打开目标地址**：
   - 开发环境：`http://127.0.0.1:4781/`（读取自 `env/.envdev`）
   - 正式环境：`http://127.0.0.1:4780/`（读取自 `env/.envprod`）
2. **Guided Setup 自检断言**：
   - 校验 `uv: ✓`、`ssh: ✓` 均正常检出；
   - 校验 `google-colab-cli` 版本号显示且状态为绿色通过；
   - 校验 `Ed25519 SSH 密钥` 路径存在且无 `permission denied` 红色告警；
   - 校验 `系统钥匙串 Keyring` 无 `no usable keyring backend` 报错。
3. **核心交互回归**：
   - 点击「重新检测」，验证接口返回 `200 OK`；
   - 点击「添加新 Google 账号」，验证弹窗/OAuth 流程正常拉起而不报后端异常；
   - 检查页面截图，确认布局无错位。
4. **质量红线（零容忍）**：
   - `list_console_messages` 中不得出现未捕获的 `error` / `pageerror`；
   - `list_network_requests` 中核心 API 不得出现 `5xx` 响应。
   - 若验收不通过，自动采集控制台日志与截图，并在正式环境触发回滚或阻断发版。

---

## 七、 下一步实施建议

1. **源码就位后优先补齐底座**：在 `colab-studio` 源码中接入 `99designs/keyring` 的 `file` 后端（或无头降级逻辑），彻底解决 Docker 内 `no usable keyring backend` 问题。
2. **落地部署脚本与门禁**：将本方案中的 `scripts/deploy-remote.ps1`、`AGENTS.md`、`.githooks/security-gate.cjs` 与 `env/.envdev` / `env/.envprod` 模板落盘到仓库中。
3. **跑通首次全链路验收**：执行一次 `-Mode Dev` 部署 + Chrome DevTools MCP 自动巡检，验证从代码修改到浏览器验收的完整闭环。
