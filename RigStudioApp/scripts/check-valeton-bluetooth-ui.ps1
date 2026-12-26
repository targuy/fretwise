param([switch]$FinalizationFailure, [ValidateSet('', 'success', 'rollback', 'uncertain', 'finalization', 'rollback-finalization')][string]$SaveOutcome = '')
$ErrorActionPreference = 'Stop'
$appDirectory = Split-Path $PSScriptRoot -Parent
Set-Location -LiteralPath $appDirectory
$artifactsDirectory = Join-Path $appDirectory 'artifacts'
New-Item -ItemType Directory -Path $artifactsDirectory -Force | Out-Null
$smokeDirectory = Join-Path $artifactsDirectory ('valeton-bluetooth-ui-' + [guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $smokeDirectory | Out-Null
$previousData = $env:RIGSTUDIO_DATA_DIR
$previousView = $env:RIGSTUDIO_SMOKE_VIEW
$previousNode = $env:ELECTRON_RUN_AS_NODE
$previousFinalization = $env:RIGSTUDIO_BLE_SMOKE_FINALIZATION
$previousSaveOutcome = $env:RIGSTUDIO_BLE_SMOKE_SAVE_OUTCOME
try {
  $env:RIGSTUDIO_DATA_DIR = $smokeDirectory
  $env:RIGSTUDIO_SMOKE_VIEW = 'valeton-bluetooth'
  $env:ELECTRON_RUN_AS_NODE = $null
  $env:RIGSTUDIO_BLE_SMOKE_FINALIZATION = if ($FinalizationFailure) { '1' } else { $null }
  $env:RIGSTUDIO_BLE_SMOKE_SAVE_OUTCOME = if ($SaveOutcome) { $SaveOutcome } else { $null }
  $runtimeExecutable = Join-Path $appDirectory 'node_modules/electron/dist/electron.exe'
  $runtimeProcess = Start-Process -FilePath $runtimeExecutable -ArgumentList @('.', '--smoke') -WorkingDirectory $appDirectory -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $smokeDirectory 'stdout.log') -RedirectStandardError (Join-Path $smokeDirectory 'stderr.log')
  $null = $runtimeProcess.Handle
  if (-not $runtimeProcess.WaitForExit(120000)) {
    Stop-Process -Id $runtimeProcess.Id
    throw ('Isolated Bluetooth UI smoke timed out. Evidence: ' + $smokeDirectory)
  }
  if ($runtimeProcess.ExitCode -ne 0) {
    Get-Content -LiteralPath (Join-Path $smokeDirectory 'stderr.log') -Encoding UTF8
    throw ('Bluetooth UI smoke failed. Evidence: ' + $smokeDirectory)
  }
  $reportPath = Join-Path $smokeDirectory 'valeton-bluetooth-ui-smoke.json'
  if (-not (Test-Path -LiteralPath $reportPath)) { throw ('Smoke hook did not run. Evidence: ' + $smokeDirectory) }
  Get-Content -LiteralPath $reportPath -Encoding UTF8
} finally {
  $env:RIGSTUDIO_DATA_DIR = $previousData
  $env:RIGSTUDIO_SMOKE_VIEW = $previousView
  $env:ELECTRON_RUN_AS_NODE = $previousNode
  $env:RIGSTUDIO_BLE_SMOKE_FINALIZATION = $previousFinalization
  $env:RIGSTUDIO_BLE_SMOKE_SAVE_OUTCOME = $previousSaveOutcome
}
