$ErrorActionPreference='Stop'
$extension=(Resolve-Path "$PSScriptRoot/extension/dist").Path
$exe=(Resolve-Path "$PSScriptRoot/build/Release/NeuralChromeHost.exe").Path
$manifestPath=Join-Path $PSScriptRoot 'extension/dist/manifest.json'
$manifest=Get-Content $manifestPath -Raw | ConvertFrom-Json
if(!$manifest.key) {
 $rsa=[System.Security.Cryptography.RSA]::Create(2048)
 $key=[Convert]::ToBase64String($rsa.ExportSubjectPublicKeyInfo())
 $manifest | Add-Member -NotePropertyName key -NotePropertyValue $key
 $manifest | ConvertTo-Json -Depth 10 | Set-Content $manifestPath -Encoding utf8NoBOM
 $manifest | ConvertTo-Json -Depth 10 | Set-Content "$PSScriptRoot/extension/public/manifest.json" -Encoding utf8NoBOM
}
$hash=[Security.Cryptography.SHA256]::HashData([Convert]::FromBase64String($manifest.key))
$id=-join (($hash[0..15] | ForEach-Object { [char](97+($_ -shr 4)); [char](97+($_ -band 15)) }))
$nativeManifest=Join-Path $PSScriptRoot 'native-host.json'
@{name='com.neuralchrome.host';description='NeuralChrome Native Host';path=$exe;type='stdio';allowed_origins=@("chrome-extension://$id/")} | ConvertTo-Json | Set-Content $nativeManifest -Encoding utf8NoBOM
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

