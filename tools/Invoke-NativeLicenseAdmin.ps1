#Requires -Version 7.2
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Edition,
    [Parameter(Mandatory)][string]$Ledger,
    [Parameter(Mandatory)][ValidateSet('Add','Issue','Renew','Due','Report')][string]$Action,
    [string]$CustomerName,
    [Guid]$InstallationId,
    [string]$CustomerId,
    [string]$LicenseId,
    [ValidateRange(1,365)][int]$Days = 30,
    [ValidateRange(1,10000)][int]$MaxProfiles = 20
)

$ErrorActionPreference = 'Stop'
if (-not [IO.Path]::IsPathFullyQualified($Edition) -or -not [IO.Path]::IsPathFullyQualified($Ledger)) {
    throw 'Edition and ledger paths must be absolute.'
}

$issuer = Join-Path $env:LOCALAPPDATA 'LHM\NativeLicenseIssuer'
$keyFile = Join-Path $issuer 'issuer-private.enc.pem'
$command = $Action.ToLowerInvariant()
$argsForNode = @((Join-Path $PSScriptRoot 'native-license-admin.js'), $Edition, $command, $Ledger)
switch ($command) {
    'add' {
        if ([string]::IsNullOrWhiteSpace($CustomerName) -or $InstallationId -eq [Guid]::Empty) {
            throw 'Add requires a customer name and installation ID.'
        }
        $argsForNode += @($CustomerName, $InstallationId.ToString())
    }
    'issue' {
        if ($CustomerId -cnotmatch '^cust_[a-f0-9]{20}$') { throw 'Issue requires a valid customer ID.' }
        $argsForNode += @($CustomerId, 'starter', '--days', $Days.ToString(), $MaxProfiles.ToString(), $keyFile, 'strict')
    }
    'renew' {
        if ($LicenseId -cnotmatch '^lic_[a-f0-9]{24}$') { throw 'Renew requires a valid license ID.' }
        $argsForNode += @($LicenseId, '--days', $Days.ToString(), $keyFile)
    }
    'due' { $argsForNode += $Days.ToString() }
}

$node = Get-Command node.exe -CommandType Application | Select-Object -First 1
$start = [Diagnostics.ProcessStartInfo]::new($node.Source)
$start.UseShellExecute = $false
foreach ($argument in $argsForNode) { $start.ArgumentList.Add($argument) }
[void]$start.Environment.Remove('LHM_ISSUER_PASSPHRASE')

$raw = $null
$child = $null
try {
    if ($command -in 'issue','renew') {
        $wrapped = [IO.File]::ReadAllBytes((Join-Path $issuer 'passphrase.dpapi'))
        $raw = [Security.Cryptography.ProtectedData]::Unprotect($wrapped,$null,'CurrentUser')
        $start.Environment['LHM_ISSUER_PASSPHRASE'] = [Convert]::ToBase64String($raw)
    }
    $child = [Diagnostics.Process]::Start($start)
    [void]$start.Environment.Remove('LHM_ISSUER_PASSPHRASE')
    $child.WaitForExit()
    if ($child.ExitCode -ne 0) { exit $child.ExitCode }
} finally {
    [void]$start.Environment.Remove('LHM_ISSUER_PASSPHRASE')
    if ($null -ne $raw) { [Array]::Clear($raw,0,$raw.Length) }
    if ($null -ne $child) { $child.Dispose() }
}
