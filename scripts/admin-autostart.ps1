# Optional Windows shortcut/autostart helper (roadmap_v2 V2-5).
# Creates a Start-menu shortcut that launches the admin panel
# (packages/admin/dist/main.js) and registers it for autostart.
param(
  [string]$RepoPath = (Split-Path -Parent $PSScriptRoot)
)
$repo = Resolve-Path -Path $RepoPath
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { Write-Error "node not found in PATH"; exit 1 }
$cmd = Join-Path $repo.Path "packages/admin/dist/main.js"
if (-not (Test-Path $cmd)) { Write-Error "build first: pnpm build"; exit 1 }
$shortcutDir = Join-Path $env:LOCALAPPDATA "Microsoft\Windows\Start Menu\Programs"
$shortcut = Join-Path $shortcutDir "Admin Booking Extranet"
if (-not (Test-Path $shortcut)) { New-Item -ItemType Directory -Force -Path $shortcut | Out-Null }
$ws = New-Object -ComObject WScript.Shell
$icon = (Get-Item $cmd).Path
$workdir = $repo.Path
$shortcutPath = Join-Path $shortcut "AdminBookingExtranet.lnk"
$shortcutObj = $ws.CreateShortcut($shortcutPath)
$shortcutObj.TargetPath = $node
$shortcutObj.Arguments = "`"$cmd`""
$shortcutObj.WorkingDirectory = $workdir
$shortcutObj.IconLocation = "$icon,0"
$shortcutObj.Save()
Write-Host "Created shortcut: $shortcutPath"
Write-Host "Run it to start the admin panel (http://127.0.0.1:8765)."
