<#
.SYNOPSIS
    Colab Studio 双轨制快速构建与自动化部署脚本（Strategy + FSM + Adapter）
.DESCRIPTION
    支持开发环境 (-Mode Dev) 与正式环境 (-Mode Official)，内置 SSH 流式同步、
    远程 BuildKit 增量构建、挂载卷 UID 权限自动对齐、镜像快照与健康探活自动回滚。
#>
[CmdletBinding()]
param(
    [ValidateSet("Dev", "Official")]
    [string]$Mode = "Dev",

    [ValidateSet("Direct", "Ghcr")]
    [string]$Source = "Direct",

    [ValidateSet("Auto", "Direct", "GitArchive")]
    [string]$SyncMethod = "Auto",

    [string]$EnvFile = "",
    [switch]$BinaryOnly,
    [switch]$CheckOnly,
    [switch]$Rollback,
    [string]$RemoteExec = "",
    [int]$HealthTimeoutSec = 45
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path

function Write-FsmLog {
    param([string]$State, [string]$Message, [string]$Color = "Cyan")
    $ts = Get-Date -Format "HH:mm:ss"
    Write-Host "[$ts] [$State] $Message" -ForegroundColor $Color
}

function Load-DotEnv {
    param([string]$Path)
    $map = @{}
    if (-not (Test-Path $Path)) {
        throw "未找到环境配置文件: $Path (请从对应的 .example 模板复制并填写)"
    }
    foreach ($line in Get-Content -Path $Path -Encoding UTF8) {
        $trimmed = $line.Trim()
        if ($trimmed -eq "" -or $trimmed.StartsWith("#")) { continue }
        $idx = $trimmed.IndexOf("=")
        if ($idx -gt 0) {
            $k = $trimmed.Substring(0, $idx).Trim()
            $v = $trimmed.Substring($idx + 1).Trim().Trim('"').Trim("'")
            $map[$k] = $v
        }
    }
    return $map
}

function Get-ConfigValue {
    param([hashtable]$Cfg, [string]$Key, [string]$Default = "")
    if ($Cfg.ContainsKey($Key) -and -not [string]::IsNullOrWhiteSpace($Cfg[$Key])) {
        return $Cfg[$Key]
    }
    return $Default
}

# ==========================================
# Adapter 1: RemoteSshTransportAdapter
# ==========================================
function Get-SshBaseArgs {
    param([hashtable]$Ctx)
    $argsList = @(
        "-o", "StrictHostKeyChecking=accept-new",
        "-o", "ConnectTimeout=10",
        "-p", $Ctx.DeployPort
    )
    if (-not [string]::IsNullOrWhiteSpace($Ctx.SshKey)) {
        $expandedKey = $Ctx.SshKey -replace "^~", $env:USERPROFILE
        if (Test-Path $expandedKey) {
            $argsList += @("-i", $expandedKey)
        }
    }
    return $argsList
}

function Invoke-RemoteSsh {
    param([hashtable]$Ctx, [string]$Command, [switch]$AllowFailure)
    $sshArgs = Get-SshBaseArgs -Ctx $Ctx
    $target = "$($Ctx.DeployUser)@$($Ctx.DeployHost)"
    $prevPref = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        $output = & ssh @sshArgs $target $Command 2>&1
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prevPref
    }
    $text = (($output | ForEach-Object { $_.ToString() }) -join "`n").Trim()
    if (-not $AllowFailure -and $code -ne 0) {
        throw "远程 SSH 命令执行失败 (ExitCode=$code): $Command`n$text"
    }
    return [pscustomobject]@{ ExitCode = $code; Output = $text }
}

# ==========================================
# Strategy: Resolve Sync & Prepare Artifact
# ==========================================
function Resolve-EffectiveSyncMethod {
    param([string]$Requested)
    if ($Requested -ne "Auto") { return $Requested }
    if (Test-Path (Join-Path $RepoRoot ".git")) {
        $dirty = & git -C $RepoRoot status --porcelain 2>$null
        if ([string]::IsNullOrWhiteSpace(($dirty -join ""))) {
            return "GitArchive"
        }
    }
    return "Direct"
}

