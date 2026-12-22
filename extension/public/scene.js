let w = 640,
  h = 360,
  pixels = w * h;
const canvas = document.querySelector("canvas"),
  label = document.querySelector("#state"),
  start = document.querySelector("#start"),
  stop = document.querySelector("#stop");
const previewContext = canvas.getContext("2d");
const renderCanvas = document.createElement("canvas");
const gl = renderCanvas.getContext("webgl2", {
  antialias: false,
  preserveDrawingBuffer: true,
});
if (!gl || !gl.getExtension("EXT_color_buffer_float"))
  throw new Error("WebGL2 floating-point render targets unavailable");
const vertexSource =
  "#version 300 es\nvoid main(){vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));gl_Position=vec4(p*2.-1.,0,1);}";
const fragmentSource = `#version 300 es
precision highp float;
uniform float nowTime,previousTime;
uniform vec2 jitter,resolution; uniform vec3 eye,previousEye;
layout(location=0) out vec4 color;
layout(location=1) out vec4 geometry;
const float aspect=640./360., tanHalf=0.57735026919, nearZ=.1, farZ=40.;
vec3 center(int i,float t){
 float a=t*.8+float(i)*2.094395;
 return vec3((float(i)-1.)*1.6+sin(a)*.55,-.05+cos(a*1.2)*.42,4.3+sin(a*.7)*.7);
}
vec2 projectUV(vec3 p){return vec2(p.x/(p.z*tanHalf*aspect)*.5+.5,.5-p.y/(p.z*tanHalf)*.5);}
void main(){
 vec2 uv=(gl_FragCoord.xy+vec2(jitter.x,-jitter.y))/resolution;
 vec3 ray=normalize(vec3((uv.x*2.-1.)*tanHalf*aspect,(uv.y*2.-1.)*tanHalf,1.));
 float distance=farZ/ray.z;
 vec3 albedo=vec3(.06,.09,.15)+.035*ray.y,normal=vec3(0.,1.,0.);
 vec3 previous=eye+ray*distance;
 int objectId=-1;
 float plane=(-1.15-eye.y)/ray.y;
 if(plane>0.&&plane<distance){
   distance=plane;vec3 p=eye+ray*distance;previous=p;objectId=3;
   float grid=mod(floor(p.x*2.)+floor(p.z*2.),2.);
   albedo=mix(vec3(.11,.13,.19),vec3(.25,.28,.35),grid);
 }
 for(int i=0;i<3;i++){
   vec3 c=center(i,nowTime);vec3 oc=eye-c;float b=dot(oc,ray);float radius=.62+float(i)*.09;
   float discriminant=b*b-dot(oc,oc)+radius*radius;
   if(discriminant>0.){
     float hit=-b-sqrt(discriminant);
     if(hit>nearZ&&hit<distance){
       distance=hit;vec3 p=eye+ray*hit;normal=normalize(p-c);previous=p-c+center(i,previousTime);objectId=i;
       float texture=mod(floor(atan(normal.z,normal.x)*7.)+floor(asin(normal.y)*7.),2.);
       vec3 base=i==0?vec3(.38,.84,.12):i==1?vec3(.13,.51,.94):vec3(.96,.42,.16);
       albedo=base*(.62+.38*texture);
     }
   }
 }
 vec3 point=eye+ray*distance;
 vec3 lighting=albedo;
 if(objectId>=0){
   vec3 light=normalize(vec3(-2.,3.,-1.)-point);
   float diffuse=max(0.,dot(normal,light));
   float spec=pow(max(0.,dot(normal,normalize(light-ray))),32.);
   lighting=albedo*(.28+.72*diffuse)+vec3(spec*.25);
 }
 float depth=clamp(farZ/(farZ-nearZ)-(nearZ*farZ/(farZ-nearZ))/(point.z-eye.z),0.,1.);
 vec2 movement=projectUV(previous-previousEye)-projectUV(point-eye);
 color=vec4(clamp(lighting,0.,1.),1.);
 geometry=vec4(movement,depth,1.);
}`;
function shader(type, source) {
  const s = gl.createShader(type);
  gl.shaderSource(s, source);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS))
    throw new Error(gl.getShaderInfoLog(s));
  return s;
}
const program = gl.createProgram();
gl.attachShader(program, shader(gl.VERTEX_SHADER, vertexSource));
gl.attachShader(program, shader(gl.FRAGMENT_SHADER, fragmentSource));
gl.linkProgram(program);
if (!gl.getProgramParameter(program, gl.LINK_STATUS))
  throw new Error(gl.getProgramInfoLog(program));
