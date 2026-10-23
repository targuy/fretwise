$ErrorActionPreference = 'Stop'
$appDirectory = Split-Path $PSScriptRoot -Parent
Set-Location -LiteralPath $appDirectory
New-Item -ItemType Directory -Path 'artifacts' -Force | Out-Null
$env:RIGSTUDIO_DATA_DIR = Join-Path $appDirectory ('artifacts/choice-ui-' + [guid]::NewGuid().ToString())
$env:RIGSTUDIO_SMOKE_VIEW = 'choices'
$env:ELECTRON_RUN_AS_NODE = $null
& npx tsx scripts/seed-choice-ui.ts
if ($LASTEXITCODE -ne 0) { throw 'Choice UI seed failed.' }
$runtimeExecutable = Join-Path $appDirectory 'node_modules/electron/dist/electron.exe'
$runtimeProcess = Start-Process -FilePath $runtimeExecutable -ArgumentList @('.', '--smoke') -WorkingDirectory $appDirectory -WindowStyle Hidden -Wait -PassThru -RedirectStandardOutput 'artifacts/choice-ui.stdout.log' -RedirectStandardError 'artifacts/choice-ui.stderr.log'
if ($runtimeProcess.ExitCode -ne 0) {
  Get-Content 'artifacts/choice-ui.stderr.log'
  throw ('Choice UI smoke failed: ' + $runtimeProcess.ExitCode)
}
Get-Content 'artifacts/choice-ui-smoke.json'
