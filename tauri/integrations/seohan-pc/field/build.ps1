param([Parameter(Mandatory)][string]$Python)
$ErrorActionPreference='Stop'
$root=(Resolve-Path "$PSScriptRoot/../../..").Path
$work=Join-Path $root '.cache/seohan-field-data'
$dest=Join-Path $root 'artifacts/Seohan-PC'
New-Item -ItemType Directory -Force -Path $work,$dest | Out-Null
Push-Location $PSScriptRoot
try {
    & $Python -B -X utf8 -m unittest test_server test_workday
    if ($LASTEXITCODE) { throw "MCP protocol tests failed" }
    $arguments=@(
        '--noconfirm','--onefile','--console','--noupx','--name','FACTOR Seohan Data',
        '--specpath',$work,'--workpath',$work,'--distpath',$dest,
        '--hidden-import','mysql.connector','--hidden-import','mysql.connector.locales.eng.client_error',
        '--hidden-import','mysql.connector.plugins.mysql_native_password',
        '--hidden-import','mysql.connector.plugins.caching_sha2_password',
        '--hidden-import','mysql.connector.plugins.sha256_password',
        '--hidden-import','pymssql','--hidden-import','pyarrow','--hidden-import','pyarrow.parquet',
        '--hidden-import','boto3','--hidden-import','dotenv',
        '--hidden-import','cryptography.fernet','--hidden-import','cryptography.hazmat.primitives.kdf.pbkdf2',
        '--exclude-module','matplotlib','--exclude-module','pandas',
        (Join-Path $PSScriptRoot 'server.py')
    )
    & $Python -I -B -X utf8 -m PyInstaller @arguments
    if ($LASTEXITCODE) { throw 'Data worker build failed' }
    $env:FACTOR_TEST_FIELD_BINARY=Join-Path $dest 'FACTOR Seohan Data.exe'
    & $env:FACTOR_TEST_FIELD_BINARY --check-drivers
    if ($LASTEXITCODE) {throw "A packaged driver failed to load"}
    & $Python -B -X utf8 -m unittest test_server test_workday
    if ($LASTEXITCODE) { throw 'Data worker stdio failed' }
    Get-FileHash -LiteralPath $env:FACTOR_TEST_FIELD_BINARY | Select-Object -ExpandProperty Hash
} finally {
    Remove-Item Env:FACTOR_TEST_FIELD_BINARY -ErrorAction SilentlyContinue
    Pop-Location
}
