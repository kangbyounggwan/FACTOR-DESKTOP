# Offline archive regression. Only operate in this test's private directory.
param([Parameter(Mandatory)][string]$Script)
$ErrorActionPreference = 'Stop'
. $Script
$root = [IO.Path]::GetTempPath()
$base = Join-Path $root ('factor-archive-' + [Guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $base
$file = Join-Path $base 'fixture.exe'
$zip = Join-Path $base 'fixture.zip'
try {
    'old' | Set-Content -LiteralPath $file -Encoding ascii
    # Match Windows' read-only sharing on a running program.
    $handle = [IO.File]::Open($file, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    try { Publish-VerifiedArchive @($file) $zip {} } finally { $handle.Dispose() }
    $old = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
    if ((Get-Content -LiteralPath "$zip.sha256") -ne "$old  fixture.zip") { throw 'Invalid sidecar' }
    'new payload' | Set-Content -LiteralPath $file -Encoding ascii
    foreach ($mode in @('validation', 'locked')) {
        $failed = $false
        $handle = $null
        if ($mode -eq 'locked') { $handle = [IO.File]::OpenRead("$zip.sha256") }
        try {
            Publish-VerifiedArchive @($file) $zip { if ($mode -eq 'validation') { throw 'Build changed' } }
        } catch { $failed = $true } finally { if ($handle) { $handle.Dispose() } }
        if (!$failed -or (Get-FileHash -LiteralPath $zip).Hash -ne $old -or (Get-Content -LiteralPath "$zip.sha256") -ne "$old  fixture.zip") {
            throw "Previous release pair lost after $mode failure"
        }
    }
    Publish-VerifiedArchive @($file) $zip {}
    $new = (Get-FileHash -LiteralPath $zip).Hash.ToLowerInvariant()
    if ($old -eq $new -or (Get-Content -LiteralPath "$zip.sha256") -ne "$new  fixture.zip") { throw 'Replacement failed' }
    if (@(Get-ChildItem -LiteralPath $base -Force).Count -ne 3) { throw 'Unexpected temporary files' }
    Write-Output 'Archive replacement checks passed'
} finally {
    Remove-Item -LiteralPath $file, $zip, "$zip.sha256" -Force -ErrorAction SilentlyContinue
    if (@(Get-ChildItem -LiteralPath $base -Force).Count -eq 0) { Remove-Item -LiteralPath $base }
}
