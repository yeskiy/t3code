# Signs a release APK. Usage: Sign-Apk.ps1 -Apk <file> -Keystore <file> -PasswordFile <file> -Out <file>
param(
  [Parameter(Mandatory)][string]$Apk,
  [Parameter(Mandatory)][string]$Keystore,
  [Parameter(Mandatory)][string]$PasswordFile,
  [Parameter(Mandatory)][string]$Out
)
$ErrorActionPreference = 'Stop'

$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
foreach ($file in $Keystore, $PasswordFile) {
  if ((Resolve-Path $file).Path.StartsWith($repo, 'OrdinalIgnoreCase')) { throw 'Keep the signing key outside the repository.' }
}

$sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { Join-Path $env:LOCALAPPDATA 'Android\Sdk' }
$env:JAVA_HOME = if ($env:T3CODE_FORK_JDK) { $env:T3CODE_FORK_JDK } else { (& mise where java@temurin-17).Trim() }
$tool = Get-ChildItem (Join-Path $sdk 'build-tools') -Directory | Sort-Object { [version]$_.Name } |
  Select-Object -Last 1 | ForEach-Object { Join-Path $_.FullName 'apksigner.bat' }

& $tool sign --ks $Keystore --ks-key-alias t3fork --ks-pass "file:$PasswordFile" --out $Out $Apk
if ($LASTEXITCODE) { throw 'Signing failed.' }
$report = & $tool verify --verbose --print-certs $Out
if ($LASTEXITCODE) { throw 'The signature is not valid.' }
# T3 signs its template with the public debug key, and anyone can replace such an app.
if ($report -match 'CN=Android Debug') { throw 'The APK has the debug certificate.' }
$report | Select-String 'Verified using|certificate SHA-256'
"File SHA-256: $((Get-FileHash $Out -Algorithm SHA256).Hash)"
