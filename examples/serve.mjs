import http from 'node:http';
import fs from 'node:fs';
const files={'/':new URL('capture.html',import.meta.url),'/video':new URL('video.html',import.meta.url)};
http.createServer((req,res)=>{const file=files[new URL(req.url,'http://127.0.0.1').pathname];if(!file){res.writeHead(404);res.end();return}res.setHeader('Content-Type','text/html; charset=utf-8');res.end(fs.readFileSync(file))}).listen(8765,'127.0.0.1',()=>console.log('http://127.0.0.1:8765 · /video'));
