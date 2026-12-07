param(
    [switch]$Rebuild,
    [switch]$Down,
    [switch]$Logs,
    [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"
$Distro = "Ubuntu-24.04"
$WslRepo = "/mnt/d/SpeakAI-Eval"
$WslDataDir = "D:\SpeakAI-Eval\.docker-wsl"

Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "  SpeakAI-Eval - Docker Engine Stack (PostgreSQL + Web + AI GPU + Nginx)" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Cyan

function Get-WslKeepAliveProcesses {
    Get-CimInstance Win32_Process -Filter "Name = 'wsl.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -like "*$Distro*" -and $_.CommandLine -like "*sleep*infinity*" }
}

if ($Down) {
    Write-Host "Dang dung toan bo Docker stack..." -ForegroundColor Yellow
    wsl -d $Distro -u root -- docker compose --project-directory $WslRepo down
    $downExit = $LASTEXITCODE
    $PidFile = Join-Path $WslDataDir "keepalive.pid"
    if (Test-Path $PidFile) {
        $savedPid = (Get-Content $PidFile -ErrorAction SilentlyContinue | Select-Object -First 1) -as [int]
        if ($savedPid) { Stop-Process -Id $savedPid -Force -ErrorAction SilentlyContinue }
        Remove-Item -Force $PidFile -ErrorAction SilentlyContinue
    }
    Get-WslKeepAliveProcesses | ForEach-Object {
        Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
    }
    exit $downExit
}

if ($Logs) {
    wsl -d $Distro -u root -- docker compose --project-directory $WslRepo logs -f --tail=100
    exit $LASTEXITCODE
}

# Keep WSL2 VM active in the background so Docker Engine is not suspended after 60s idle
if (-not (Get-WslKeepAliveProcesses)) {
    if (-not (Test-Path $WslDataDir)) {
        New-Item -ItemType Directory -Force -Path $WslDataDir | Out-Null
    }
    $InFile = Join-Path $WslDataDir "keepalive.in"
    if (-not (Test-Path $InFile)) {
        [System.IO.File]::WriteAllBytes($InFile, [byte[]]::new(0))
    }
    $proc = Start-Process -FilePath "wsl.exe" `
        -ArgumentList @("-d", $Distro, "-u", "root", "--exec", "/bin/sleep", "infinity") `
        -WindowStyle Hidden `
        -RedirectStandardInput $InFile `
        -RedirectStandardOutput "$WslDataDir\keepalive.out.log" `
        -RedirectStandardError "$WslDataDir\keepalive.err.log" `
        -PassThru
    Set-Content -Path (Join-Path $WslDataDir "keepalive.pid") -Value $proc.Id -Encoding ASCII
    Start-Sleep -Milliseconds 500
}

# Ensure Docker daemon inside WSL2 is running
wsl -d $Distro -u root -- sh -c "systemctl is-active --quiet docker || systemctl start docker" | Out-Null

$ComposeArgs = @("compose", "--project-directory", $WslRepo, "up", "-d")
if ($Rebuild) {
    $ComposeArgs += "--build"
}

Write-Host "[1/2] Khoi dong containers trong WSL 2 Docker Engine..." -ForegroundColor Yellow
& wsl -d $Distro -u root -- docker @ComposeArgs
if ($LASTEXITCODE -ne 0) {
    throw "Khoi dong Docker Compose that bai!"
}

Write-Host "[2/2] Dang cho Web & AI GPU Backend san sang qua Nginx (:80)..." -ForegroundColor Yellow
$WebOk = $false
$ApiOk = $false
for ($i = 0; $i -lt 90; $i++) {
    if (-not $WebOk) {
        try {
            $r = Invoke-RestMethod -Uri "http://127.0.0.1/api/health" -TimeoutSec 2
            if ($r.status -eq "ok") { $WebOk = $true }
        } catch {}
    }
    if (-not $ApiOk) {
        try {
            $h = Invoke-RestMethod -Uri "http://127.0.0.1/gpu/health" -TimeoutSec 2
            if ($h.status -eq "healthy") { $ApiOk = $true }
        } catch {}
    }
    if ($WebOk -and $ApiOk) { break }
    Start-Sleep -Seconds 2
}

Write-Host ""
Write-Host "============================================================" -ForegroundColor Green
Write-Host "  SpeakAI URL : http://localhost        [Web: $WebOk]" -ForegroundColor Green
Write-Host "  AI GPU API  : http://localhost/gpu    [GPU: $ApiOk]" -ForegroundColor Green
Write-Host "  PostgreSQL  : 127.0.0.1:5432" -ForegroundColor Green
Write-Host "============================================================" -ForegroundColor Green

if (-not $NoBrowser -and $WebOk) {
    Start-Process "http://localhost"
}
