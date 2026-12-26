$ErrorActionPreference = 'Stop'
$appDirectory = Split-Path $PSScriptRoot -Parent
Set-Location -LiteralPath $appDirectory
$artifactsDirectory = Join-Path $appDirectory 'artifacts'
New-Item -ItemType Directory -Path $artifactsDirectory -Force | Out-Null
$smokeDirectory = Join-Path $artifactsDirectory ('adaptation-actions-ui-' + [guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $smokeDirectory | Out-Null
$variables = @('RIGSTUDIO_DATA_DIR', 'RIGSTUDIO_SMOKE_VIEW', 'ELECTRON_RUN_AS_NODE', 'FRETWISE_CONFIG_DIR', 'FRETWISE_RIG_AI_SECRETS_FILE', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY')
$previous = @{}
foreach ($variable in $variables) { $previous[$variable] = [Environment]::GetEnvironmentVariable($variable, 'Process') }
try {
  $env:RIGSTUDIO_DATA_DIR = $smokeDirectory
  $env:RIGSTUDIO_SMOKE_VIEW = 'adaptation-actions'
  $env:FRETWISE_CONFIG_DIR = $smokeDirectory
  $env:FRETWISE_RIG_AI_SECRETS_FILE = Join-Path $smokeDirectory 'unused-synthetic-secrets.json'
  $env:OPENAI_API_KEY = $null
  $env:ANTHROPIC_API_KEY = $null
  $env:ELECTRON_RUN_AS_NODE = $null
  $runtimeExecutable = Join-Path $appDirectory 'node_modules/electron/dist/electron.exe'
  $runtimeProcess = Start-Process -FilePath $runtimeExecutable -ArgumentList @('.', '--smoke') -WorkingDirectory $appDirectory -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $smokeDirectory 'stdout.log') -RedirectStandardError (Join-Path $smokeDirectory 'stderr.log')
  $null = $runtimeProcess.Handle
  if (-not $runtimeProcess.WaitForExit(180000)) {
    Stop-Process -Id $runtimeProcess.Id
    throw ('Adaptation actions UI smoke timed out. Evidence: ' + $smokeDirectory)
  }
  if ($runtimeProcess.ExitCode -ne 0) {
    Get-Content -LiteralPath (Join-Path $smokeDirectory 'stderr.log') -Encoding UTF8
    throw ('Adaptation actions UI smoke failed. Evidence: ' + $smokeDirectory)
  }
  $reportPath = Join-Path $smokeDirectory 'adaptation-actions-ui-smoke.json'
  if (-not (Test-Path -LiteralPath $reportPath)) { throw ('Smoke hook did not run; rebuild main first. Evidence: ' + $smokeDirectory) }
  Get-Content -LiteralPath $reportPath -Encoding UTF8
} finally {
  foreach ($variable in $variables) { [Environment]::SetEnvironmentVariable($variable, $previous[$variable], 'Process') }
}
