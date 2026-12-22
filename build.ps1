param([string]$SdkPath = (Join-Path $PSScriptRoot '..\streamline-sdk-v2.14.16'))
$ErrorActionPreference='Stop'
cmake -S $PSScriptRoot -B "$PSScriptRoot/build" -A x64 "-DSTREAMLINE_SDK=$SdkPath"
if($LASTEXITCODE){throw 'CMake configuration failed'}
cmake --build "$PSScriptRoot/build" --config Release
if($LASTEXITCODE){throw 'Native build failed'}
Push-Location "$PSScriptRoot/extension"
try {
 npm ci
 if($LASTEXITCODE){throw 'npm ci failed'}
 npm run build
 if($LASTEXITCODE){throw 'Extension build failed'}
} finally {Pop-Location}
