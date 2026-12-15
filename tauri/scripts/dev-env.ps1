$factorDev = Join-Path $env:LOCALAPPDATA 'FactorDev'
if (Test-Path -LiteralPath "$factorDev\cargo\bin\cargo.exe") {
    $env:CARGO_HOME = "$factorDev\cargo"
    $env:RUSTUP_HOME = "$factorDev\rustup"
    $env:CARGO_TARGET_DIR = "$factorDev\target"
    if (($env:Path -split ';') -notcontains "$env:CARGO_HOME\bin") {
        $env:Path = "$env:CARGO_HOME\bin;$env:Path"
    }
    $env:CARGO_BUILD_JOBS = '5'
}
if (-not (Get-Command cargo.exe -ErrorAction SilentlyContinue)) {
    throw 'Rust stable MSVC is required.'
}
