param(
    [switch]$SaveCredential,
    [string]$Mode = '--kaplan-outline'
)

$ErrorActionPreference = 'Stop'
$credentialPath = Join-Path $PSScriptRoot '.kaplan-credential.xml'
if ($SaveCredential) {
    $credential = Get-Credential -Message 'Enter your Kaplan credentials'
    if ($null -eq $credential) { throw 'Credential setup was cancelled.' }
    $credential | Export-Clixml -LiteralPath $credentialPath
    return
}

if (-not (Test-Path -LiteralPath $credentialPath)) {
    throw 'Run .\kaplan.ps1 -SaveCredential once before starting Kaplan.'
}

$credential = Import-Clixml -LiteralPath $credentialPath
$previousUsername = $env:COURSE_USERNAME
$previousPassword = $env:COURSE_PASSWORD
try {
    $env:COURSE_USERNAME = $credential.UserName
    $env:COURSE_PASSWORD = $credential.GetNetworkCredential().Password
    & node (Join-Path $PSScriptRoot 'course.mjs') 'https://home.kaplanlearn.com/dashboard' $Mode
    $kaplanExitCode = $LASTEXITCODE
} finally {
    $env:COURSE_USERNAME = $previousUsername
    $env:COURSE_PASSWORD = $previousPassword
}
exit $kaplanExitCode
