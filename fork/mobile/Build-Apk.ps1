# Builds the Android app. Usage: Build-Apk.ps1 -Type Debug|Release -Abi x86_64|arm64-v8a -Out <folder> [-Variant development|preview|production]
param(
  [ValidateSet('Debug', 'Release')][string]$Type = 'Debug',
  [ValidateSet('x86_64', 'arm64-v8a')][string]$Abi = 'x86_64',
  [Parameter(Mandatory)][string]$Out,
  [ValidateSet('development', 'preview', 'production')][string]$Variant = $(if ($Type -eq 'Debug') { 'development' } else { 'production' })
)
$ErrorActionPreference = 'Stop'

$jdk = if ($env:T3CODE_FORK_JDK) {
  $env:T3CODE_FORK_JDK
} else {
  $prevPref = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $miseOut = @(& mise where java@temurin-17 2>$null)
    if ($LASTEXITCODE -eq 0 -and $miseOut.Count -gt 0 -and $miseOut[0]) {
      "$($miseOut[0])".Trim()
    } else {
      ''
    }
  } finally {
    $ErrorActionPreference = $prevPref
  }
}
if (-not $jdk -or -not (Test-Path "$jdk\bin\java.exe")) {
  throw "JDK 17 is missing. Set T3CODE_FORK_JDK or install java@temurin-17 with mise. Checked: $jdk"
}

$env:JAVA_HOME = $jdk
$env:PATH = "$jdk\bin;$env:PATH"
$env:EXPO_NO_GIT_STATUS = '1'
$env:T3CODE_MOBILE_UPDATES_ENABLED = '0'
$env:APP_VARIANT = $Variant

$mobile = (Resolve-Path (Join-Path $PSScriptRoot '..\..\apps\mobile')).Path
$initScript = Join-Path $PSScriptRoot 'windows-build.gradle'
$updatesRunner = Join-Path $PSScriptRoot 'create-updates-resources.cjs'
$outDir = (New-Item -ItemType Directory -Force $Out).FullName
$cxxRoot = Join-Path $outDir 'c'
if (git -C $mobile ls-files android) {
  throw 'apps/mobile/android holds tracked files. A clean prebuild would overwrite them.'
}

[Diagnostics.Process]::GetCurrentProcess().PriorityClass = 'BelowNormal'
Push-Location $mobile
try {
  vp exec expo prebuild --clean --platform android --no-install
  if ($LASTEXITCODE) { throw 'Prebuild failed.' }
  Push-Location android
  try {
    .\gradlew.bat --init-script $initScript "-Pt3ForkCxxRoot=$cxxRoot" "-Pt3ForkUpdatesRunner=$updatesRunner" "app:assemble$Type" "-PreactNativeArchitectures=$Abi" '-Pkotlin.compiler.execution.strategy=in-process' --build-cache --no-daemon --max-workers=8
  } finally {
    Pop-Location
  }
  if ($LASTEXITCODE) { throw 'Gradle failed.' }
  $kind = $Type.ToLower()
  Copy-Item "android\app\build\outputs\apk\$kind\app-$kind.apk" (Join-Path $outDir "t3-fork-$Abi-$kind.apk")
} finally {
  Pop-Location
}
