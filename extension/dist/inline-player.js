(() => {
  if (globalThis.neuralChromePlayer) return;
  const vertex = `#version 300 es
  out vec2 uv;
  void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);uv=p;gl_Position=vec4(p*2.-1.,0,1);}`;
  const motion = `#version 300 es
  precision highp float;
  uniform sampler2D a,b; uniform vec2 size; in vec2 uv; out vec4 pixel;
  float lum(vec3 c){return dot(c,vec3(.299,.587,.114));}
  float cost(vec2 d){float e=0.;for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){
  vec2 q=uv+vec2(x,y)*3./size;e+=abs(lum(texture(a,q-d*.5).rgb)-lum(texture(b,q+d*.5).rgb));}return e+length(d*size)*.001;}
  void main(){vec2 best=vec2(0);float err=cost(best);
  for(int s=8;s>=1;s/=2){vec2 center=best;for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){
  vec2 d=center+vec2(x,y)*float(s)/size;float e=cost(d);if(e<err){err=e;best=d;}}}
  pixel=vec4((best*size+32.)/64.,0,1);}`;
  const copy = `#version 300 es
  precision highp float; uniform sampler2D b; in vec2 uv; out vec4 pixel;
  void main(){pixel=texture(b,uv);}`;
  const upscale = `#version 300 es
  precision highp float; uniform sampler2D b; uniform vec2 size; uniform float sharpness; in vec2 uv; out vec4 pixel;
  // Catmull-Rom reconstruction using the linear sampler for the two middle taps.
  vec3 cubic(vec2 p){
    vec2 texel=p*size-.5, base=floor(texel), t=fract(texel), t2=t*t, t3=t2*t;
    vec2 w0=-.5*t+t2-.5*t3,w1=1.-2.5*t2+1.5*t3,w2=.5*t+2.*t2-1.5*t3,w3=-.5*t2+.5*t3;
    vec2 center=w1+w2, middle=(base+.5+w2/center)/size;
    vec2 left=(base-.5)/size, right=(base+2.5)/size;
    vec3 c=texture(b,vec2(left.x,left.y)).rgb*w0.x*w0.y;
    c+=texture(b,vec2(middle.x,left.y)).rgb*center.x*w0.y;
    c+=texture(b,vec2(right.x,left.y)).rgb*w3.x*w0.y;
    c+=texture(b,vec2(left.x,middle.y)).rgb*w0.x*center.y;
    c+=texture(b,middle).rgb*center.x*center.y;
    c+=texture(b,vec2(right.x,middle.y)).rgb*w3.x*center.y;
    c+=texture(b,vec2(left.x,right.y)).rgb*w0.x*w3.y;
    c+=texture(b,vec2(middle.x,right.y)).rgb*center.x*w3.y;
    c+=texture(b,right).rgb*w3.x*w3.y;
    return c;
  }
  void main(){vec2 d=1./size;vec3 c=cubic(uv);vec3 blur=(texture(b,uv+vec2(d.x,0)).rgb+texture(b,uv-vec2(d.x,0)).rgb+texture(b,uv+vec2(0,d.y)).rgb+texture(b,uv-vec2(0,d.y)).rgb)*.25;pixel=vec4(clamp(c+(c-blur)*sharpness,0.,1.),1);}`;
  const render = `#version 300 es
  precision highp float;
  uniform sampler2D a,b,field; uniform vec2 size; uniform float phase,sharpness; in vec2 uv; out vec4 pixel;
  vec3 sampleFrame(vec2 p){if(phase>.9)return texture(b,p).rgb;vec2 d=(texture(field,p).rg*64.-32.)/size;
  return mix(texture(a,p-d*.5).rgb,texture(b,p+d*.5).rgb,.5);}
  void main(){pixel=vec4(sampleFrame(uv),1);}`;
  let session;
  function stop() {
    if (!session) return;
    const s = session;
    session = null;
    cancelAnimationFrame(s.raf);
    if (s.callback) s.video.cancelVideoFrameCallback(s.callback);
    s.reader?.cancel().catch(() => {});
    s.track?.stop();
    s.latest?.close();
    s.video.removeEventListener("seeking", s.onSeek);
    s.canvas.remove();
    s.badge.remove();
    s.gl.getExtension("WEBGL_lose_context")?.loseContext();
    if (s.positionChanged) s.parent.style.position = s.originalPosition;
  }
  function start(settings) {
    stop();
    const video = [...document.querySelectorAll("video")]
      .filter((v) => v.readyState >= 2 && v.clientWidth > 0)
      .sort(
        (a, b) =>
          b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight,
      )[0];
    if (!video) throw Error("Play a video first");
    const parent = video.parentElement,
      canvas = document.createElement("canvas");
    const sourceAspect = video.videoWidth / video.videoHeight;
    const aspect =
      Math.abs(sourceAspect - 16 / 9) < 0.015 ? 16 / 9 : sourceAspect;
    canvas.dataset.neuralchrome = "inline";
    canvas.width = Math.round(settings.outputHeight * aspect);
    canvas.height = settings.outputHeight;
    Object.assign(canvas.style, {
      position: "absolute",
      pointerEvents: "none",
      zIndex: "1",
      objectFit: "contain",
      opacity: "0.999",
    });
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      preserveDrawingBuffer: false,
      powerPreference: "high-performance",
    });
    if (!gl) throw Error("WebGL2 unavailable");
    function program(source) {
      const p = gl.createProgram();
      for (const [type, src] of [
        [gl.VERTEX_SHADER, vertex],
        [gl.FRAGMENT_SHADER, source],
      ]) {
        const sh = gl.createShader(type);
        gl.shaderSource(sh, src);
        gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS))
          throw Error(gl.getShaderInfoLog(sh));
        gl.attachShader(p, sh);
        gl.deleteShader(sh);
      }
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS))
        throw Error(gl.getProgramInfoLog(p));
      return p;
    }
    const estimate = program(motion),
      draw = program(render),
      copyProgram = program(copy),
      upscaleProgram = program(upscale);
    const size = [
        Math.round(settings.inputHeight * aspect),
        settings.inputHeight,
      ],
      grid = size.map((v) => Math.ceil(v / 8));
    function texture(w, h) {
      let t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
      for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER])
        gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR);
      for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
        gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
      return t;
    }
    let a = texture(...size),
      b = texture(...size),
      field = texture(...grid),
      midpoint = texture(...size);
    const raw = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, raw);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER])
      gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
      gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      field,
      0,
    );
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const positionChanged = getComputedStyle(parent).position === "static",
      originalPosition = parent.style.position;
    if (positionChanged) parent.style.position = "relative";
    const badge = document.createElement("div");
    badge.dataset.neuralchrome = "status";
    Object.assign(badge.style, {
      position: "absolute",
      zIndex: "2",
      pointerEvents: "none",
      background: "rgba(0,0,0,.72)",
      color: "#fff",
      font: "12px system-ui,sans-serif",
      padding: "5px 8px",
      borderRadius: "4px",
      whiteSpace: "nowrap",
    });
    badge.textContent = `NeuralChrome · ${settings.outputHeight}p · Starting`;
    parent.append(canvas, badge);
    const s = (session = {
      video,
      parent,
      canvas,
      badge,
      gl,
      positionChanged,
      originalPosition,
      raf: 0,
      callback: 0,
    });
    const debug = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = debug
      ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)
      : gl.getParameter(gl.RENDERER);
    let rawWidth = 0,
      rawHeight = 0,
      ticks = 0;
    let frames = 0,
      generated = 0,
      source = 0,
      pending = false,
      ready = false,
      lastReport = 0,
      lastDecoded = -1,
      nextOutputAt = 0,
      videoCallbacks = 0,
      reportFrames = 0,
      reportGenerated = 0,
      reportSource = 0,
      reportTicks = 0;
    s.onSeek = () => {
      pending = false;
      ready = false;
      nextOutputAt = 0;
      s.latest?.close();
      s.latest = null;
    };
    video.addEventListener("seeking", s.onSeek);
    canvas.addEventListener("webglcontextlost", () => {
      if (session !== s) return;
      stop();
      chrome.runtime
        .sendMessage({
          target: "background",
          command: "status",
          capture: {
            state: "Error",
            error: "WebGL context lost. Restart video processing.",
          },
        })
        .catch(() => {});
    });
    const bind = (p, name, t, unit) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.uniform1i(gl.getUniformLocation(p, name), unit);
    };
    function target(t, w, h) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_2D,
        t,
        0,
      );
      gl.viewport(0, 0, w, h);
    }
    function renderFrame(phase) {
      if (phase < 1) {
        target(midpoint, ...size);
        gl.useProgram(draw);
        bind(draw, "a", a, 0);
        bind(draw, "b", b, 1);
        bind(draw, "field", field, 2);
        gl.uniform2f(gl.getUniformLocation(draw, "size"), ...size);
        gl.uniform1f(gl.getUniformLocation(draw, "phase"), phase);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        generated++;
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.useProgram(upscaleProgram);
      bind(upscaleProgram, "b", phase < 1 ? midpoint : b, 0);
      gl.uniform2f(gl.getUniformLocation(upscaleProgram, "size"), ...size);
      gl.uniform1f(
        gl.getUniformLocation(upscaleProgram, "sharpness"),
        settings.sharpness,
      );
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      frames++;
    }
    function decoded(now, sourceFrame = video) {
      if (session !== s) return;
      try {
        [a, b] = [b, a];
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, raw);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        if (
          rawWidth !== (sourceFrame.displayWidth || video.videoWidth) ||
          rawHeight !== (sourceFrame.displayHeight || video.videoHeight)
        ) {
          rawWidth = sourceFrame.displayWidth || video.videoWidth;
          rawHeight = sourceFrame.displayHeight || video.videoHeight;
          gl.texImage2D(
            gl.TEXTURE_2D,
            0,
            gl.RGBA,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            sourceFrame,
          );
        } else
          gl.texSubImage2D(
            gl.TEXTURE_2D,
            0,
            0,
            0,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            sourceFrame,
          );
        target(b, ...size);
        gl.useProgram(copyProgram);
        bind(copyProgram, "b", raw, 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        if (!ready && gl.getError() !== gl.NO_ERROR)
          throw Error("Video texture upload failed");
        source++;
        if (ready && settings.interpolation) {
          target(field, ...grid);
          gl.useProgram(estimate);
          bind(estimate, "a", a, 0);
          bind(estimate, "b", b, 1);
          gl.uniform2f(gl.getUniformLocation(estimate, "size"), ...size);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
          renderFrame(0);
          pending = true;
        } else renderFrame(1);
        ready = true;
        canvas.style.visibility = "visible";
      } catch (e) {
        stop();
        chrome.runtime
          .sendMessage({
            target: "background",
            command: "status",
            capture: { state: "Error", error: String(e) },
          })
          .catch(() => {});
      }
    }
    function tick(now) {
      if (session !== s) return;
      if (!video.isConnected) {
        stop();
        chrome.runtime
          .sendMessage({
            target: "background",
            command: "status",
            capture: { state: "Stopped" },
          })
          .catch(() => {});
        return;
      }
      ticks++;
      const r = video.getBoundingClientRect(),
        p = parent.getBoundingClientRect();
      const geometry = {
        left: r.left - p.left + "px",
        top: r.top - p.top + "px",
        width: r.width + "px",
        height: r.height + "px",
      };
      for (const [key, value] of Object.entries(geometry))
        if (canvas.style[key] !== value) canvas.style[key] = value;
      badge.style.left = r.left - p.left + 8 + "px";
      badge.style.top = r.top - p.top + 8 + "px";
      const count = video.getVideoPlaybackQuality().totalVideoFrames;
      const changed =
        count !== lastDecoded || (!ready && video.readyState >= 2);
      const interval = settings.interpolation
        ? 1000 / settings.interpolation
        : 0;
      const due = now + 1 >= nextOutputAt;
      let presented = false;
      if (due && pending) {
        renderFrame(1);
        pending = false;
        presented = true;
      } else if (
        due &&
        !pending &&
        video.readyState >= 2 &&
        (s.reader ? s.latest : changed)
      ) {
        lastDecoded = count;
        const frame = s.latest;
        s.latest = null;
        try {
          decoded(now, frame || video);
          presented = true;
        } finally {
          frame?.close();
        }
      }
      if (presented)
        nextOutputAt = Math.max(nextOutputAt + interval, now - interval / 2);
      if (!lastReport) lastReport = now;
      if (now - lastReport >= 1000) {
        const sec = (now - lastReport) / 1000;
        lastReport = now;
        const windowFrames = frames - reportFrames,
          windowGenerated = generated - reportGenerated,
          windowSource = source - reportSource,
          windowTicks = ticks - reportTicks;
        reportFrames = frames;
        reportGenerated = generated;
        reportSource = source;
        reportTicks = ticks;
        badge.textContent = `NeuralChrome · ${settings.outputHeight}p · ${Math.round(windowFrames / sec)} FPS${settings.interpolation ? ` (${Math.round(windowGenerated / sec)} generated)` : ""}`;
        chrome.runtime
          .sendMessage({
            target: "background",
            command: "status",
            capture: {
              state: ready ? "Active" : "Starting",
              inline: true,
              videoRegion: true,
              frames,
              generatedFrames: generated,
              generatedFps: windowGenerated / sec,
              presentedFps: windowFrames / sec,
              originalFps: windowSource / sec,
              renderFps: windowSource / sec,
              renderer,
              videoCallbacks,
              trackReader: !!s.reader,
              refreshFps: windowTicks / sec,
              outputHeight: canvas.height,
              inputHeight: size[1],
              paused: video.paused,
              mediaTime: video.currentTime,
              decodedFrames: count,
              sourceWidth: video.videoWidth,
              sourceHeight: video.videoHeight,
            },
          })
          .catch(() => {});
      }
      s.raf = requestAnimationFrame(tick);
    }
    async function readVideo() {
      try {
        const captured = video.captureStream();
        for (const audioTrack of captured.getAudioTracks()) audioTrack.stop();
        s.track = captured.getVideoTracks()[0];
        if (!s.track) return;
        s.reader = new MediaStreamTrackProcessor({
          track: s.track,
          maxBufferSize: 1,
        }).readable.getReader();
        while (session === s) {
          const next = await s.reader.read();
          if (next.done) break;
          if (session !== s) {
            next.value.close();
            break;
          }
          s.latest?.close();
          s.latest = next.value;
        }
      } catch (e) {
        // Fall back to the video element if captureStream is unavailable.
      } finally {
        s.reader = null;
        s.track?.stop();
      }
    }
    function onVideo() {
      if (session !== s) return;
      videoCallbacks++;
      s.callback = video.requestVideoFrameCallback(onVideo);
    }
    if (typeof MediaStreamTrackProcessor !== "undefined") readVideo();
    canvas.style.visibility = "hidden";
    s.callback = video.requestVideoFrameCallback(onVideo);
    s.raf = requestAnimationFrame(tick);
  }
  globalThis.neuralChromePlayer = { start, stop };
  addEventListener("pagehide", () => {
    if (session) {
      stop();
      chrome.runtime
        .sendMessage({
          target: "background",
          command: "status",
          capture: { state: "Stopped" },
        })
        .catch(() => {});
    }
  });
})();
