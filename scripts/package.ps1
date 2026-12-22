param([string]$ArchivePath, [switch]$RuntimeOnly)
$ErrorActionPreference='Stop'
$root=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if(!$ArchivePath){$name=if($RuntimeOnly){'..\..\NeuralChrome-runtime.zip'}else{'..\..\NeuralChrome.zip'};$ArchivePath=Join-Path $PSScriptRoot $name}
$archive=[IO.Path]::GetFullPath($ArchivePath)
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$dirs=@('native','renderer','shaders','examples','docs','extension/src','extension/public','extension/dist','scripts')
$files=@('README.md','CMakeLists.txt','Start-NeuralChrome.bat','build.ps1','install.ps1','uninstall.ps1','run-tests.ps1','.gitignore','.clang-format','extension/package.json','extension/package-lock.json','extension/index.html','extension/vite.config.ts','extension/tsconfig.json','extension/browser-test.mjs','extension/scene-test.mjs','extension/video-capture-test.mjs','tests/native.mjs','tests/capture.mjs','build/Release/NeuralChromeHost.exe')
$prefix='NeuralChrome/'
if($RuntimeOnly){$dirs=@('extension/dist');$files=@('README.md','Start-NeuralChrome.bat','install.ps1','build/Release/NeuralChromeHost.exe');$prefix=''}
$stream=[IO.File]::Open($archive,[IO.FileMode]::Create)
try {
 $zip=[IO.Compression.ZipArchive]::new($stream,[IO.Compression.ZipArchiveMode]::Create,$true)
 try {
  foreach($file in $files){
   $path=Join-Path $root $file
   if(!(Test-Path -LiteralPath $path -PathType Leaf)){throw "Missing deliverable $file"}
   [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$path,($prefix+$file),[IO.Compression.CompressionLevel]::Optimal) | Out-Null
  }
  foreach($dir in $dirs){
   foreach($file in Get-ChildItem -LiteralPath (Join-Path $root $dir) -Recurse -File){
    $relative=[IO.Path]::GetRelativePath($root,$file.FullName).Replace('\','/')
    [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$file.FullName,($prefix+$relative),[IO.Compression.CompressionLevel]::Optimal) | Out-Null
   }
  }
 }finally{$zip.Dispose()}
}finally{$stream.Dispose()}
Write-Host "Archive: $archive"
Get-Item -LiteralPath $archive | Select-Object FullName,Length
