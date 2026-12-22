$registry='HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.neuralchrome.host'
$manifest=Join-Path $PSScriptRoot 'native-host.json'
if(Test-Path $registry){if((Get-Item $registry).GetValue('') -eq $manifest){Remove-Item -LiteralPath $registry}}
if(Test-Path $manifest){Remove-Item -LiteralPath $manifest}
