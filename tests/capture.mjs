import {spawn,execFileSync} from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const root=path.resolve(import.meta.dirname,'..');
const manifest=JSON.parse(fs.readFileSync(path.join(root,'native-host.json')));
const origin=manifest.allowed_origins[0].replace(/\/$/,'');
const child=spawn(manifest.path,[origin+'/'],{stdio:['pipe','pipe','ignore']});
const outputHeight=Number(process.argv[2]||720), inputHeight=Number(process.argv[3]||360), inputWidth=inputHeight*16/9;
const motionTest=process.argv[4]==='motion';
const frameCount=motionTest?2:process.argv[2]?12:240;
const payload=Buffer.from(JSON.stringify({command:'startCapture',inputHeight,outputHeight,targetFps:motionTest?120:0,path:path.resolve(root,'../streamline-sdk-v2.14.16')}));
const len=Buffer.alloc(4);len.writeUInt32LE(payload.length);
const endpoint=await new Promise((resolve,reject)=>{let data=Buffer.alloc(0);child.stdout.on('data',b=>{data=Buffer.concat([data,b]);if(data.length>=4&&data.length>=4+data.readUInt32LE()){resolve(JSON.parse(data.subarray(4,4+data.readUInt32LE()).toString()));child.stdin.end()}});child.on('error',reject);child.stdin.write(Buffer.concat([len,payload]))});
assert(endpoint.port,JSON.stringify(endpoint));
async function post(route,body,token=endpoint.token){const response=await fetch('http://127.0.0.1:'+endpoint.port+'/'+route,{method:'POST',headers:{Origin:origin,'X-Neural-Token':token,'Content-Type':'application/octet-stream'},body,signal:AbortSignal.timeout(10000)});return {code:response.status,data:await response.json()};}
let ready=false;
try {
for(let i=0;i<90;i++){try{const config=(await post('ready')).data;if(config.ready){assert.equal(config.outputHeight,outputHeight);assert.equal(config.outputWidth,outputHeight*16/9);assert.equal(config.height,inputHeight);ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,1000));}
assert(ready,'Native renderer failed to start');
assert.equal((await post('ready',undefined,'invalid')).code,403);
const frames=[];
let memoryBefore=0,memoryAfter=0;
function workingSet(){
 const port=Number(endpoint.port);
 const cmd=`$p=Get-CimInstance Win32_Process | Where-Object {$_.Name -eq 'NeuralChromeHost.exe' -and $_.CommandLine -like '*--capture* ${port} *'} | Select-Object -First 1; if($p){(Get-Process -Id $p.ProcessId).WorkingSet64}`;
 return Number(execFileSync('powershell.exe',['-NoProfile','-Command',cmd],{encoding:'utf8'}).trim())||0;
}
for(let frame=0;frame<frameCount;frame++){
 const pixels=Buffer.alloc(inputWidth*inputHeight*4);
 for(let y=0;y<inputHeight;y++) for(let x=0;x<inputWidth;x++){const p=(y*inputWidth+x)*4;
  if(motionTest){const value=x>=60+frame*12&&x<130+frame*12&&Math.abs(y-inputHeight/2)<40?255:0;pixels[p]=pixels[p+1]=pixels[p+2]=value;}
  else{pixels[p]=(x+frame*12)%256;pixels[p+1]=y%256;pixels[p+2]=128;}
  pixels[p+3]=255;}
 const result=await post(motionTest&&frame===1?'motion-check':'frame',pixels);
 assert.equal(result.data.status,'Active',JSON.stringify(result)); frames.push(result.data); if(frame===29)memoryBefore=workingSet();if(frame===239)memoryAfter=workingSet();
}
if(motionTest){
 const last=frames.at(-1);assert.equal(last.generatedFrames,1);assert.equal(last.frames,3);assert.equal(last.midpointRow.length,inputWidth);
 let error=0,blendError=0;
 for(let x=0;x<inputWidth;x++){
  const ideal=x>=66&&x<136?255:0,previous=x>=60&&x<130?255:0,next=x>=72&&x<142?255:0;
  error+=Math.abs(last.midpointRow[x]-ideal);blendError+=Math.abs((previous+next)/2-ideal);
 }
 assert(error<blendError,'GPU motion compensation should outperform a simple crossfade');
 const report={inputHeight,outputHeight,error,blendError,generatedFrames:last.generatedFrames,midpointRow:last.midpointRow};
 fs.writeFileSync(path.join(root,'docs/video-native-motion-test.json'),JSON.stringify(report,null,2));
 console.log('Native D3D12 midpoint readback passed',{error,blendError});
}else{
 const report=process.argv[2]?{inputHeight,outputHeight,frames}:frames;
 fs.writeFileSync(path.join(root,process.argv[2]?`docs/video-${inputHeight}p-to-${outputHeight}p.json`:'docs/capture-test.json'),JSON.stringify(report,null,2));
}
const steady=frames.slice(30).map(f=>f.processVramBytes).filter(Number.isFinite);
const memory={frames:frames.length,workingSetWarmBytes:memoryBefore,workingSetFinalBytes:memoryAfter,vramMinBytes:Math.min(...steady),vramMaxBytes:Math.max(...steady),vramFinalBytes:steady.at(-1)};
if(!process.argv[2])fs.writeFileSync(path.join(root,'docs/capture-memory.json'),JSON.stringify(memory,null,2));
console.log('Native NIS binary capture pipeline passed',motionTest?{frames:frames.at(-1).frames,generatedFrames:frames.at(-1).generatedFrames}:frames.at(-1),memory);
} finally {if(ready)console.log(await post('stop').catch(e=>String(e)));}


