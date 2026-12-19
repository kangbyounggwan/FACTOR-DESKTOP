# 이전 빌드를 지우고 최신 빌드만 남긴다.
#
#   powershell -ExecutionPolicy Bypass -File scripts\clean-releases.ps1
#
# 지울 목록과 남길 빌드를 보여 주고 물어본 뒤 휴지통으로 옮긴다.
#   -Preview        목록만 보여 주고 끝낸다
#   -AllWorktrees   이 저장소의 다른 작업 폴더에 있는 artifacts 도 정리한다
#   -Permanent      휴지통을 거치지 않고 바로 지운다
#   -Yes            묻지 않고 지운다
#   -Artifacts      정리할 artifacts 폴더를 직접 지정한다
#
# 지우는 것
#   - build-manifest.json 이 있는 빌드 폴더 가운데 제품마다 가장 최근 것이 아닌 것
#   - 남긴 빌드 폴더 안에 이름을 바꿔 둔 옛 실행 파일 (FACTOR Desktop.0.10.5-1c19134.exe 등)
#   - 배포 압축 파일(…-버전-win-x64.zip) 가운데 종류마다 가장 높은 버전이 아닌 것
#   - 지운 빌드를 가리키던 artifacts 안의 바로가기
# 그 밖의 파일과 폴더(문서 · 화면 · 원본 압축 등)는 건드리지 않는다.
#
# 남길 빌드의 실행 파일이 빌드 정보의 지문과 다르면 그 폴더에서는 아무것도 지우지 않는다.
# 실행 중인 빌드와 바탕 화면 · 시작 메뉴 · 작업 표시줄 바로가기가 쓰는 빌드는 남긴다.
[CmdletBinding()]
param(
    [switch] $Preview,
    [switch] $AllWorktrees,
    [switch] $Permanent,
    [switch] $Yes,
    [string[]] $Artifacts,
    [string[]] $ShortcutFolders = @(
        [Environment]::GetFolderPath('Desktop'),
        [Environment]::GetFolderPath('Programs'),
        [Environment]::GetFolderPath('CommonDesktopDirectory'),
        (Join-Path $env:APPDATA 'Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar')
    )
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$Manifest = 'build-manifest.json'
$Products = @{ cloud = 'FACTOR Desktop'; seohan = '서한 PC' }

function Get-Field {
    param($Object, [string] $Name)
    if ($null -eq $Object) { return $null }
    $field = $Object.PSObject.Properties[$Name]
    if ($field) { return $field.Value }
    return $null
}
function Test-Link {
    param([IO.FileSystemInfo] $Item)
    return [bool]($Item.Attributes -band [IO.FileAttributes]::ReparsePoint)
}
function Get-Size {
    param([IO.FileSystemInfo] $Item)
    if ($Item -is [IO.FileInfo]) { return $Item.Length }
    $sum = [long] 0
    foreach ($one in Get-ChildItem -LiteralPath $Item.FullName -Force) {
        if (Test-Link $one) { continue }
        $sum += Get-Size $one
    }
    return $sum
}
# 폴더 안 어디든 링크가 있는지. 링크를 따라가면 바깥 파일이 지워질 수 있다.
function Test-Inner {
    param([IO.DirectoryInfo] $Folder)
    foreach ($one in Get-ChildItem -LiteralPath $Folder.FullName -Force) {
        if (Test-Link $one) { return $true }
        if ($one -is [IO.DirectoryInfo] -and (Test-Inner $one)) { return $true }
    }
    return $false
}
function Format-Size {
    param([long] $Bytes)
    if ($Bytes -ge 1GB) { return '{0:N2} GB' -f ($Bytes / 1GB) }
    return '{0:N1} MB' -f ($Bytes / 1MB)
}

function Get-Roots {
    if ($Artifacts) { $found = $Artifacts }
    else {
        $here = Split-Path -Parent $PSScriptRoot
        $trees = @($here)
        if ($AllWorktrees) {
            # git 은 한글 경로를 UTF-8 로 적는다.
            $before = [Console]::OutputEncoding
            try {
                try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }
                $lines = @(& git -C $here --no-optional-locks worktree list --porcelain)
                if ($LASTEXITCODE -ne 0) { throw '작업 폴더 목록을 읽지 못했습니다 (git worktree list).' }
            }
            finally { try { [Console]::OutputEncoding = $before } catch { } }
            $trees += @($lines | Where-Object { $_ -like 'worktree *' } | ForEach-Object { $_.Substring(9).Trim() })
        }
        $found = @($trees | ForEach-Object { Join-Path $_ 'artifacts' } | Where-Object { Test-Path -LiteralPath $_ -PathType Container })
    }
    $seen = @{}
    foreach ($path in $found) {
        $item = Get-Item -LiteralPath $path -Force
        if (-not $item.PSIsContainer -or $item.PSProvider.Name -ne 'FileSystem' -or $item.Name -ne 'artifacts' -or (Test-Link $item)) {
            throw "artifacts 폴더가 아닙니다: $path"
        }
        if (-not $seen.ContainsKey($item.FullName.ToLowerInvariant())) {
            $seen[$item.FullName.ToLowerInvariant()] = $true
            $item
        }
    }
}