let fbo,
  textures = [],
  rgba,
  geometry;
function texture(attachment, internal, format, type) {
  const tex = gl.createTexture();
  textures.push(tex);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, null);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, attachment, gl.TEXTURE_2D, tex, 0);
}
function resize(width, height) {
  w = width;
  h = height;
  pixels = w * h;
  canvas.width = w;
  canvas.height = h;
  renderCanvas.width = w;
  renderCanvas.height = h;
  textures.forEach((t) => gl.deleteTexture(t));
  textures = [];
  if (fbo) gl.deleteFramebuffer(fbo);
  fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  texture(gl.COLOR_ATTACHMENT0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE);
  texture(gl.COLOR_ATTACHMENT1, gl.RGBA32F, gl.RGBA, gl.FLOAT);
  gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
    throw new Error("Geometry framebuffer incomplete");
  rgba = new Uint8Array(pixels * 4);
  geometry = new Float32Array(pixels * 4);
}
resize(w, h);
document.documentElement.dataset.sceneReady = "true";
let endpoint,
  running = false,
  index = 0,
  previous = 0;
function halton(i, base) {
  let result = 0,
    scale = 1;
  while (i) {
    scale /= base;
    result += scale * (i % base);
    i = Math.floor(i / base);
  }
  return result;
}
function render(now, prev, jx, jy, pack) {
  const eye = (t) => [Math.sin(t * 0.3) * 0.32, Math.cos(t * 0.4) * 0.1, 0];
  const currentEye = eye(now),
    prevEye = eye(prev);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.viewport(0, 0, w, h);
  gl.useProgram(program);
  gl.uniform1f(gl.getUniformLocation(program, "nowTime"), now);
  gl.uniform1f(gl.getUniformLocation(program, "previousTime"), prev);
  gl.uniform2f(gl.getUniformLocation(program, "jitter"), jx, jy);
  gl.uniform2f(gl.getUniformLocation(program, "resolution"), w, h);
  gl.uniform3fv(gl.getUniformLocation(program, "eye"), currentEye);
  gl.uniform3fv(gl.getUniformLocation(program, "previousEye"), prevEye);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.readBuffer(gl.COLOR_ATTACHMENT0);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
  if (pack) {
    gl.readBuffer(gl.COLOR_ATTACHMENT1);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, geometry);
  }
  if (!pack) {
    const image = previewContext.createImageData(w, h);
    for (let y = 0; y < h; y++)
      image.data.set(
        rgba.subarray((h - 1 - y) * w * 4, (h - y) * w * 4),
        y * w * 4,
      );
    previewContext.putImageData(image, 0, 0);
    return;
  }
  const frame = new ArrayBuffer(32 + pixels * 16),
    view = new DataView(frame);
  view.setFloat32(0, jx, true);
  view.setFloat32(4, jy, true);
  [...currentEye, ...prevEye].forEach((v, i) =>
    view.setFloat32(8 + i * 4, v, true),
  );
  const colors = new Uint8Array(frame, 32, pixels * 4),
    depth = new Float32Array(frame, 32 + pixels * 4, pixels),
    motion = new Float32Array(frame, 32 + pixels * 8, pixels * 2);
  for (let y = 0; y < h; y++) {
    const old = (h - 1 - y) * w,
      next = y * w;
    colors.set(rgba.subarray(old * 4, (old + w) * 4), next * 4);
    for (let x = 0; x < w; x++) {
      const src = (old + x) * 4,
        dst = next + x;
      depth[dst] = geometry[src + 2];
      motion[dst * 2] = geometry[src];
      motion[dst * 2 + 1] = geometry[src + 1];
    }
  }
  previewContext.putImageData(
    new ImageData(new Uint8ClampedArray(frame, 32, pixels * 4), w, h),
    0,
    0,
  );
  return frame;
}
async function post(route, body) {
  const r = await fetch("http://127.0.0.1:" + endpoint.port + "/" + route, {
    method: "POST",
    headers: {
      "X-Neural-Token": endpoint.token,
      "Content-Type": "application/octet-stream",
    },
    body,
    signal: AbortSignal.timeout(10000),
  });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error || r.statusText);
  return data;
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function native(path, dlssMode) {
  const reflexMode = Number(document.getElementById("reflex").value),
    fgMode = Number(document.getElementById("fg").value),
    targetFps = Number(document.getElementById("target").value);
  return new Promise((resolve, reject) => {
    const port = chrome.runtime.connectNative("com.neuralchrome.host");
    let complete = false;
    port.onMessage.addListener((data) => {
      complete = true;
      port.disconnect();
      if (data.error) reject(new Error(data.error));
      else resolve(data);
    });
    port.onDisconnect.addListener(() => {
      if (!complete)
        reject(
          new Error(chrome.runtime.lastError?.message || "Native disconnected"),
        );
    });
    port.postMessage({
      command: "startScene",
      path,
      dlssMode,
      reflexMode,
      fgMode,
      targetFps,
    });
  });
}
async function end() {
  running = false;
  if (endpoint) await post("stop").catch(() => {});
  endpoint = null;
  start.disabled = false;
  chrome.storage.session.set({ sceneState: { state: "Stopped" } });
}
const modeIds = {
  Performance: 1,
  Balanced: 2,
  Quality: 3,
  "Ultra Performance": 4,
  "Ultra Quality": 5,
  DLAA: 6,
};
chrome.storage.local.get("sdkReport").then(({ sdkReport }) => {
  const modes =
    sdkReport?.features
      ?.find((f) => f.name === "DLSS Super Resolution")
      ?.optimalSettings?.filter((m) => m.width && m.height) || [];
  const select = document.getElementById("mode");
  if (modes.length) {
    select.replaceChildren(
      ...modes.map((m) => new Option(m.mode, String(modeIds[m.mode]))),
    );
    select.value = "1";
  }
  const reflex = sdkReport?.features?.find((f) => f.name === "Reflex");
  document.getElementById("reflex").disabled = reflex?.status !== "Supported";
  const fg = sdkReport?.features?.find((f) => f.name === "Frame Generation"),
    fgSelect = document.getElementById("fg");
  if (fg?.maxMultiplier >= 2) {
    fgSelect.disabled = false;
    fgSelect.add(new Option("Auto", "1"));
    for (let i = 2; i <= fg.maxMultiplier; i++)
      fgSelect.add(new Option(i + "x", String(i)));
    if (fg.dynamicMfg) fgSelect.add(new Option("Dynamic MFG", "7"));
  }
});
start.onclick = async () => {
  if (running) return;
  running = true;
  start.disabled = true;
  label.textContent = "Starting native DLSS renderer…";
  try {
    const { sdkPath } = await chrome.storage.local.get("sdkPath");
    if (!sdkPath) throw new Error("Validate SDK in Advanced Settings first");
    endpoint = await native(
      sdkPath,
      Number(document.getElementById("mode").value),
    );
    for (let i = 0; i < 90 && running; i++) {
      try {
        const ready = await post("ready");
        resize(ready.width, ready.height);
        break;
      } catch (e) {
        if (i === 89) throw e;
        await wait(1000);
      }
    }
    index = 0;
    previous = performance.now() / 1000;
    while (running) {
      const t = performance.now() / 1000,
        jx = halton((index % 16) + 1, 2) - 0.5,
        jy = halton((index % 16) + 1, 3) - 0.5;
      const frame = render(t, previous, jx, jy, true);
      const result = await post("frame", frame);
      previous = t;
      index++;
      if (index === 1 || index % 15 === 0)
        chrome.storage.session.set({
          sceneState: {
            state: "Active",
            frames: result.frames,
            reflex: result.reflexActive,
            fgStatus: result.fgStatus,
            renderFps: result.presentCallsFps,
            generatedFps: result.generatedFps,
            presentedFps: result.sdkPresentedFps,
            gpuMs: result.gpuMs,
            processVramBytes: result.processVramBytes,
          },
        });
      label.textContent =
        "DLSS " +
        result.status +
        " · " +
        w +
        "×" +
        h +
        " input" +
        " · " +
        result.frames +
        " frames · " +
        result.presentCallsFps.toFixed(1) +
        " present calls/s · Reflex " +
        (result.reflexActive ? "On" : "Off") +
        " · FG " +
        result.fgStatus +
        " · generated " +
        result.generatedFrames;
      await wait(6);
    }
  } catch (e) {
    label.textContent = String(e);
    await end();
  }
};
stop.onclick = async () => {
  await end();
  label.textContent = "Stopped";
};
function preview(t) {
  if (!running) render(t / 1000, t / 1000, 0, 0, false);
  requestAnimationFrame(preview);
}
requestAnimationFrame(preview);
