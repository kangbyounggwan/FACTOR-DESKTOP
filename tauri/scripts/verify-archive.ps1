# Write a release candidate on the destination volume, compare its contents,
# then replace the previous working ZIP. This also works when the EXE is open.
function Publish-VerifiedArchive {
    param(
        [Parameter(Mandatory)][string[]]$Files,
        [Parameter(Mandatory)][string]$Destination,
        [Parameter(Mandatory)][scriptblock]$Recheck
    )
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $stage = "$Destination.$([Guid]::NewGuid().ToString('N')).tmp"
    $sums = "$Destination.sha256"
    $backup = "$stage.previous"
    $nextSums = "$stage.sha256"
    $prior = [IO.File]::Exists($Destination)
    try {
        $output = [IO.Compression.ZipFile]::Open($stage, [IO.Compression.ZipArchiveMode]::Create)
        try {
            foreach ($file in $Files) {
                $name = [IO.Path]::GetFileName($file)
                $inputFile = [IO.File]::Open($file, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
                try {
                    $entry = $output.CreateEntry($name, [IO.Compression.CompressionLevel]::Optimal)
                    $writer = $entry.Open()
                    try { $inputFile.CopyTo($writer) } finally { $writer.Dispose() }
                } finally { $inputFile.Dispose() }
            }
        } finally { $output.Dispose() }
        $archive = [IO.Compression.ZipFile]::OpenRead($stage)
        try {
            if ($archive.Entries.Count -ne $Files.Count) { throw 'Unexpected archive contents' }
            foreach ($file in $Files) {
                $name = [IO.Path]::GetFileName($file)
                $entry = $archive.GetEntry($name)
                if ($null -eq $entry) { throw "Missing archive entry: $name" }
                $reader = $entry.Open()
                try {
                    if ((Get-FileHash -InputStream $reader -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash) {
                        throw "Archive hash mismatch: $name"
                    }
                } finally { $reader.Dispose() }
            }
        } finally { $archive.Dispose() }
        $hash = (Get-FileHash -LiteralPath $stage -Algorithm SHA256).Hash.ToLowerInvariant()
        "$hash  $([IO.Path]::GetFileName($Destination))" | Set-Content -LiteralPath $nextSums -Encoding ascii
        & $Recheck
        if ($prior) { [IO.File]::Replace($stage, $Destination, $backup) }
        else { [IO.File]::Move($stage, $Destination) }
        try {
            if ([IO.File]::Exists($sums)) { [IO.File]::Replace($nextSums, $sums, "$stage.oldsum") }
            else { [IO.File]::Move($nextSums, $sums) }
        } catch {
            # A locked hash file must leave a matching pair from the previous run.
            if ($prior) { [IO.File]::Replace($backup, $Destination, $stage) }
            else { [IO.File]::Move($Destination, $stage) }
            throw
        }
        Remove-Item -LiteralPath $backup, "$stage.oldsum" -Force -ErrorAction SilentlyContinue
        Get-Content -LiteralPath $sums
    } finally {
        Remove-Item -LiteralPath $stage, $nextSums -Force -ErrorAction SilentlyContinue
    }
}
