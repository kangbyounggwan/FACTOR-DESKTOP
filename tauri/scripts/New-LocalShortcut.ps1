# Set up a development-PC shortcut without copying credentials or installing a service.
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string] $Python,
    [Parameter(Mandatory = $true)][string] $Tls,
    [Parameter(Mandatory = $true)][string] $PublicEnv,
    [Parameter(Mandatory = $true)][string] $ModelEnv,
    [string] $TaskEnv
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Get-LocalLaunchPath {
    param([string] $Value, [bool] $Directory = $false)
    $item = Get-Item -LiteralPath $Value
    if ($item.PSProvider.Name -ne 'FileSystem' -or $item.PSIsContainer -ne $Directory -or
        $item.FullName.StartsWith('\\') -or $item.FullName -match '[%"\r\n]') {
        throw 'Use an existing local path without quotes, percent signs or newlines.'
    }
    return $item.FullName
}

$root = Split-Path -Parent $PSScriptRoot
$version = (Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $root 'package.json') | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Unexpected desktop version.' }

$pythonPath = Get-LocalLaunchPath $Python
if ((Split-Path -Leaf $pythonPath) -ne 'python.exe') { throw 'Supply the local server environment python.exe.' }
$windowless = Get-LocalLaunchPath (Join-Path (Split-Path -Parent $pythonPath) 'pythonw.exe')
$certificates = Get-LocalLaunchPath $Tls $true
$publicPath = Get-LocalLaunchPath $PublicEnv
$modelPath = Get-LocalLaunchPath $ModelEnv
$desktop = Get-LocalLaunchPath (Join-Path $root "artifacts\factor-local-$version\FACTOR Desktop.exe")
$server = Get-LocalLaunchPath (Join-Path $root 'integrations\factor-mes\common_local.py')
$output = Join-Path $root "artifacts\FACTOR Desktop $version - Local.lnk"

# This checks the actual artifact, pinned TLS identity, and an unauthorized
# request. It does not use a model, open the app or log in to an account.
$parameters = @('--tls', $certificates, '--desktop', $desktop, '--public-env', $publicPath, '--model-env', $modelPath)
if ($TaskEnv) {
    $taskPath = Get-LocalLaunchPath $TaskEnv
    $parameters += @('--task-env', $taskPath)
}
& $pythonPath -I -B -X utf8 $server check @parameters
if ($LASTEXITCODE -ne 0) { throw 'The local desktop check failed.' }
$arguments = '-I -B -X utf8 "{0}" run --tls "{1}" --desktop "{2}" --public-env "{3}" --model-env "{4}"' -f $server, $certificates, $desktop, $publicPath, $modelPath
if ($TaskEnv) { $arguments += ' --task-env "{0}"' -f $taskPath }
$shell = New-Object -ComObject WScript.Shell
$link = $shell.CreateShortcut($output)
if ((Test-Path -LiteralPath $output) -and !$link.Arguments.StartsWith(('-I -B -X utf8 "{0}" run ' -f $server))) {
    throw 'A different shortcut is already present at the output path.'
}
$link.TargetPath = $windowless
$link.WorkingDirectory = $root
$link.Arguments = $arguments
$link.IconLocation = "$desktop,0"
$link.Description = "FACTOR Desktop $version - Local chat for this development PC"
$link.Save()
$check = $shell.CreateShortcut($output)
if ($check.TargetPath -ne $windowless -or $check.Arguments -ne $arguments -or $check.WorkingDirectory -ne $root) {
    throw 'The saved shortcut could not be verified.'
}
Write-Output $output
