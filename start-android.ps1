[CmdletBinding()]
param(
    [string]$SdkPath = $env:ANDROID_HOME,
    [string]$AvdPath = $env:ANDROID_AVD_HOME,
    [ValidatePattern('^[A-Za-z0-9_.-]+$')][string]$AvdName,
    [switch]$SkipBuild
)

$ErrorActionPreference = 'Stop'
if (-not $SdkPath) {
    $SdkPath = if ($env:ANDROID_SDK_ROOT) { $env:ANDROID_SDK_ROOT } else { Join-Path $env:LOCALAPPDATA 'Android\Sdk' }
}
if (-not $AvdPath) {
    $AvdPath = if ($env:ANDROID_USER_HOME) { Join-Path $env:ANDROID_USER_HOME 'avd' } else { Join-Path $env:USERPROFILE '.android\avd' }
}
$taskAdb = Join-Path $SdkPath 'platform-tools\adb.exe'
$taskEmulator = Join-Path $SdkPath 'emulator\emulator.exe'
$taskLogs = Join-Path $PSScriptRoot 'tmp'
$taskPreviousAvd = $env:ANDROID_AVD_HOME

function Find-PlayerEmulator {
    $taskDevices = & $taskAdb devices 2>$null
    foreach ($taskLine in $taskDevices) {
        if ($taskLine -match '^(emulator-\d+)\s+device\b') {
            $taskCandidate = $Matches[1]
            $taskNames = & $taskAdb -s $taskCandidate emu avd name 2>$null
            if ($taskNames | Where-Object { $_.Trim() -eq $AvdName }) { return $taskCandidate }
        }
    }
    return $null
}

try {
    foreach ($taskTool in @($taskAdb, $taskEmulator)) {
        if (-not (Test-Path -LiteralPath $taskTool -PathType Leaf)) { throw "Missing Android tool: $taskTool" }
    }
    if (-not $AvdName) {
        $registered = @(Get-ChildItem -LiteralPath $AvdPath -Filter '*.ini' -File -ErrorAction SilentlyContinue)
        if ($registered.Count -ne 1) { throw "Pass -AvdName with the name of a registered AVD in $AvdPath." }
        $AvdName = $registered[0].BaseName
    }
    if (-not $SkipBuild) {
        Write-Host 'Building the latest Android debug preview (including current player files)...'
        & (Join-Path $PSScriptRoot 'build-android.ps1') -Variant Debug -SdkPath $SdkPath
    }
    $taskApkPath = & python (Join-Path $PSScriptRoot 'scripts\artifact_store.py') resolve --kind android-debug
    if ($LASTEXITCODE -ne 0) { throw 'No matching debug build. Run Start-Android without -SkipBuild to rebuild.' }
    $taskApk = Get-Item -LiteralPath ($taskApkPath | Select-Object -Last 1)
    $env:ANDROID_AVD_HOME = $AvdPath
    & $taskAdb start-server
    if ($LASTEXITCODE -ne 0) { throw 'ADB could not start.' }
    $taskSerial = Find-PlayerEmulator

    # The previous automated check used a windowless emulator. Reopen that AVD
    # with its normal window, retaining the existing userdata and imported packages.
    $taskHeadless = @(Get-CimInstance Win32_Process | Where-Object {
        $_.Name -eq 'emulator.exe' -and $_.CommandLine -match '\s-no-window\b' -and
        $_.CommandLine -match ('\s-avd\s+"?' + [regex]::Escape($AvdName) + '"?(\s|$)')
    })
    if ($taskSerial -and $taskHeadless.Count) {
        if (-not (Test-Path -LiteralPath (Join-Path $AvdPath "$AvdName.ini"))) {
            throw "AVD registration not found: $AvdPath\$AvdName.ini"
        }
        Write-Host 'Reopening the preview emulator with a visible window (existing data is kept)...'
        & $taskAdb -s $taskSerial emu kill | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Could not close the windowless emulator.' }
        $taskDeadline = (Get-Date).AddSeconds(30)
        do {
            Start-Sleep -Milliseconds 500
            $taskRunning = @($taskHeadless | ForEach-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue })
        } while ($taskRunning.Count -and (Get-Date) -lt $taskDeadline)
        if ($taskRunning.Count) { throw 'Emulator shutdown is still pending. Try again after it exits.' }
        $taskSerial = $null
    }

    if (-not $taskSerial) {
        if (-not (Test-Path -LiteralPath (Join-Path $AvdPath "$AvdName.ini"))) {
            throw "AVD registration not found: $AvdPath\$AvdName.ini"
        }
        New-Item -ItemType Directory -Path $taskLogs -Force | Out-Null
        Write-Host "Starting Android preview: $AvdName"
        $taskStamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
        $taskProcess = Start-Process -FilePath $taskEmulator -WindowStyle Normal `
            -ArgumentList @('-avd', $AvdName, '-no-snapshot-load', '-no-snapshot-save', '-gpu', 'swiftshader_indirect') `
            -RedirectStandardOutput (Join-Path $taskLogs "android-start-$taskStamp.stdout.log") `
            -RedirectStandardError (Join-Path $taskLogs "android-start-$taskStamp.stderr.log") -PassThru
    }

    Write-Host 'Waiting for Android to finish starting...'
    $taskDeadline = (Get-Date).AddSeconds(180)
    $taskReady = $false
    do {
        if (-not $taskSerial) { $taskSerial = Find-PlayerEmulator }
        if ($taskSerial) {
            $taskBoot = & $taskAdb -s $taskSerial shell getprop sys.boot_completed 2>$null
            if (($taskBoot -join '').Trim() -eq '1') { $taskReady = $true; break }
        }
        if ($taskProcess) {
            $taskProcess.Refresh()
            if ($taskProcess.HasExited) { throw "Emulator exited. See logs in $taskLogs" }
        }
        Start-Sleep -Seconds 2
    } while ((Get-Date) -lt $taskDeadline)
    if (-not $taskReady) { throw "Android startup timed out. See logs in $taskLogs" }

    Write-Host "Installing $($taskApk.Name) on $taskSerial..."
    & $taskAdb -s $taskSerial install -r $taskApk.FullName
    if ($LASTEXITCODE -ne 0) { throw 'APK installation failed. Existing application data has not been cleared.' }
    $taskLaunch = & $taskAdb -s $taskSerial shell am start -W -n com.cgscenestudio.player/.MainActivity 2>&1
    $taskLaunchExit = $LASTEXITCODE
    $taskLaunch | ForEach-Object { Write-Host $_ }
    if ($taskLaunchExit -ne 0 -or ($taskLaunch -join "`n") -match '(?m)^Error:') { throw 'The player could not open.' }
    Write-Host 'Oriole Player is open in the Android emulator.' -ForegroundColor Green
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
} finally {
    $env:ANDROID_AVD_HOME = $taskPreviousAvd
}
