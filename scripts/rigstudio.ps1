<#
.SYNOPSIS
  Launch RigStudio from this repository, rebuilding only what is stale.
.DESCRIPTION
  The packaged HeadRush worker is what actually talks to the Core, in dev runs
  too (electron/main.ts resolves native-dist/headrush-worker). An edit to
  native/worker.py or to src/fretwise is therefore invisible until that
  executable is rebuilt — which is the trap this script exists to close.

  Staleness is decided on content, not timestamps: native-dist/headrush-worker/
  build-manifest.json records a sha256 for every native source input and one for
  the whole src/fretwise tree, and both are recomputed here.

  The renderer and the Electron bundle are compared on modification time against
  dist-electron/main.mjs, which has no manifest.
.PARAMETER Force
  Rebuild the worker and the bundles whatever their state.
.PARAMETER SkipBuild
  Launch what is already built; report staleness without acting on it.
.PARAMETER NoLaunch
  Bring the build up to date and stop.
.PARAMETER Installed
  Start the installed RigStudio instead of this repository's build. Both share
  %APPDATA%\RigStudio, so the rig table, the connection and the uncertainty
  journal are the same either way.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\rigstudio.ps1
  powershell -ExecutionPolicy Bypass -File scripts\rigstudio.ps1 -Force
  powershell -ExecutionPolicy Bypass -File scripts\rigstudio.ps1 -SkipBuild
#>
[CmdletBinding()]
param(
  [switch] $Force,
  [switch] $SkipBuild,
  [switch] $NoLaunch,
  [switch] $Installed
)

$ErrorActionPreference = 'Stop'

$repository = Split-Path -Parent $PSScriptRoot
$app = Join-Path $repository 'RigStudioApp'
$manifest = Join-Path $app 'native-dist/headrush-worker/build-manifest.json'

function Write-Step([string] $message) { Write-Host "==> $message" -ForegroundColor Cyan }

function Get-Sha256([string] $path) {
  # Not Get-FileHash: started from PowerShell 7, Windows PowerShell inherits a
  # PSModulePath under which that function cannot be found.
  $algorithm = [System.Security.Cryptography.SHA256]::Create()
  $stream = [System.IO.File]::OpenRead($path)
  try { return [System.BitConverter]::ToString($algorithm.ComputeHash($stream)).Replace('-', '') }
  finally { $stream.Dispose(); $algorithm.Dispose() }
}

function Test-WorkerStale {
  <# Compare every recorded source digest with the file on disk. #>
  if (-not (Test-Path -LiteralPath $manifest)) { return 'moteur jamais compilé' }
  $record = Get-Content -LiteralPath $manifest -Raw -Encoding UTF8 | ConvertFrom-Json
  foreach ($entry in $record.sourceInputs.PSObject.Properties) {
    $path = Join-Path $app $entry.Name
    if (-not (Test-Path -LiteralPath $path)) { return "source absente : $($entry.Name)" }
    if ((Get-Sha256 $path) -ne $entry.Value.ToUpperInvariant()) {
      return "source modifiée : $($entry.Name)"
    }
  }
  $current = & (Join-Path $app '.pixi/envs/native/python.exe') (Join-Path $app 'scripts/shared-core.py') 2>$null
  if ($LASTEXITCODE -ne 0 -or -not $current) {
    $current = & python (Join-Path $app 'scripts/shared-core.py')
  }
  $shared = $current | ConvertFrom-Json
  if ($shared.sha256 -ne $record.sharedCore.sha256) { return 'moteur partagé src/fretwise modifié' }
  return $null
}

function Test-BundleStale {
  <# The renderer and main bundle carry no manifest: fall back to mtime. #>
  $built = Join-Path $app 'dist-electron/main.mjs'
  if (-not (Test-Path -LiteralPath $built) -or -not (Test-Path -LiteralPath (Join-Path $app 'dist/index.html'))) {
    return 'bundles jamais construits'
  }
  $reference = (Get-Item -LiteralPath $built).LastWriteTimeUtc
  $roots = @('src', 'electron', 'index.html', 'vite.config.ts', 'tsconfig.json', 'package.json') |
    ForEach-Object { Join-Path $app $_ } | Where-Object { Test-Path -LiteralPath $_ }
  $newer = Get-ChildItem -LiteralPath $roots -Recurse -File -ErrorAction SilentlyContinue |
    Where-Object { $_.LastWriteTimeUtc -gt $reference } | Select-Object -First 1
  if ($newer) { return "source plus récente que le bundle : $($newer.Name)" }
  return $null
}

if ($Installed) {
  $executable = Join-Path $env:LOCALAPPDATA 'Programs/RigStudio/RigStudio.exe'
  if (-not (Test-Path -LiteralPath $executable)) { throw "RigStudio installé introuvable : $executable" }
  Write-Step 'Demarrage de RigStudio installe (moteur embarque de l''installeur, pas celui du depot)'
  Start-Process -FilePath $executable
  return
}

$workerReason = if ($SkipBuild -or $Force) { $null } else { Test-WorkerStale }
$bundleReason = if ($SkipBuild -or $Force) { $null } else { Test-BundleStale }

if ($SkipBuild) {
  Write-Step 'Construction ignorée (-SkipBuild)'
  foreach ($reason in @((Test-WorkerStale), (Test-BundleStale)) | Where-Object { $_ }) {
    Write-Warning "Périmé, lancé tel quel : $reason"
  }
}
else {
  Push-Location $app
  try {
    if ($Force -or $workerReason) {
      Write-Step "Compilation du moteur HeadRush embarqué ($(if ($Force) { 'forcée' } else { $workerReason }))"
      pixi run -e native build-native
      if ($LASTEXITCODE -ne 0) { throw 'Compilation du moteur HeadRush échouée.' }
      pixi run -e native verify-native
      if ($LASTEXITCODE -ne 0) { throw 'Vérification du moteur HeadRush échouée.' }
    }
    else { Write-Step 'Moteur HeadRush à jour' }

    if ($Force -or $bundleReason) {
      Write-Step "Construction de l'interface ($(if ($Force) { 'forcée' } else { $bundleReason }))"
      npm run build
      if ($LASTEXITCODE -ne 0) { throw "Construction de l'interface echouee." }
    }
    else { Write-Step 'Interface à jour' }
  }
  finally { Pop-Location }
}

if ($NoLaunch) { Write-Step 'Construction terminée, lancement ignoré (-NoLaunch)'; return }

# `npm start` is `electron .`; starting the binary directly leaves no console to
# close and no npm process between the shell and the app.
$electron = Join-Path $app 'node_modules/electron/dist/electron.exe'
if (-not (Test-Path -LiteralPath $electron)) { throw "Electron absent : exécuter npm install dans $app" }
Write-Step 'Démarrage de RigStudio'
Start-Process -FilePath $electron -ArgumentList '.' -WorkingDirectory $app
