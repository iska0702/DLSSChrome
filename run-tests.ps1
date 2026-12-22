param([switch]$SkipBrowser)
$ErrorActionPreference='Stop'
Push-Location $PSScriptRoot
try {
 node tests/native.mjs
 if($LASTEXITCODE){throw 'Native Messaging tests failed'}
 node tests/capture.mjs
 if($LASTEXITCODE){throw 'Capture rendering tests failed'}
 foreach($height in 1080,1440,2160){
  node tests/capture.mjs $height 720
  if($LASTEXITCODE){throw "Video NIS ${height}p test failed"}
 }
 node tests/capture.mjs 1080 360 motion
 if($LASTEXITCODE){throw 'Native motion compensation readback test failed'}
 if(!$SkipBrowser){
  Push-Location extension
  try{
   node browser-test.mjs
   if($LASTEXITCODE){throw 'Browser tests failed'}
   foreach($fps in 60,120){
    node video-capture-test.mjs $fps
    if($LASTEXITCODE){throw "Video interpolation $fps FPS mode test failed"}
   }
   foreach($mode in 1,3,6){
    $reflex=if($mode -eq 3){1}elseif($mode -eq 6){2}else{0}
    node scene-test.mjs $mode $reflex
    if($LASTEXITCODE){throw "DLSS mode $mode test failed"}
   }
  }finally{Pop-Location}
 }
}finally{Pop-Location}

