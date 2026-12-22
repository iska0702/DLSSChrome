param([switch]$SetupRuntime, [switch]$LaunchChrome)
$ErrorActionPreference='Stop'
$extension=(Resolve-Path "$PSScriptRoot/extension/dist").Path
$exe=(Resolve-Path "$PSScriptRoot/build/Release/NeuralChromeHost.exe").Path
$manifestPath=Join-Path $PSScriptRoot 'extension/dist/manifest.json'
$manifest=Get-Content $manifestPath -Raw | ConvertFrom-Json
if(!$manifest.key) {throw 'Extension manifest is missing its public key. Download a complete release.'}
$sha=[Security.Cryptography.SHA256]::Create()
try {$hash=$sha.ComputeHash([Convert]::FromBase64String($manifest.key))} finally {$sha.Dispose()}
$id=-join (($hash[0..15] | ForEach-Object { [char](97+($_ -shr 4)); [char](97+($_ -band 15)) }))
$nativeManifest=Join-Path $PSScriptRoot 'native-host.json'
$manifestJson=@{name='com.neuralchrome.host';description='NeuralChrome Native Host';path=$exe;type='stdio';allowed_origins=@("chrome-extension://$id/")} | ConvertTo-Json
[IO.File]::WriteAllText($nativeManifest,$manifestJson,[Text.UTF8Encoding]::new($false))
$registry='HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.neuralchrome.host'
New-Item $registry -Force | Out-Null
Set-Item $registry -Value $nativeManifest
$startInfo=[Diagnostics.ProcessStartInfo]::new()
$startInfo.FileName=$exe
$startInfo.UseShellExecute=$false
$startInfo.CreateNoWindow=$true
$startInfo.RedirectStandardInput=$true
$startInfo.RedirectStandardOutput=$true
$startInfo.RedirectStandardError=$true
$process=[Diagnostics.Process]::Start($startInfo)
try {
 $payload=[Text.Encoding]::UTF8.GetBytes('{"command":"ping"}')
 $writer=[IO.BinaryWriter]::new($process.StandardInput.BaseStream)
 $writer.Write([uint32]$payload.Length);$writer.Write($payload);$writer.Flush();$process.StandardInput.Close()
 $reader=[IO.BinaryReader]::new($process.StandardOutput.BaseStream)
 $length=$reader.ReadUInt32()
 if($length -gt 65536){throw 'Invalid native host response'}
 $response=[Text.Encoding]::UTF8.GetString($reader.ReadBytes([int]$length)) | ConvertFrom-Json
 if(!$response.connected){throw 'Native host handshake failed'}
 if(!$process.WaitForExit(5000)){throw 'Native host did not exit'}
 Write-Host "Native host handshake: OK ($($response.version))"
} finally {$process.Dispose()}
Write-Host "Extension ID: $id"
Write-Host "Load unpacked from: $extension"

if($SetupRuntime) {
 $sdkName='streamline-sdk-v2.14.16'
 $sdkTarget=Join-Path $PSScriptRoot $sdkName
 $candidates=@($env:STREAMLINE_SDK,$sdkTarget,(Join-Path $sdkTarget $sdkName),(Join-Path (Split-Path $PSScriptRoot -Parent) $sdkName),'D:/NVIDIA/Streamline','D:/DLSSChrome/streamline-sdk-v2.14.16','C:/NVIDIA/Streamline')
 $sdkPath=$null
 foreach($candidate in $candidates){
  if(!$candidate){continue}
  foreach($subdir in @('bin/x64/production','bin/x64','bin','x64','','bin/x64/development')){
   $runtime=if($subdir){Join-Path $candidate $subdir}else{$candidate}
   if((Test-Path (Join-Path $runtime 'sl.interposer.dll')) -and (Test-Path (Join-Path $runtime 'sl.nis.dll'))){$sdkPath=$candidate;break}
  }
  if($sdkPath){break}
 }
 if(!$sdkPath){
  Write-Host 'Downloading NVIDIA Streamline 2.14.16 (approximately 276 MB)...'
  $download=Join-Path ([IO.Path]::GetTempPath()) ('NeuralChrome-SDK-'+[guid]::NewGuid().ToString('N')+'.zip')
  try {
   [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12
   $ProgressPreference='SilentlyContinue'
   Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/NVIDIA-RTX/Streamline/releases/download/v2.14.16/streamline-sdk-v2.14.16.zip' -OutFile $download
   if((Get-FileHash -LiteralPath $download -Algorithm SHA256).Hash -ne '32041e51db0cab709a271b72a352281b690c2abbd669a827809401a5dd23956b'){throw 'NVIDIA SDK archive checksum mismatch.'}
   Write-Host 'Extracting the verified SDK...'
   Expand-Archive -LiteralPath $download -DestinationPath $sdkTarget -Force
   foreach($candidate in @($sdkTarget,(Join-Path $sdkTarget $sdkName))){
    if((Test-Path (Join-Path $candidate 'bin/x64/sl.interposer.dll')) -or (Test-Path (Join-Path $candidate 'bin/x64/production/sl.interposer.dll'))){$sdkPath=$candidate;break}
   }
   if(!$sdkPath){throw 'The downloaded SDK does not contain the expected x64 runtime.'}
  }finally{if(Test-Path -LiteralPath $download){Remove-Item -LiteralPath $download -Force}}
 }
 Write-Host "Streamline SDK: $sdkPath"
}

if($LaunchChrome){
 try {Set-Clipboard -Value $extension}catch{Write-Host 'Copy the extension path shown above.'}
 $chrome=@("$env:ProgramFiles/Google/Chrome/Application/chrome.exe","${env:ProgramFiles(x86)}/Google/Chrome/Application/chrome.exe","$env:LOCALAPPDATA/Google/Chrome/Application/chrome.exe") | Where-Object {Test-Path -LiteralPath $_} | Select-Object -First 1
 Write-Host 'Enable Developer mode, click Load unpacked, and paste the copied extension folder path.'
 if($chrome){Start-Process -FilePath $chrome -ArgumentList 'chrome://extensions/'}else{Write-Host 'Open chrome://extensions/ in Google Chrome manually.'}
}

