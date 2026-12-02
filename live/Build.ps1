# Copyright (c) 2026 yun-cz. Licensed under the MIT License.

param([switch]$Test)

$ErrorActionPreference = 'Stop'
$frameworkPath = Join-Path $env:WINDIR 'Microsoft.NET/Framework/v4.0.30319'
$compilerPath = Join-Path $frameworkPath 'csc.exe'
$outputDirectory = Join-Path $PSScriptRoot 'out'
$bridgeSources = @('Startup.cs', 'PipeServer.cs', 'Rp9Editor.cs', 'WorkFiles.cs') |
    ForEach-Object { Join-Path $PSScriptRoot $_ }

if (!(Test-Path -LiteralPath $compilerPath -PathType Leaf)) {
    throw 'The Windows .NET Framework C# compiler is required.'
}

New-Item -ItemType Directory -Path $outputDirectory -Force | Out-Null
$bridgePath = Join-Path $outputDirectory 'AxureRp9Mcp.dll'
$references = @('/r:System.Web.Extensions.dll', '/r:System.Core.dll')
& $compilerPath /nologo /target:library /optimize+ /codepage:65001 "/out:$bridgePath" @references @bridgeSources
if ($LASTEXITCODE -ne 0) { throw "Bridge build failed ($LASTEXITCODE)." }
Write-Output $bridgePath

if ($Test) {
    $testPath = Join-Path $outputDirectory 'PipeSmoke.exe'
    $testSource = Join-Path $PSScriptRoot 'PipeSmoke.cs'
    & $compilerPath /nologo /target:exe /codepage:65001 "/out:$testPath" @references @bridgeSources $testSource
    if ($LASTEXITCODE -ne 0) { throw "Smoke test build failed ($LASTEXITCODE)." }
    & $testPath
    if ($LASTEXITCODE -ne 0) { throw "Smoke test failed ($LASTEXITCODE)." }
}
