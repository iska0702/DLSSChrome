const video = document.querySelector("video"),
  canvas = document.querySelector("canvas"),
  ctx = canvas.getContext("2d", { willReadFrequently: true });
let stream,
  audio,
  analyser,
  endpoint,
  reader,
  heartbeat,
  running = false;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let frameSequence = 0;
function status(capture) {
  chrome.runtime
    .sendMessage({ target: "background", command: "status", capture })
    .catch(() => {});
}
async function post(route, body) {
  const address = endpoint;
  const sequence = body ? String(++frameSequence) : "";
  let response;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      response = await fetch("http://127.0.0.1:" + address.port + "/" + route, {
        method: "POST",
        headers: {
          "X-Neural-Token": address.token,
          "X-Neural-Sequence": sequence,
          "Content-Type": "application/octet-stream",
        },
        body,
        cache: "no-store",
        signal: AbortSignal.timeout(10000),
      });
      break;
    } catch (e) {
      if (!body || !running || attempt === 2) throw e;
    }
  }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || response.statusText);
  return data;
}
async function stop() {
  running = false;
  clearInterval(heartbeat);
  heartbeat = undefined;
  if (reader) await reader.cancel().catch(() => {});
  reader = null;
  if (stream) stream.getTracks().forEach((track) => track.stop());
  video.srcObject = null;
  if (audio) await audio.close().catch(() => {});
  if (endpoint) await post("stop").catch(() => {});
  stream = audio = analyser = endpoint = null;
  status({ state: "Stopped" });
}
async function start(message) {
  if (running) throw new Error("Capture is already running");
  endpoint = message.endpoint;
  stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      mandatory: {
        chromeMediaSource: "tab",
        chromeMediaSourceId: message.streamId,
      },
    },
    video: {
      mandatory: {
        chromeMediaSource: "tab",
        chromeMediaSourceId: message.streamId,
        maxFrameRate: message.interpolation === 60 ? 30 : 60,
        maxHeight: Math.max(720, message.inputHeight ?? 720),
        maxWidth: Math.max(
          1280,
          Math.round(((message.inputHeight ?? 720) * 16) / 9),
        ),
      },
    },
  });
  audio = new AudioContext();
  analyser = audio.createAnalyser();
  analyser.fftSize = 1024;
  audio
    .createMediaStreamSource(stream)
    .connect(analyser)
    .connect(audio.destination);
  const audioSamples = new Float32Array(analyser.fftSize);
  await audio.resume();
  video.srcObject = stream;
  await video.play();
  stream
    .getVideoTracks()[0]
    .addEventListener("ended", () => stop(), { once: true });
  running = true;
  status({ state: "Capturing" });
  let rendererConfig;
  for (let attempt = 0; attempt < 90 && running; attempt++) {
    try {
      const ready = await post("ready");
      canvas.width = ready.width;
      canvas.height = ready.height;
      rendererConfig = ready;
      break;
    } catch (e) {
      if (attempt === 89)
        throw new Error("Native renderer startup timeout: " + String(e));
      await delay(1000);
    }
  }
  if (!running) return;
  heartbeat = setInterval(() => {
    if (running) post("ready").catch(() => {});
  }, 20000);
  if (typeof MediaStreamTrackProcessor !== "undefined") {
    reader = new MediaStreamTrackProcessor({
      track: stream.getVideoTracks()[0],
      maxBufferSize: 1,
    }).readable.getReader();
  }
  let region = message.region,
    regionUpdated = 0;
  let pendingResult = null;
  let lastAcceptedTimestamp = -Infinity;
  let measuredFrames = 0,
    measuredStart = performance.now(),
    lastTime = -1,
    originalStart = video.getVideoPlaybackQuality().totalVideoFrames;
  while (running) {
    let frame;
    if (reader) {
      const next = await reader.read();
      if (next.done) break;
      frame = next.value;
    } else {
      await delay(5);
      const sourceFrame = video.getVideoPlaybackQuality().totalVideoFrames;
      if (sourceFrame === lastTime || video.readyState < 2) continue;
      lastTime = sourceFrame;
    }
    if (!running) {
      frame?.close();
      break;
    }
    const timestamp = frame ? frame.timestamp / 1000 : performance.now();
    if (
      message.interpolation &&
      timestamp - lastAcceptedTimestamp < 1000 / message.interpolation
    ) {
      frame?.close();
      continue;
    }
    lastAcceptedTimestamp = timestamp;
    if (performance.now() - regionUpdated > 1000) {
      regionUpdated = performance.now();
      const next = await chrome.runtime
        .sendMessage({
          target: "background",
          command: "videoRegion",
          tabId: message.tabId,
        })
        .catch(() => null);
      region = next?.region || null;
    }
    const sourceWidth = frame?.displayWidth ?? video.videoWidth,
      sourceHeight = frame?.displayHeight ?? video.videoHeight;
    const sx = region ? Math.round(region.x * sourceWidth) : 0,
      sy = region ? Math.round(region.y * sourceHeight) : 0,
      sw = region
        ? Math.max(1, Math.round(region.width * sourceWidth))
        : sourceWidth,
      sh = region
        ? Math.max(1, Math.round(region.height * sourceHeight))
        : sourceHeight;
    const scale = Math.min(canvas.width / sw, canvas.height / sh);
    const width = sw * scale,
      height = sh * scale;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(
      frame ?? video,
      sx,
      sy,
      sw,
      sh,
      (canvas.width - width) / 2,
      (canvas.height - height) / 2,
      width,
      height,
    );
    frame?.close();
    const currentFrame = new Uint8Array(
      ctx.getImageData(0, 0, canvas.width, canvas.height).data.buffer,
    );
    if (pendingResult) await pendingResult;
    if (!running) break;
    pendingResult = post("frame", currentFrame).then((data) => {
      if (!running) return;
      measuredFrames++;
      if (measuredFrames === 1 || measuredFrames % 15 === 0) {
        analyser.getFloatTimeDomainData(audioSamples);
        const audioRms = Math.sqrt(
          audioSamples.reduce((sum, sample) => sum + sample * sample, 0) /
            audioSamples.length,
        );
        status({
          state: "Active",
          captureSettings: (({ width, height, frameRate }) => ({
            width,
            height,
            frameRate,
          }))(stream.getVideoTracks()[0].getSettings()),
          audioActive:
            audio.state === "running" &&
            stream
              .getAudioTracks()
              .some((track) => track.readyState === "live"),
          audioRms,
          frameReader: !!reader,
          outputWidth: rendererConfig.outputWidth,
          outputHeight: rendererConfig.outputHeight,
          inputWidth: rendererConfig.width,
          inputHeight: rendererConfig.height,
          sourceWidth: region?.sourceWidth,
          sourceHeight: region?.sourceHeight,
          frames: data.frames,
          generatedFrames: data.generatedFrames,
          videoRegion: !!region,
          generatedFps: data.generatedFps,
          presentedFps: data.presentCallsFps,
          gpuMs: data.gpuMs,
          processVramBytes: data.processVramBytes,
          originalFps:
            (video.getVideoPlaybackQuality().totalVideoFrames - originalStart) /
            ((performance.now() - measuredStart) / 1000),
          renderFps:
            measuredFrames / ((performance.now() - measuredStart) / 1000),
        });
      }
    });
    pendingResult.catch(() => {});
  }
  if (pendingResult) await pendingResult;
}
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message.target !== "offscreen") return;
  if (message.command === "start") {
    start(message).catch(async (e) => {
      await stop();
      status({ state: "Error", error: String(e) });
    });
    reply({ ok: true });
  } else if (message.command === "stop") {
    stop().then(() => reply({ ok: true }));
    return true;
  }
});
