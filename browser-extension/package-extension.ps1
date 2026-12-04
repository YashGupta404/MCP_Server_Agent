<#
.SYNOPSIS
    Builds the shareable extension zip for the hosted demo.

.DESCRIPTION
    Copies the extension (manifest, src, built Angular app in ng/) and, in the copy only:
      * adds the fixed "key" from extension-key.txt, so every install has the same extension ID and one
        IAM redirect URI (https://<id>.chromiumapp.org/) works for everyone;
      * points ng/configs.json at the hosted BFF and adds that host to host_permissions.
    Your own unpacked dev copy (and its ID) is not changed.

.EXAMPLE
    .\package-extension.ps1           # uses the current ng/ build -> dist\hix-extension.zip
    .\package-extension.ps1 -Build    # runs the Angular build first
#>
param(
    [string]$BffBaseUrl = "https://oifsdev.hyland.com/hix",
    [string]$OutFile = "$PSScriptRoot\dist\hix-extension.zip",
    [switch]$Build
)

$ErrorActionPreference = "Stop"

if ($Build) {
    Push-Location "$PSScriptRoot\..\agent-ng"
    try { npm run build; if ($LASTEXITCODE) { throw "Angular build failed." } } finally { Pop-Location }
}
if (-not (Test-Path "$PSScriptRoot\ng\index.html")) { throw "ng\index.html is missing. Run with -Build (or 'npm run build' in agent-ng)." }

$stage = Join-Path $env:TEMP "hix-extension-package"
Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory $stage | Out-Null
Copy-Item "$PSScriptRoot\manifest.json" $stage
Copy-Item "$PSScriptRoot\src", "$PSScriptRoot\ng" $stage -Recurse

# PowerShell 5.1's UTF8 encoding adds a BOM, which JSON readers may reject.
$utf8 = New-Object System.Text.UTF8Encoding $false

$key = (Get-Content "$PSScriptRoot\extension-key.txt" -Raw).Trim()
$manifest = Get-Content "$stage\manifest.json" -Raw | ConvertFrom-Json
$manifest | Add-Member -NotePropertyName key -NotePropertyValue $key -Force
$origin = ([Uri]$BffBaseUrl).GetLeftPart([UriPartial]::Authority) + "/*"
if ($manifest.host_permissions -notcontains $origin) { $manifest.host_permissions = @($manifest.host_permissions) + $origin }
[IO.File]::WriteAllText("$stage\manifest.json", ($manifest | ConvertTo-Json -Depth 20), $utf8)

$config = Get-Content "$stage\ng\configs.json" -Raw | ConvertFrom-Json
$config.bffBaseUrl = $BffBaseUrl.TrimEnd('/')
$config.idpEnabled = $false
$config.defaultLoginHint = ""
[IO.File]::WriteAllText("$stage\ng\configs.json", ($config | ConvertTo-Json -Depth 20), $utf8)

New-Item -ItemType Directory (Split-Path $OutFile) -Force | Out-Null
Remove-Item $OutFile -ErrorAction SilentlyContinue
# Entries are added one by one because Windows PowerShell's ZipFile writes '\' separators (breaks non-Windows unzip).
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::Open($OutFile, 'Create')
try {
    Get-ChildItem $stage -Recurse -File | ForEach-Object {
        $name = $_.FullName.Substring($stage.Length + 1).Replace('\', '/')
        [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $name) | Out-Null
    }
} finally { $zip.Dispose() }
Remove-Item $stage -Recurse -Force

# Chrome's extension ID: first 128 bits of SHA-256(public key), each hex digit mapped to a-p.
$hash = [Security.Cryptography.SHA256]::Create().ComputeHash([Convert]::FromBase64String($key))
$id = -join ($hash[0..15] | ForEach-Object { [char](97 + ($_ -shr 4)); [char](97 + ($_ -band 15)) })
"Packaged:          $OutFile"
"BFF address:       $($config.bffBaseUrl)"
"Extension ID:      $id"
"IAM redirect URI:  https://$id.chromiumapp.org/"
