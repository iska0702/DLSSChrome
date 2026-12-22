import {spawn} from 'node:child_process';
import assert from 'node:assert/strict';
import path from 'node:path'; import fs from 'node:fs';
const root=path.resolve(import.meta.dirname,'..');
const sdk=path.resolve(root,'../streamline-sdk-v2.14.16');
async function request(payload){
 return new Promise((resolve,reject)=>{
  const child=spawn(path.join(root,'build/Release/NeuralChromeHost.exe'),[],{stdio:['pipe','pipe','ignore']});
  let buffer=Buffer.alloc(0);
  child.stdout.on('data',d=>{buffer=Buffer.concat([buffer,d]);if(buffer.length>=4&&buffer.length>=4+buffer.readUInt32LE()){try{resolve(JSON.parse(buffer.subarray(4,4+buffer.readUInt32LE()).toString()));}catch(e){reject(e);} child.stdin.end();child.stdout.destroy();child.unref();}});
  child.on('error',reject); child.on('exit',()=>{if(buffer.length<4)reject(new Error('Host exited before response'));});
  const json=Buffer.from(JSON.stringify(payload));const len=Buffer.alloc(4);len.writeUInt32LE(json.length);child.stdin.write(Buffer.concat([len,json]));
 });
}
assert.equal((await request({command:'ping'})).connected,true);
for(const p of [sdk,path.join(sdk,'bin'),path.join(sdk,'bin','x64')]){
 const report=await request({command:'probe',path:p});assert.equal(report.initialized,true);assert.equal(report.gpu.d3d12,true);assert.match(report.gpu.name,/RTX 3060/);assert.equal(report.features[0].status,'Supported'); assert.equal(report.features.find(f=>f.name==='NVIDIA Image Scaling').selfTest.status,'Active'); fs.writeFileSync(path.join(root,'docs/hardware-probe.json'),JSON.stringify(report,null,2));console.log(p,report.sdkResult,report.features[0].status);
}
const invalid=await request({command:'probe',path:path.join(root,'missing')});assert.equal(invalid.initialized,false);assert.equal(invalid.sdkResult,'SDK Missing');
console.log('Native Messaging and SDK validation tests passed');

