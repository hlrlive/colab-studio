# Colab Studio

[English](README.md) | 中文说明

单二进制 **Go + 内嵌 React 控制台 + 本地 MCP 服务端**，用于 Google Colab 多账号算力配额监控、防扣费超限保护、OpenSSH/Cloudflare 端口穿透以及 GGUF / vLLM / Ollama / ComfyUI 模型一键部署。

## 核心特性

- **Go 单文件分发（零外部静态资产依赖）**：基于 Go 1.23+ 开发，通过 `embed.FS` 将生产构建的 Vite + React 19 + Tailwind CSS v4 前端页面（`internal/webui/dist`）、内置插件（`plugins/`）与 VM 端脚本（`assets/`）直接打进一个仅约 12 MB 的可执行文件，标准库之外仅依赖 `github.com/BurntSushi/toml`。
- **多账号隔离与配额监控**：借助系统钥匙串（Keyring）与独立账号 `sessions.json` 隔离管理多个 Google 账号，实时读取算力单元（CU）余额与小时消耗速率，优先使用 Google Colab 官方 REST API（`colaboratory.googleapis.com/v1beta`），并在未开通时无缝回退至 `google-colab-cli`。
- **全方位算力防扣费保护（Cost Guard）**：
  - **显存门槛自动重试（`min_vram_mib`）**：例如要求 80 GB A100 时若分到 40 GB 卡会自动停机释放并重抽。
  - **VM 端独立看门狗（`assets/watchdog.py`）**：同时监控最大运行时长与无操作空闲时间，即使电脑休眠或断网也能在云端自动停止实例终止计费。
  - **孤儿实例 `[?]` 扫描与一键释放**：识别网页端或外部残留的计费运行时并支持立即下线。
  - **消费上限与余额底线告警**：实时触发消费告警与主动保护。
- **GGUF 二进制 Header 解析与混合 KV 显存匹配**：
  - 通过 HTTP `Range` 请求抓取远程 GGUF 文件头（支持环境变量与 macOS `scutil --proxy` 系统代理，主站超时自动回退 `hf-mirror.com`）。
  - 精准识别线性/全注意力混合架构（`full_attention_interval`）、MTP 投机解码、多模态视觉投影（`mmproj`）、分片后缀以及跳过 `-draft-` 权重，并生成 `T4 (15 GB)`、`L4 (22.5 GB)`、`A100 (40 GB / 80 GB)` 的量化与上下文匹配矩阵。
- **声明式插件体系（`plugin.toml`）**：
  - 内置 `llama-cpp`、`ollama`、`vllm`、`comfyui` 四个开箱即用插件，也支持从 `<dataDir>/plugins/` 导入自定义插件。
- **高可靠隧道与内嵌 Playground**：
  - 针对 Colab 单运行时 1 个并发 SSH 限制内置单飞（Single-flight）建连与 `HTTP 429` 自动重试退避，支持本地 OpenSSH `-L` 转发、`trycloudflare.com` 临时公网隧道、流式推理反向代理以及后端重启后的 VM 任务自动恢复接管。
- **本地 Streamable HTTP MCP 服务（`/mcp`）**：提供 `colab_get_overview`、`colab_provision_session`、`colab_stop_session`、`colab_execute_code`、`colab_deploy_model` 五个 MCP 工具供 AI Agent 直接调度 Colab GPU。

---

## 单二进制架构

```text
+-------------------------------------------------------------------+
|  colab-studio (Single Go Binary)                                  |
|  +-- cmd/colab-studio/main.go        HTTP 守护进程与信号处理      |
|  +-- internal/webui/   (embed.FS)    React 19 + Vite + Tailwind   |
|  +-- internal/server/                REST / SSE / 流式反向代理    |
|  |                                   + Streamable HTTP /mcp       |
|  +-- internal/backend/               多账号调度、SSH 隧道与重连   |
|  +-- internal/quant/ & hf/           GGUF 二进制头解析与显存估算  |
|  +-- internal/plugins/               TOML 插件清单解析与校验      |
|  +-- internal/proxy/                 环境变量与 macOS 系统代理    |
|  +-- plugins/ & assets/ (embed.FS)   内置部署脚本与 VM 看门狗     |
+-------------------------------------------------------------------+
        |                                       |
        | OS Keyring / Colab REST API           | SSH 隧道 / 远程执行
        v                                       v
  google-colab-cli (本地 Python)         Google Colab GPU 运行时
```

