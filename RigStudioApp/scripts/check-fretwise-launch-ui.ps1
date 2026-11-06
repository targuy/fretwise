$ErrorActionPreference = 'Stop'
$appDirectory = Split-Path $PSScriptRoot -Parent
Set-Location -LiteralPath $appDirectory
$artifactsDirectory = Join-Path $appDirectory 'artifacts'
New-Item -ItemType Directory -Path $artifactsDirectory -Force | Out-Null
$smokeDirectory = Join-Path $artifactsDirectory ('fretwise-launch-ui-' + [guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $smokeDirectory | Out-Null
$previousData = $env:RIGSTUDIO_DATA_DIR
$previousView = $env:RIGSTUDIO_SMOKE_VIEW
$previousNode = $env:ELECTRON_RUN_AS_NODE
try {
  $env:RIGSTUDIO_DATA_DIR = $smokeDirectory
  $env:RIGSTUDIO_SMOKE_VIEW = 'fretwise-launch'
  $env:ELECTRON_RUN_AS_NODE = $null
  $runtimeExecutable = Join-Path $appDirectory 'node_modules/electron/dist/electron.exe'
  $runtimeProcess = Start-Process -FilePath $runtimeExecutable -ArgumentList @('.', '--smoke', 'rigstudio://fretwise/library?title=Startup%20bridge%20QA') -WorkingDirectory $appDirectory -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $smokeDirectory 'stdout.log') -RedirectStandardError (Join-Path $smokeDirectory 'stderr.log')
  $null = $runtimeProcess.Handle
  if (-not $runtimeProcess.WaitForExit(60000)) {
    Stop-Process -Id $runtimeProcess.Id
    throw ('Isolated FretWise launch smoke timed out. Evidence: ' + $smokeDirectory)
  }
  if ($runtimeProcess.ExitCode -ne 0) {
    Get-Content -LiteralPath (Join-Path $smokeDirectory 'stderr.log') -Encoding UTF8
    throw ('FretWise launch UI smoke failed. Evidence: ' + $smokeDirectory)
  }
  $reportPath = Join-Path $smokeDirectory 'fretwise-launch-ui-smoke.json'
  if (-not (Test-Path -LiteralPath $reportPath)) { throw ('Launch smoke hook did not run. Rebuild first. Evidence: ' + $smokeDirectory) }
  Get-Content -LiteralPath $reportPath -Encoding UTF8
} finally {
  $env:RIGSTUDIO_DATA_DIR = $previousData
  $env:RIGSTUDIO_SMOKE_VIEW = $previousView
  $env:ELECTRON_RUN_AS_NODE = $previousNode
}
