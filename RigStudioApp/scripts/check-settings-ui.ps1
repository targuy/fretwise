# Isolated Windows Electron smoke. Never opens the personal library or a device transport.
$ErrorActionPreference = 'Stop'
$appDirectory = Split-Path $PSScriptRoot -Parent
Set-Location -LiteralPath $appDirectory
New-Item -ItemType Directory -Path 'artifacts' -Force | Out-Null
$env:RIGSTUDIO_DATA_DIR = Join-Path $appDirectory ('artifacts/settings-ui-' + [guid]::NewGuid().ToString())
$env:RIGSTUDIO_SMOKE_VIEW = 'languages'
$env:ELECTRON_RUN_AS_NODE = $null
$runtimeExecutable = Join-Path $appDirectory 'node_modules/electron/dist/electron.exe'
$runtimeProcess = Start-Process -FilePath $runtimeExecutable -ArgumentList @('.', '--smoke') -WorkingDirectory $appDirectory -WindowStyle Hidden -Wait -PassThru -RedirectStandardOutput 'artifacts/settings-ui.stdout.log' -RedirectStandardError 'artifacts/settings-ui.stderr.log'
if ($runtimeProcess.ExitCode -ne 0) {
    Get-Content 'artifacts/settings-ui.stderr.log'
    throw "Settings UI smoke exited with code $($runtimeProcess.ExitCode)"
}
Get-Content 'artifacts/settings-ui-smoke.json'