---

## 快速开始

### 前置依赖

1. **Go `1.23+`**（从源码编译或 `go install` 时需要）。
2. **`google-colab-cli`**（需保证 `colab` 在 `PATH` 中，例如通过 `uv tool install google-colab-cli` 安装）。
3. **OpenSSH（`ssh`）** 与本机 SSH 公钥（`~/.ssh/id_ed25519.pub` 或 `~/.ssh/id_ecdsa.pub`，也可在前端设置页一键生成）。
4. **Node.js + `pnpm`** *(仅修改 `web/` 前端源码时需要；仓库已提交预构建的 `internal/webui/dist/`)*。

### 方式一：`go install` 一键安装

```bash
go install github.com/echohuhu/colab-studio/cmd/colab-studio@latest
colab-studio --port 4780
```

浏览器打开 **http://127.0.0.1:4780** 即可使用。

### 方式二：从源码编译

```bash
git clone https://github.com/echohuhu/colab-studio.git
cd colab-studio
make build
./colab-studio --port 4780
```

---

## Docker 快速部署

### 方式一：使用 Docker 命名卷（推荐，自动处理目录权限）

```bash
docker run -d --name colab-studio \
  --restart unless-stopped \
  -p 127.0.0.1:4780:4780 \
  -v colab-studio-data:/home/colab-studio \
  ghcr.io/hlrlive/colab-studio:v0.1.1
```

### 方式二：挂载宿主机目录（一键自动对齐 UID:GID 权限）

容器以非 root 用户 `colab-studio` 运行，挂载宿主机目录前需自动对齐属主权限，避免 `.ssh` 密钥生成与 CLI 安装报 `permission denied`：

```bash
mkdir -p /var/docker/colab-studio-data && \
chown -R "$(docker run --rm --entrypoint sh ghcr.io/hlrlive/colab-studio:v0.1.1 -c 'echo $(id -u):$(id -g)')" /var/docker/colab-studio-data && \
(docker rm -f colab-studio 2>/dev/null || true) && \
docker run -d --name colab-studio \
  --restart unless-stopped \
  -p 127.0.0.1:4780:4780 \
  -v /var/docker/colab-studio-data:/home/colab-studio \
  ghcr.io/hlrlive/colab-studio:v0.1.1
```

### 方式三：挂载宿主机目录 + 网络代理版本（适合需通过代理访问 Google 的服务器）

请将示例中的 `127.0.0.1:10809` 替换为你的实际代理地址：

```bash
mkdir -p /var/docker/colab-studio-data && \
chown -R "$(docker run --rm --entrypoint sh ghcr.io/hlrlive/colab-studio:v0.1.1 -c 'echo $(id -u):$(id -g)')" /var/docker/colab-studio-data && \
(docker rm -f colab-studio 2>/dev/null || true) && \
docker run -d --name colab-studio \
  --restart unless-stopped \
  -p 127.0.0.1:4780:4780 \
  -v /var/docker/colab-studio-data:/home/colab-studio \
  -e HTTP_PROXY=http://127.0.0.1:10809 \
  -e HTTPS_PROXY=http://127.0.0.1:10809 \
  -e NO_PROXY=127.0.0.1,localhost \
  ghcr.io/hlrlive/colab-studio:v0.1.1
```

> 镜像已内置无头容器文件型 Keyring 支持（`keyrings.alt`），首次启动后在「账号与环境」页一键安装 `google-colab-cli` 即可正常绑定 Google 账号。

### 方式四：`--network host` + 网络代理 + 绑定 IP / 来源 IP 白名单

使用宿主机网络模式，SSH 隧道绑定 `0.0.0.0` 后局域网可直接访问转发出来的模型端口，同时开启来源 IP 白名单保护：