function Invoke-PrepareArtifact {
    param([hashtable]$Ctx)
    if ($Ctx.Source -eq "Ghcr") {
        Write-FsmLog "PrepareArtifact" "策略 [CloudGhcr]: 拉取远程镜像 $($Ctx.DockerImage) ..."
        Invoke-RemoteSsh -Ctx $Ctx -Command "docker pull $($Ctx.DockerImage)" | Out-Null
        return
    }

    if ($Ctx.BinaryOnly) {
        Write-FsmLog "PrepareArtifact" "策略 [CrossCompileBinary]: 本地交叉编译 Linux 二进制并增量构建 $($Ctx.DockerImage) ..."
        $binDir = Join-Path $RepoRoot "bin"
        New-Item -ItemType Directory -Force $binDir | Out-Null
        $binPath = Join-Path $binDir "colab-studio"
        $prevCgo = $env:CGO_ENABLED; $prevOs = $env:GOOS; $prevArch = $env:GOARCH
        try {
            $env:CGO_ENABLED = "0"; $env:GOOS = "linux"; $env:GOARCH = "amd64"
            & go build -trimpath -ldflags="-s -w" -o $binPath ./cmd/colab-studio
            if ($LASTEXITCODE -ne 0) { throw "本地 Go 交叉编译失败" }
        } finally {
            $env:CGO_ENABLED = $prevCgo; $env:GOOS = $prevOs; $env:GOARCH = $prevArch
        }

        $remoteDir = $Ctx.RemoteBuildDir
        Invoke-RemoteSsh -Ctx $Ctx -Command "rm -rf '$remoteDir' && mkdir -p '$remoteDir'" | Out-Null
        $sshArgs = Get-SshBaseArgs -Ctx $Ctx
        $target = "$($Ctx.DeployUser)@$($Ctx.DeployHost)"
        $sshArgStr = ($sshArgs | ForEach-Object { if ($_ -match "\s") { "`"$_`"" } else { $_ } }) -join " "
        cmd /c "tar -C `"$binDir`" -cf - colab-studio | ssh $sshArgStr $target `"tar -xf - -C '$remoteDir'`""
        if ($LASTEXITCODE -ne 0) { throw "二进制传输失败" }

        $baseImg = "ghcr.io/hlrlive/colab-studio:v0.1.0"
        $dfCmd = "printf 'FROM %s\nCOPY --chmod=755 colab-studio /usr/local/bin/colab-studio\nENV PYTHON_KEYRING_BACKEND=keyrings.alt.file.PlaintextKeyring COLAB_STUDIO_KEYRING_BACKEND=file\n' '$baseImg' > '$remoteDir/Dockerfile.dev' && cd '$remoteDir' && DOCKER_BUILDKIT=1 docker build --no-cache -f Dockerfile.dev -t $($Ctx.DockerImage) ."
        Invoke-RemoteSsh -Ctx $Ctx -Command $dfCmd | Out-Null
        return
    }

    $effectiveSync = Resolve-EffectiveSyncMethod -Requested $Ctx.SyncMethod
    Write-FsmLog "PrepareArtifact" "策略 [DirectBuildKit / $effectiveSync]: 同步源码并远程增量构建 $($Ctx.DockerImage) ..."

    $remoteDir = $Ctx.RemoteBuildDir
    Invoke-RemoteSsh -Ctx $Ctx -Command "rm -rf '$remoteDir' && mkdir -p '$remoteDir'" | Out-Null

    $sshArgs = Get-SshBaseArgs -Ctx $Ctx
    $target = "$($Ctx.DeployUser)@$($Ctx.DeployHost)"

    if ($effectiveSync -eq "GitArchive") {
        $tarCmd = "git -C `"$RepoRoot`" archive --format=tar HEAD"
    } else {
        $tarCmd = "tar -C `"$RepoRoot`" --exclude=.git --exclude=env --exclude=bin --exclude=dist --exclude=node_modules -cf - ."
    }

    $sshArgStr = ($sshArgs | ForEach-Object { if ($_ -match "\s") { "`"$_`"" } else { $_ } }) -join " "
    $pipeCmd = "$tarCmd | ssh $sshArgStr $target `"tar -xf - -C '$remoteDir'`""
    cmd /c $pipeCmd
    if ($LASTEXITCODE -ne 0) {
        throw "源码流式传输失败 (ExitCode=$LASTEXITCODE)"
    }

    $buildCmd = "cd '$remoteDir' && DOCKER_BUILDKIT=1 docker build -t $($Ctx.DockerImage) ."
    Invoke-RemoteSsh -Ctx $Ctx -Command $buildCmd | Out-Null
}

# ==========================================
# Adapter 2: DockerHostEngineAdapter
# ==========================================
function Invoke-ContainerStart {
    param([hashtable]$Ctx, [string]$ImageToRun)
    $envFlags = ""
    if (-not [string]::IsNullOrWhiteSpace($Ctx.KeyringBackend)) {
        $envFlags += " -e COLAB_STUDIO_KEYRING_BACKEND=$($Ctx.KeyringBackend)"
    }
    if (-not [string]::IsNullOrWhiteSpace($Ctx.KeyringPassphrase)) {
        $envFlags += " -e COLAB_STUDIO_KEYRING_PASSPHRASE='$($Ctx.KeyringPassphrase)'"
    }
    if (-not [string]::IsNullOrWhiteSpace($Ctx.HttpProxy)) {
        $envFlags += " -e HTTP_PROXY=$($Ctx.HttpProxy) -e http_proxy=$($Ctx.HttpProxy)"
    }
    if (-not [string]::IsNullOrWhiteSpace($Ctx.HttpsProxy)) {
        $envFlags += " -e HTTPS_PROXY=$($Ctx.HttpsProxy) -e https_proxy=$($Ctx.HttpsProxy)"
    }
    if (-not [string]::IsNullOrWhiteSpace($Ctx.NoProxy)) {
        $envFlags += " -e NO_PROXY=$($Ctx.NoProxy) -e no_proxy=$($Ctx.NoProxy)"
    }
    if (-not [string]::IsNullOrWhiteSpace($Ctx.TunnelBindHost)) {
        $envFlags += " -e COLAB_STUDIO_TUNNEL_BIND_HOST=$($Ctx.TunnelBindHost)"
    }
    if (-not [string]::IsNullOrWhiteSpace($Ctx.AllowedClientCidrs)) {
        $envFlags += " -e COLAB_STUDIO_ALLOWED_CLIENT_CIDRS=$($Ctx.AllowedClientCidrs)"
    }

    $netFlag = if ($Ctx.NetworkMode -eq "host") {
        "--network host"
    } else {
        "-p $($Ctx.WebBindIp):$($Ctx.WebPort):$($Ctx.ContainerPort)"
    }

    $runCmd = @(
        "docker rm -f $($Ctx.ContainerName) 2>/dev/null || true;",
        "docker run -d --name $($Ctx.ContainerName)",
        "--restart unless-stopped",
        $netFlag,
        "-v $($Ctx.DataDir):/home/colab-studio",
        $envFlags,
        $ImageToRun
    ) -join " "

    Invoke-RemoteSsh -Ctx $Ctx -Command $runCmd | Out-Null
}

function Invoke-HealthProbe {
    param([hashtable]$Ctx)
    $deadline = (Get-Date).AddSeconds($Ctx.HealthTimeoutSec)
    while ((Get-Date) -lt $deadline) {
        $stateRes = Invoke-RemoteSsh -Ctx $Ctx -Command "docker inspect -f '{{.State.Running}}' $($Ctx.ContainerName) 2>/dev/null || echo false" -AllowFailure
        if ($stateRes.Output -notmatch "true") {
            Write-FsmLog "HealthProbe" "容器未处于运行状态!" "Red"
            return $false
        }
        $httpRes = Invoke-RemoteSsh -Ctx $Ctx -Command "curl -fsS -o /dev/null -w '%{http_code}' http://$($Ctx.WebBindIp):$($Ctx.WebPort)/ 2>/dev/null || echo 000" -AllowFailure
        if ($httpRes.Output -match "(200|301|302)") {
            Write-FsmLog "HealthProbe" "服务探活成功 (HTTP $($httpRes.Output)) -> $($Ctx.WebBaseUrl)" "Green"
            return $true
        }
        Start-Sleep -Seconds 2
    }
    Write-FsmLog "HealthProbe" "探活超时 ($($Ctx.HealthTimeoutSec)s)" "Red"
    return $false
}

# ==========================================
# Main FSM Orchestrator
# ==========================================
if ([string]::IsNullOrWhiteSpace($EnvFile)) {
    $EnvFile = if ($Mode -eq "Dev") { Join-Path $RepoRoot "env\.envdev" } else { Join-Path $RepoRoot "env\.envprod" }
}

$cfg = Load-DotEnv -Path $EnvFile
$ctx = @{
    Mode              = $Mode
    Source            = $Source
    SyncMethod        = $SyncMethod
    BinaryOnly        = $BinaryOnly.IsPresent
    DeployHost        = Get-ConfigValue $cfg "DEPLOY_HOST"
    DeployPort        = Get-ConfigValue $cfg "DEPLOY_PORT" "22"
    DeployUser        = Get-ConfigValue $cfg "DEPLOY_USER" "root"
    SshKey            = Get-ConfigValue $cfg "DEPLOY_SSH_KEY" ""
    WebBaseUrl        = Get-ConfigValue $cfg "WEB_BASE_URL" "http://127.0.0.1:4780/"
    WebBindIp         = Get-ConfigValue $cfg "WEB_BIND_IP" "0.0.0.0"
    WebPort           = Get-ConfigValue $cfg "WEB_PORT" "4780"
    ContainerPort     = Get-ConfigValue $cfg "CONTAINER_PORT" "4780"
    ContainerName     = Get-ConfigValue $cfg "DOCKER_CONTAINER_NAME" "colab-studio"
    DockerImage       = Get-ConfigValue $cfg "DOCKER_IMAGE" "colab-studio:dev"
    PreviousImage     = "$(Get-ConfigValue $cfg 'DOCKER_CONTAINER_NAME' 'colab-studio'):previous"
    DataDir           = Get-ConfigValue $cfg "DOCKER_DATA_DIR" "/var/docker/colab-studio-data"
    RemoteBuildDir    = Get-ConfigValue $cfg "DOCKER_REMOTE_BUILD_DIR" "/tmp/colab-studio-build"
    KeyringBackend    = Get-ConfigValue $cfg "COLAB_STUDIO_KEYRING_BACKEND" ""
    KeyringPassphrase = Get-ConfigValue $cfg "COLAB_STUDIO_KEYRING_PASSPHRASE" ""
    HttpProxy         = Get-ConfigValue $cfg "HTTP_PROXY" ""
    HttpsProxy        = Get-ConfigValue $cfg "HTTPS_PROXY" ""
    NoProxy           = Get-ConfigValue $cfg "NO_PROXY" "127.0.0.1,localhost,10.0.0.0/8,192.168.0.0/16"
    NetworkMode       = Get-ConfigValue $cfg "DOCKER_NETWORK_MODE" "bridge"
    TunnelBindHost    = Get-ConfigValue $cfg "COLAB_STUDIO_TUNNEL_BIND_HOST" ""
    AllowedClientCidrs = Get-ConfigValue $cfg "COLAB_STUDIO_ALLOWED_CLIENT_CIDRS" ""
    HealthTimeoutSec  = $HealthTimeoutSec
}

# 辅助模式：远程执行任意诊断命令
if (-not [string]::IsNullOrWhiteSpace($RemoteExec)) {
    $res = Invoke-RemoteSsh -Ctx $ctx -Command $RemoteExec -AllowFailure
    Write-Output $res.Output
    exit $res.ExitCode
}

# State 1: PreflightCheck
Write-FsmLog "PreflightCheck" "校验远程宿主机 $($ctx.DeployUser)@$($ctx.DeployHost):$($ctx.DeployPort) 连通性..."
$ping = Invoke-RemoteSsh -Ctx $ctx -Command "docker ps --filter name=^/$($ctx.ContainerName)$ --format '{{.Names}} | {{.Status}} | {{.Image}}'"
Write-FsmLog "PreflightCheck" "当前容器状态: $(if ($ping.Output) { $ping.Output } else { '未运行' })" "Gray"

if ($CheckOnly) {
    Write-FsmLog "Finalize" "CheckOnly 巡检完成。" "Green"
    exit 0
}

# 紧急手动回滚分支
if ($Rollback) {
    Write-FsmLog "AutoRollback" "手动触发回滚，恢复镜像 $($ctx.PreviousImage) ..." "Yellow"
    Invoke-ContainerStart -Ctx $ctx -ImageToRun $ctx.PreviousImage
    if (Invoke-HealthProbe -Ctx $ctx) {
        Write-FsmLog "Finalize" "回滚成功，服务已恢复。" "Green"
        exit 0
    }
    throw "回滚后服务仍未就绪，请检查远程容器日志！"
}

# State 2: SnapshotPrevious
Write-FsmLog "SnapshotPrevious" "快照当前运行镜像为 $($ctx.PreviousImage) ..."
$hasPrevious = $false
$curImgRes = Invoke-RemoteSsh -Ctx $ctx -Command "docker inspect -f '{{.Image}}' $($ctx.ContainerName) 2>/dev/null || true" -AllowFailure
$curImgId = ($curImgRes.Output -split "`r?`n" | Where-Object { $_ -match "^sha256:[a-f0-9]+$" } | Select-Object -First 1)
if (-not [string]::IsNullOrWhiteSpace($curImgId)) {
    Invoke-RemoteSsh -Ctx $ctx -Command "docker tag $curImgId $($ctx.PreviousImage)" | Out-Null
    $hasPrevious = $true
}

# State 3: PrepareArtifact (构建期旧容器零停机)
Invoke-PrepareArtifact -Ctx $ctx

# State 4: EnvGuard (自动对齐宿主机挂载目录 UID:GID，防止 permission denied)
Write-FsmLog "EnvGuard" "探测镜像 UID:GID 并对齐挂载目录 $($ctx.DataDir) 权限..."
$uidGidCmd = "mkdir -p '$($ctx.DataDir)' && chown -R `"`$(docker run --rm --entrypoint sh $($ctx.DockerImage) -c 'echo `$(id -u):`$(id -g)')`" '$($ctx.DataDir)'"
Invoke-RemoteSsh -Ctx $ctx -Command $uidGidCmd | Out-Null

# State 5: ContainerCutover
Write-FsmLog "ContainerCutover" "执行容器原子切换 ($($ctx.ContainerName)) ..."
Invoke-ContainerStart -Ctx $ctx -ImageToRun $ctx.DockerImage

# State 6: HealthProbe & AutoRollback
if (Invoke-HealthProbe -Ctx $ctx) {
    Write-FsmLog "Finalize" "[$Mode] 部署成功！请使用内置浏览器 (Chrome DevTools MCP) 访问 $($ctx.WebBaseUrl) 执行验收。" "Green"
    exit 0
}

# State 7: AutoRollback
if ($hasPrevious) {
    Write-FsmLog "AutoRollback" "新版本探活失败，自动回滚至 $($ctx.PreviousImage) ..." "Yellow"
    Invoke-ContainerStart -Ctx $ctx -ImageToRun $ctx.PreviousImage
    if (Invoke-HealthProbe -Ctx $ctx) {
        Write-FsmLog "AutoRollback" "已自动回滚至上一稳定版本。" "Yellow"
    }
}
throw "部署失败，请执行 -RemoteExec `"docker logs --tail 50 $($ctx.ContainerName)`" 排查。"
