param(
    [ValidateRange(1024, 65515)][int]$Port = 8780,
    [switch]$NoBrowser
)

& (Join-Path $PSScriptRoot 'start.ps1') -Port $Port -NoBrowser:$NoBrowser -Organizer
if ($LASTEXITCODE) { exit $LASTEXITCODE }