```bash
mkdir -p /var/docker/colab-studio-data && \
chown -R "$(docker run --rm --entrypoint sh ghcr.io/hlrlive/colab-studio:latest -c 'echo $(id -u):$(id -g)')" /var/docker/colab-studio-data && \
(docker rm -f colab-studio 2>/dev/null || true) && \
docker run -d --name colab-studio \
  --restart unless-stopped \
  --network host \
  -v /var/docker/colab-studio-data:/home/colab-studio \
  -e HTTP_PROXY=http://127.0.0.1:10809 \
  -e HTTPS_PROXY=http://127.0.0.1:10809 \
  -e NO_PROXY=127.0.0.1,localhost \
  -e COLAB_STUDIO_TUNNEL_BIND_HOST=0.0.0.0 \
  -e COLAB_STUDIO_ALLOWED_CLIENT_CIDRS=10.0.0.0/8,192.168.0.0/16 \
  ghcr.io/hlrlive/colab-studio:latest
```

### 方式五：`-p` 端口映射 + 网络代理 + `/proxy/` 反向代理 + 来源 IP 白名单

仅暴露 `4780` 单端口（桥接隔离），外部局域网客户端通过 `http://<宿主机IP>:4780/proxy/<tunnelId>/v1` 访问模型 API 并受 IP 白名单保护：

```bash
mkdir -p /var/docker/colab-studio-data && \
chown -R "$(docker run --rm --entrypoint sh ghcr.io/hlrlive/colab-studio:latest -c 'echo $(id -u):$(id -g)')" /var/docker/colab-studio-data && \
(docker rm -f colab-studio 2>/dev/null || true) && \
docker run -d --name colab-studio \
  --restart unless-stopped \
  -p 0.0.0.0:4780:4780 \
  -v /var/docker/colab-studio-data:/home/colab-studio \
  -e HTTP_PROXY=http://127.0.0.1:10809 \
  -e HTTPS_PROXY=http://127.0.0.1:10809 \
  -e NO_PROXY=127.0.0.1,localhost \
  -e COLAB_STUDIO_TUNNEL_BIND_HOST=127.0.0.1 \
  -e COLAB_STUDIO_ALLOWED_CLIENT_CIDRS=10.0.0.0/8,192.168.0.0/16 \
  ghcr.io/hlrlive/colab-studio:latest
```

### 外部局域网访问、绑定 IP 与来源 IP 白名单

- **主端口内置反向代理（`/proxy/<tunnelId>/`）**：在 Docker 默认桥接模式下（仅映射 `4780` 端口），外部局域网客户端可直接通过 `http://<宿主机IP>:4780/proxy/<tunnelId>/v1` 调用容器内的 Colab 模型 API（原生支持 SSE 流式输出），无需 `--net=host` 或额外映射随机端口。
- **全局配置与环境变量（优先级：`settings.json` > 环境变量 > 默认值）**：
  - `COLAB_STUDIO_TUNNEL_BIND_HOST`：SSH 隧道监听绑定 IP（支持 `127.0.0.1`、指定局域网 IP 或 `0.0.0.0`）。
  - `COLAB_STUDIO_ALLOWED_CLIENT_CIDRS`：允许访问控制台、API 与 `/proxy/` 的来源 IP / CIDR 白名单（如 `10.0.0.0/8,192.168.0.0/16`，留空不限制；默认始终放行 `127.0.0.1` / `::1`，未授权来源返回 `403`）。
  - 可在 `docker run` 中通过 `-e` 传入初始值，或在网页 **「看门狗与设置」** 中实时修改并持久化到 `settings.json`（修改后立即生效，无需重启容器）。

---

## MCP 接入配置

在支持 Streamable HTTP（`2025-03-26`）的 Agent / IDE 中添加：

```json
{
  "mcpServers": {
    "colab-studio": {
      "url": "http://127.0.0.1:4780/mcp"
    }
  }
}
```

## 开源协议

MIT © [echohuhu](LICENSE)
