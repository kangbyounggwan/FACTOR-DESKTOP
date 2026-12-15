param([Parameter(Mandatory)][string]$Python)
$ErrorActionPreference='Stop'
$root=(Resolve-Path "$PSScriptRoot/../..").Path
. "$root/scripts/verify-archive.ps1"
Push-Location $root
try {
    $version=(Get-Content package.json -Encoding utf8 -Raw | ConvertFrom-Json).version
    $dir=Join-Path $root "artifacts/seohan-pc-$version"
    $target=Join-Path $root "artifacts/Seohan-PC/Seohan-Desktop-PC-$version.zip"
    $check={
        & node --input-type=module -e "import {sourceFingerprint,sha256} from './scripts/report.mjs';import {readFileSync} from 'node:fs';const d='artifacts/seohan-pc-$version/';const m=JSON.parse(readFileSync(d+'build-manifest.json','utf8'));if(m.sourceFingerprint!==sourceFingerprint()||m.version!=='$version'||m.fieldPC!==true||Object.entries(m.outputs).some(([name,h])=>sha256(d+name)!==h))throw Error('Build inputs changed')"
        if ($LASTEXITCODE) {throw 'Mismatched desktop artifacts'}
    }
    & $check
    & node tests/field-pc.mjs --package-only
    if ($LASTEXITCODE) {throw 'Profile or local MCP failed'}
    & node scripts/notices.mjs $dir
    if ($LASTEXITCODE) {throw 'Missing desktop notices'}
    & $Python -B -I "$PSScriptRoot/notice.py" "$dir/NOTICE-PC.txt"
    if ($LASTEXITCODE) {throw 'Missing dependency notices'}
    $manifest=Get-Content -LiteralPath "$dir/build-manifest.json" -Encoding utf8 -Raw | ConvertFrom-Json
    $guide=if ($manifest.localReport -eq $true) { 'onsite-local.txt' } else { 'onsite.txt' }
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $guide) -Destination "$dir/START-PC.txt"
    $names='FACTOR Seohan PC.exe','FACTOR Seohan Data.exe','NOTICE-PC.txt','START-PC.txt'
    $inputs=@($names | ForEach-Object {Join-Path $dir $_})
    $inputs | ForEach-Object { ((Get-FileHash -LiteralPath $_).Hash.ToLowerInvariant()+'  '+[IO.Path]::GetFileName($_)) } | Set-Content -Encoding ascii "$dir/SHA256SUMS"
    Publish-VerifiedArchive -Files ($inputs+@("$dir/SHA256SUMS")) -Destination $target -Recheck $check
} finally { Pop-Location }
