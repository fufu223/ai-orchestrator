[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Tag,
    [Parameter(Mandatory)][string]$OutputDirectory
)

$ErrorActionPreference = 'Stop'
if ($Tag -cnotmatch '^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$') {
    throw 'Expected a stable release tag in the form vMAJOR.MINOR.PATCH.'
}

$repo = Split-Path -Parent $PSScriptRoot
$output = New-Item -ItemType Directory -Force -Path $OutputDirectory
$zipName = "ai-orchestrator-${Tag}-windows-x64.zip"
$zipPath = Join-Path $output.FullName $zipName
$checksumPath = Join-Path $output.FullName 'SHA256SUMS.txt'
if ((Test-Path -LiteralPath $zipPath) -or (Test-Path -LiteralPath $checksumPath)) {
    throw 'The release ZIP and checksum require an empty output location.'
}

$tempRoot = (Get-Item -LiteralPath ([IO.Path]::GetTempPath())).FullName
$stagingName = "ai-orchestrator-release-$([guid]::NewGuid().ToString('N'))"
$staging = New-Item -ItemType Directory -Path (Join-Path $tempRoot $stagingName)
try {
    foreach ($entry in 'dist', 'web', 'docs', 'examples', 'README.md', 'package.json', 'package-lock.json') {
        Copy-Item -LiteralPath (Join-Path $repo $entry) -Destination $staging.FullName -Recurse
    }

    Push-Location -LiteralPath $staging.FullName
    try {
        npm.cmd ci --omit=dev --ignore-scripts --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { throw "Production npm install exited with code $LASTEXITCODE." }
        node --input-type=module -e 'await import("./dist/delegation.js"); await import("./dist/web/server.js");'
        if ($LASTEXITCODE -ne 0) { throw "Staged runtime import check exited with code $LASTEXITCODE." }
    } finally {
        Pop-Location
    }

    [IO.Compression.ZipFile]::CreateFromDirectory($staging.FullName, $zipPath)
    $hash = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
    [IO.File]::WriteAllText($checksumPath, "$hash  $zipName`n", [Text.Encoding]::ASCII)
} finally {
    if ($staging.Parent.FullName -eq $tempRoot -and $staging.Name -eq $stagingName) {
        Remove-Item -LiteralPath $staging.FullName -Recurse -Force
    }
}
