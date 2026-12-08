param(
    [ValidateRange(1024, 65515)][int]$Port = 8768,
    [switch]$NoBrowser,
    [switch]$Organizer
)

$ErrorActionPreference = 'Stop'
$taskProjectRoot = $PSScriptRoot.TrimEnd([char[]]'\/')

function Get-PlayerStatus([int]$CandidatePort) {
    try {
        $taskStatus = Invoke-RestMethod -Uri "http://127.0.0.1:$CandidatePort/__cgscene_status" -TimeoutSec 1
        if ($taskStatus.app -eq 'oriole-player' -and
            $taskStatus.integrationVersion -eq 2 -and
            $taskStatus.root.TrimEnd([char[]]'\/') -eq $taskProjectRoot) {
            return $taskStatus
        }
    } catch { }
    return $null
}

function Test-PortAvailable([int]$CandidatePort) {
    $taskListener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $CandidatePort)
    try { $taskListener.Start(); return $true }
    catch { return $false }
    finally { $taskListener.Stop() }
}

try {
    $taskServerFile = Join-Path $taskProjectRoot 'server.mjs'
    $taskLogs = Join-Path $taskProjectRoot 'tmp'
    $taskUrl = $null
    $taskPage = if ($Organizer) { '/organizer/index.html' } else { '/' }
    $taskNode = Get-Command node.exe -ErrorAction SilentlyContinue
    $taskNodePath = $taskNode.Source

    foreach ($taskCandidatePort in $Port..($Port + 20)) {
        if (-not (Test-PortAvailable $taskCandidatePort)) {
            if (Get-PlayerStatus $taskCandidatePort) {
                $taskUrl = "http://127.0.0.1:$taskCandidatePort$taskPage"
                break
            }
            continue
        }

        if (-not $taskNodePath) {
            throw 'Node.js was not found. Install Node.js or add node.exe to PATH.'
        }
        New-Item -ItemType Directory -Force -Path $taskLogs | Out-Null
        $taskErrorLog = Join-Path $taskLogs "server-$taskCandidatePort.stderr.log"
        $taskProcess = Start-Process -FilePath $taskNodePath `
            -ArgumentList @(('"{0}"' -f $taskServerFile), '--port', [string]$taskCandidatePort) `
            -WorkingDirectory $taskProjectRoot -WindowStyle Hidden `
            -RedirectStandardOutput (Join-Path $taskLogs "server-$taskCandidatePort.stdout.log") `
            -RedirectStandardError $taskErrorLog -PassThru

        for ($taskAttempt = 0; $taskAttempt -lt 25; $taskAttempt++) {
            if (Get-PlayerStatus $taskCandidatePort) {
                $taskUrl = "http://127.0.0.1:$taskCandidatePort$taskPage"
                break
            }
            $taskProcess.Refresh()
            if ($taskProcess.HasExited) { break }
            Start-Sleep -Milliseconds 200
        }
        if ($taskUrl) { break }
        throw "The server did not become ready. See $taskErrorLog"
    }

    if (-not $taskUrl) { throw "No available port between $Port and $($Port + 20)." }
    Write-Host "Oriole Player: $taskUrl"
    if (-not $NoBrowser) { Start-Process $taskUrl }
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
}
