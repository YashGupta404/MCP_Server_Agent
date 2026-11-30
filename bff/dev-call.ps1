# DEV ONLY: call a BFF endpoint as the most recently signed-in user (needs DevTools:Enabled + DevTools:Key in
# user-secrets and one sign-in through the extension after the BFF started with DevTools on).
# Example: .\dev-call.ps1 -Path /api/admin/tenant/identify -Body @{ pageUrl = "https://x.service-now.com/"; pageTitle = "ServiceNow" }
param(
    [Parameter(Mandatory)] [string] $Path,
    [string] $Method = "POST",
    [object] $Body,
    [string] $BaseUrl = "https://localhost:5010"
)
$ErrorActionPreference = "Stop"
$key = (dotnet user-secrets list --project $PSScriptRoot | Where-Object { $_ -like "DevTools:Key = *" }) -replace '^DevTools:Key = ', ''
if (-not $key) { throw "DevTools:Key is not set in the BFF user-secrets." }
$params = @{ Method = $Method; Uri = "$BaseUrl$Path"; Headers = @{ "X-BFF-Dev" = $key } }
if ($Body) { $params.ContentType = "application/json; charset=utf-8"; $params.Body = [Text.Encoding]::UTF8.GetBytes(($Body | ConvertTo-Json -Depth 20)) }
try {
    $response = Invoke-RestMethod @params
    $response | ConvertTo-Json -Depth 20
} catch {
    $detail = $_.ErrorDetails.Message
    Write-Output "HTTP error: $($_.Exception.Message)"
    if ($detail) { Write-Output $detail }
}
