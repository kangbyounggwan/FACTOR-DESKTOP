param([switch]$Site)
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
. .\scripts\dev-env.ps1
# The version comes from package.json; report.mjs refuses a release whose version files disagree.
$version = (Get-Content -LiteralPath 'package.json' -Raw -Encoding UTF8 | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'package.json version is not a release version' }
$folder = if ($Site) { 'seohan' } else { 'verify' }
$dir = Join-Path (Get-Location) "artifacts\$folder-$version"
$exe = Join-Path $dir 'FACTOR Seohan Verify.exe'
$setup = Join-Path $dir "FACTOR Seohan Verify_${version}_x64-setup.exe"
node scripts/report.mjs --verify-manifest $dir
if ($LASTEXITCODE -ne 0) { throw 'Release build manifest validation failed; rebuild desktop:verify' }
$manifest = Get-Content -LiteralPath "$dir\build-manifest.json" -Raw -Encoding UTF8 | ConvertFrom-Json
if ([bool]$manifest.site -ne $Site.IsPresent) { throw 'Wrong Seohan site profile' }
if ($env:FACTOR_7ZIP -or (Get-Command 7z.exe -ErrorAction SilentlyContinue)) {
    node scripts/installer.mjs $dir
    if ($LASTEXITCODE -ne 0) { throw 'Installer payload comparison failed' }
} else {
    Write-Warning 'Installer payload was not extracted. Set FACTOR_7ZIP to a full 7z.exe path to compare it.'
}
# Bounded self-test: a hung or dialog-blocked process must not stall packaging.
$info = New-Object System.Diagnostics.ProcessStartInfo
$info.FileName = $exe
$info.Arguments = '--check-mcp'
$info.UseShellExecute = $false
$info.CreateNoWindow = $true
$test = [System.Diagnostics.Process]::Start($info)
try {
    if (-not $test.WaitForExit(60000)) {
        try { $test.Kill() } catch {}
        throw 'MCP self-test did not finish within 60 seconds'
    }
    if ($test.ExitCode -ne 0) { throw "MCP self-test failed with exit code $($test.ExitCode)" }
} finally { $test.Dispose() }
if ($Site) {
    $info.Arguments = "--check-site-profile $($manifest.profile)"
    $test = [System.Diagnostics.Process]::Start($info)
    try {
        if (-not $test.WaitForExit(15000)) { $test.Kill(); throw 'Site profile verification timed out' }
        if ($test.ExitCode -ne 0) { throw 'Embedded Seohan profile mismatch' }
    } finally { $test.Dispose() }
}
node scripts/notices.mjs $dir
if ($LASTEXITCODE -ne 0) { throw 'Notice generation failed' }
node scripts/report.mjs --verify-manifest $dir
if ($LASTEXITCODE -ne 0) { throw 'Release outputs or sources changed during packaging' }
$files = @($exe, $setup, "$dir\build-manifest.json", "$dir\START.html", "$dir\NOTICE.txt")
$sum = { param($path) (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant() + '  ' + [IO.Path]::GetFileName($path) }
$checksums = @($files | ForEach-Object { & $sum $_ })
$checksums | Set-Content -LiteralPath "$dir\SHA256SUMS.txt" -Encoding ascii
$files += "$dir\SHA256SUMS.txt"
$label = if ($Site) { 'Site' } else { 'Verify' }
$zip = Join-Path (Get-Location) "artifacts\FACTOR-Seohan-$label-$version-win-x64.zip"
. .\scripts\verify-archive.ps1
Publish-VerifiedArchive -Files $files -Destination $zip -Recheck {
    node scripts/report.mjs --verify-manifest $dir
    if ($LASTEXITCODE -ne 0) { throw 'Release outputs or sources changed during compression' }
    foreach ($item in $files[0..($checksums.Count - 1)]) {
        $line = & $sum $item
        if ($checksums -cnotcontains $line) { throw 'Release file changed during compression' }
    }
}
if ($Site) {
    $portable = Join-Path (Get-Location) "artifacts\FACTOR-Seohan-Chat-$version-Portable.zip"
    $portableFiles = @($exe, "$dir\NOTICE.txt", "$dir\START.html")
    $portableSums = @($portableFiles | ForEach-Object { & $sum $_ })
    $portableSums | Set-Content -LiteralPath "$dir\PORTABLE-SHA256.txt" -Encoding ascii
    $portableFiles += "$dir\PORTABLE-SHA256.txt"
    Publish-VerifiedArchive -Files $portableFiles -Destination $portable -Recheck {
        node scripts/report.mjs --verify-manifest $dir
        if ($LASTEXITCODE -ne 0) { throw 'Release changed during portable packaging' }
        foreach ($path in $portableFiles[0..2]) {
            if ($portableSums -cnotcontains (& $sum $path)) { throw 'Portable checksum mismatch' }
        }
    }
}
