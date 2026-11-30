# DEV ONLY: timing checks for the config screen (mentor: <= 20 s on the config screen). Writes $env:TEMP\hix-timing.txt
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
$out = "$env:TEMP\hix-timing.txt"
"" | Set-Content $out
function Log($text) { Add-Content $out $text; Write-Output $text }
function Timed($label, [scriptblock]$call) {
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $result = & $call
    Log ("{0,-48} {1,6:N1}s" -f $label, $sw.Elapsed.TotalSeconds)
    return $result
}
$system = "OnBase9714_Integrations_Agent"

$cat = Timed "catalog (cached)" { (.\dev-call.ps1 -Path /api/admin/catalog -Body @{ system = $system }) -join "`n" | ConvertFrom-Json }
Log ("  doctypes={0} queries={1}" -f @($cat.doctypes).Count, @($cat.queries).Count)

$tenant = Timed "A1 identify tenant" { (.\dev-call.ps1 -Path /api/admin/tenant/identify -Body @{ pageUrl = "https://orgfarm-478ec77104-dev-ed.develop.lightning.force.com/lightning/r/Account/001gK00001KbuonQAB/view"; pageTitle = "Health Systems | Account | Salesforce" }) -join "`n" | ConvertFrom-Json }
Log ("  {0} {1} {2}%" -f $tenant.lob, $tenant.hostName, $tenant.confidence)

$prep = Timed "prepare Account (A2 -> A3/A4)" {
    (.\dev-call.ps1 -Path /api/admin/prepare -Body @{ lob = "salesforce"; businessObjects = @(@{ label = "Account"; value = "account"; custom = $false }); systems = @($system); solutions = @{} }) -join "`n" | ConvertFrom-Json
}
foreach ($d in $prep.solutions.$system.businessObjects.account.documentTypes) {
    Log ("  {0}: match {1} import {2} view {3} ({4})" -f $d.documentTypeName, $d.matchConfidence, $d.importConfidence, $d.viewConfidence, $d.queryName)
}
Log ("  BFF seconds: {0}" -f $prep.seconds)

$profiles = (.\dev-call.ps1 -Method GET -Path /api/admin/profiles) -join "`n" | ConvertFrom-Json
$p = @($profiles)[0]
$saved = Timed "save profile (returns before UCEB write)" { (.\dev-call.ps1 -Path /api/admin/profiles -Body $p) -join "`n" | ConvertFrom-Json }
Log ("  applied state: {0}" -f (($saved.profile.applied.PSObject.Properties | ForEach-Object { "$($_.Name) pending=$($_.Value.pending) ok=$($_.Value.ok)" }) -join "; "))
$sw = [Diagnostics.Stopwatch]::StartNew()
do {
    Start-Sleep 2
    $now = @((.\dev-call.ps1 -Method GET -Path "/api/admin/profiles/$($p.id)") -join "`n" | ConvertFrom-Json)[0]
    $pending = @($now.applied.PSObject.Properties | Where-Object { $_.Value.pending }).Count
} while ($pending -gt 0 -and $sw.Elapsed.TotalSeconds -lt 180)
Log ("{0,-48} {1,6:N1}s" -f "background UCEB write finished", $sw.Elapsed.TotalSeconds)
Log ("  result: {0}" -f (($now.applied.PSObject.Properties | ForEach-Object { "$($_.Name) ok=$($_.Value.ok) $($_.Value.error)" }) -join "; "))