# 빌드 폴더 하나. 빌드 정보를 읽을 수 없으면 빌드로 보지 않는다.
function Read-Build {
    param([IO.DirectoryInfo] $Folder)
    $file = Join-Path $Folder.FullName $Manifest
    if ((Test-Link $Folder) -or -not (Test-Path -LiteralPath $file -PathType Leaf)) { return }
    try { $info = Get-Content -Raw -Encoding UTF8 -LiteralPath $file | ConvertFrom-Json } catch { return }
    $version = [version] '0.0'
    $built = [datetime]::MinValue
    if (-not [version]::TryParse([string](Get-Field $info 'version'), [ref] $version)) { return }
    $style = [Globalization.DateTimeStyles]::AdjustToUniversal -bor [Globalization.DateTimeStyles]::AssumeUniversal
    $said = Get-Field $info 'built'
    if ($said -is [datetime]) { $built = $said.ToUniversalTime() }
    elseif (-not [datetime]::TryParse([string] $said, [Globalization.CultureInfo]::InvariantCulture, $style, [ref] $built)) { return }
    $track = [string](Get-Field $info 'track')
    $product = if ($Folder.Name -like 'verify*') { '서한 검증' } elseif ($Products.ContainsKey($track)) { $Products[$track] } else { $track }
    [pscustomobject]@{
        Folder = $Folder; Version = $version; Built = $built; Product = $product
        Outputs = Get-Field $info 'outputs'
    }
}
# 남길 빌드의 실행 파일이 빌드할 때의 파일 그대로인지 본다.
function Test-Build {
    param($Build)
    $programs = @(Get-ChildItem -LiteralPath $Build.Folder.FullName -File -Filter '*.exe' | Where-Object { $_.Length -gt 0 })
    if (-not $programs) { return $false }
    if ($null -eq $Build.Outputs) { return $true }
    foreach ($output in $Build.Outputs.PSObject.Properties) {
        $path = Join-Path $Build.Folder.FullName $output.Name
        if ($output.Value -isnot [string] -or $output.Value -notmatch '^[0-9a-f]{64}$') { continue }
        if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { return $false }
        if ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $output.Value) { return $false }
    }
    return $true
}

# 바로가기가 여는 대상 · 인수 · 아이콘을 한 줄로.
function Read-Shortcuts {
    param([string[]] $Folders)
    $shell = New-Object -ComObject WScript.Shell
    foreach ($folder in $Folders) {
        if (-not $folder -or -not (Test-Path -LiteralPath $folder -PathType Container)) { continue }
        foreach ($file in Get-ChildItem -LiteralPath $folder -Filter '*.lnk' -File -ErrorAction SilentlyContinue) {
            try { $link = $shell.CreateShortcut($file.FullName) } catch { continue }
            [pscustomobject]@{ File = $file; Text = ('{0} {1} {2}' -f $link.TargetPath, $link.Arguments, $link.IconLocation) }
        }
    }
}
function Test-Mentions {
    param([string] $Text, [string] $Path)
    $at = $Text.IndexOf($Path, [StringComparison]::OrdinalIgnoreCase)
    # 경로가 거기서 끝나야 한다: factor-0.1 은 factor-0.10 이 아니다.
    while ($at -ge 0) {
        $next = $at + $Path.Length
        if ($next -ge $Text.Length -or $Text[$next] -in @('\', '/', '"', ',', ' ')) { return $true }
        $at = $Text.IndexOf($Path, $next, [StringComparison]::OrdinalIgnoreCase)
    }
    return $false
}

$running = @(Get-Process -ErrorAction SilentlyContinue | ForEach-Object { try { $_.Path } catch { } } | Where-Object { $_ } | Sort-Object -Unique)
$outside = @(Read-Shortcuts $ShortcutFolders)
# 지우면 안 되는 이유. 없으면 빈 값.
function Get-Hold {
    param([string] $Path)
    if ($running | Where-Object { Test-Mentions $_ $Path }) { return '실행 중' }
    $by = $outside | Where-Object { Test-Mentions $_.Text $Path } | Select-Object -First 1
    if ($by) { return "바로가기 '$($by.File.BaseName)'에서 사용" }
    return ''
}

$drop = New-Object Collections.Generic.List[object]
function Add-Drop {
    param([IO.FileSystemInfo] $Item, [string] $What)
    $drop.Add([pscustomobject]@{ Item = $Item; What = $What; Size = (Get-Size $Item) })
}

$roots = @(Get-Roots)
if (-not $roots) { Write-Host '정리할 artifacts 폴더가 없습니다.'; exit 0 }
$refused = $false
foreach ($root in $roots) {
    Write-Host ''
    Write-Host $root.FullName -ForegroundColor Cyan
    $children = @(Get-ChildItem -LiteralPath $root.FullName -Force)
    $builds = @($children | Where-Object { $_.PSIsContainer } | ForEach-Object { Read-Build $_ })
    $keep = @(); $old = @()
    foreach ($group in @($builds | Group-Object Product)) {
        $sorted = @($group.Group | Sort-Object Built, Version -Descending)
        $keep += $sorted[0]
        if ($sorted.Count -gt 1) { $old += $sorted[1..($sorted.Count - 1)] }
    }
    $broken = @($keep | Where-Object { -not (Test-Build $_) })
    if ($broken) {
        foreach ($build in $broken) { Write-Host "  최신 빌드를 확인할 수 없음: $($build.Folder.Name) · 이 폴더에서는 아무것도 지우지 않음" -ForegroundColor Red }
        $refused = $true
        continue
    }
    $first = $drop.Count
    $stays = @()
    foreach ($build in $keep) { $stays += [pscustomobject]@{ Build = $build; Why = '최신' } }
    foreach ($build in $old) {
        $hold = if (Test-Inner $build.Folder) { '안에 링크가 있어 건너뜀' } else { Get-Hold $build.Folder.FullName }
        if ($hold) { $stays += [pscustomobject]@{ Build = $build; Why = $hold } }
        else { Add-Drop $build.Folder "$($build.Product) $($build.Version) · $($build.Built.ToLocalTime().ToString('yyyy-MM-dd HH:mm'))" }
    }
    foreach ($stay in $stays) {
        $build = $stay.Build
        Write-Host ('  남김  {0} · {1} {2} · {3} · {4}' -f $build.Folder.Name, $build.Product, $build.Version, $build.Built.ToLocalTime().ToString('yyyy-MM-dd HH:mm'), $stay.Why) -ForegroundColor Green
        # 새 빌드로 바꿀 때 이름만 바꿔 둔 옛 파일.
        foreach ($file in Get-ChildItem -LiteralPath $build.Folder.FullName -File | Where-Object { $_.Name -match '^(FACTOR Desktop|build-manifest)\..+\.(exe|json)$' }) {
            $hold = Get-Hold $file.FullName
            if ($hold) { Write-Host "  남김  $($build.Folder.Name)\$($file.Name) · $hold" -ForegroundColor Green }
            else { Add-Drop $file '이름을 바꿔 둔 이전 빌드' }
        }
    }
    $packages = @($children | Where-Object { -not $_.PSIsContainer -and $_.Name -match '^(.+?)-(\d+\.\d+\.\d+)-win-x64\.zip$' } | ForEach-Object {
            [pscustomobject]@{ File = $_; Family = $Matches[1]; Version = [version] $Matches[2] }
        })
    foreach ($group in @($packages | Group-Object Family)) {
        $sorted = @($group.Group | Sort-Object Version -Descending)
        Write-Host "  남김  $($sorted[0].File.Name) · 최신 배포 파일" -ForegroundColor Green
        foreach ($package in $sorted | Select-Object -Skip 1) {
            Add-Drop $package.File '이전 배포 파일'
            $sum = Get-Item -LiteralPath ($package.File.FullName + '.sha256') -ErrorAction SilentlyContinue
            if ($sum) { Add-Drop $sum '이전 배포 파일의 지문' }
        }
    }
    $gone = @($drop | Select-Object -Skip $first | Where-Object { $_.Item -is [IO.DirectoryInfo] })
    foreach ($link in Read-Shortcuts @($root.FullName)) {
        if ($gone | Where-Object { Test-Mentions $link.Text $_.Item.FullName }) { Add-Drop $link.File '지우는 빌드의 바로가기' }
    }
    $mine = @($drop | Select-Object -Skip $first)
    foreach ($one in $mine) {
        Write-Host ('  지움  {0,10}  {1} · {2}' -f (Format-Size $one.Size), $one.Item.FullName.Substring($root.FullName.Length + 1), $one.What)
    }
    if (-not $mine) { Write-Host '  지울 이전 빌드 없음' }
}

Write-Host ''
if (-not $drop.Count) {
    if ($refused) { exit 2 }
    Write-Host '이미 최신 빌드만 있습니다.'
    exit 0
}
$total = ($drop | Measure-Object Size -Sum).Sum
$where = if ($Permanent) { '완전히 삭제(되돌릴 수 없음)' } else { '휴지통으로 이동' }
Write-Host "이전 빌드 $($drop.Count)개 · $(Format-Size $total) · $where"
if ($Preview) { Write-Host '목록만 확인했습니다. 지운 것은 없습니다.'; exit 0 }
if (-not $Yes) {
    $answer = ''
    try { $answer = Read-Host '지울까요? (y/N)' } catch { }
    if ($answer -notmatch '^[Yy]$') { Write-Host '취소했습니다. 지운 것은 없습니다.'; exit 0 }
}
if (-not $Permanent) { Add-Type -AssemblyName Microsoft.VisualBasic }
$failed = 0; $freed = [long] 0
foreach ($one in $drop) {
    $path = $one.Item.FullName
    try {
        if ($Permanent) { Remove-Item -LiteralPath $path -Recurse -Force -Confirm:$false }
        elseif ($one.Item -is [IO.DirectoryInfo]) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($path, 'OnlyErrorDialogs', 'SendToRecycleBin') }
        else { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($path, 'OnlyErrorDialogs', 'SendToRecycleBin') }
        $freed += $one.Size
    }
    catch {
        $failed++
        Write-Host "  지우지 못함: $path · $($_.Exception.Message)" -ForegroundColor Yellow
    }
}
Write-Host "정리 끝 · $($drop.Count - $failed)개 · $(Format-Size $freed)"
if ($failed) { Write-Host "$failed개는 사용 중이거나 권한이 없어 남았습니다. 프로그램을 닫고 다시 실행하세요." -ForegroundColor Yellow }
if ($failed -or $refused) { exit 1 }
exit 0
