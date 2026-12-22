import puppeteer from "puppeteer";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import assert from "node:assert/strict";
const html = fs.readFileSync("../examples/video.html");
const targetFps = Number(process.argv[2] || 60);
const videoUrl = process.argv[3];
const inputHeight = Number(process.argv[4] || 360),
  outputHeight = Number(process.argv[5] || 1080);
const clip = process.env.NEURALCHROME_TEST_CLIP;
const chromePath = process.env.NEURALCHROME_CHROME_PATH;
const youtubeQuality = process.env.NEURALCHROME_YOUTUBE_QUALITY;
assert([60, 120].includes(targetFps));
const server = http.createServer((req, res) => {
  if (clip && req.url === "/clip.webm") {
    res.setHeader("Content-Type", "video/webm");
    res.setHeader("Content-Length", fs.statSync(clip).size);
    fs.createReadStream(clip).pipe(res);
    return;
  }
  res.setHeader("Content-Type", "text/html");
  res.end(
    clip
      ? '<html><body style="background:#111"><video style="width:90vw;max-width:1280px" src="/clip.webm" controls autoplay loop></video></body></html>'
      : html,
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const root = path.resolve("dist"),
  origin = JSON.parse(fs.readFileSync("../native-host.json", "utf8"))
    .allowed_origins[0];
const browser = await puppeteer.launch({
  headless: false,
  ...(chromePath ? { executablePath: chromePath } : {}),
  pipe: true,
  enableExtensions: [root],
  args: ["--autoplay-policy=no-user-gesture-required"],
  userDataDir: fs.mkdtempSync(
    path.resolve("../tests/scene-profile-video-capture-"),
  ),
});
try {
  const extension = (await browser.extensions()).get(origin.split("/")[2]);
  assert(extension);
  const settings = await browser.newPage();
  await settings.goto(origin + "index.html");
  await settings.evaluate(
    async (sdkReport, videoSettings, sdkPath) =>
      chrome.storage.local.set({
        sdkReport,
        sdkPath,
        videoSettings,
      }),
    JSON.parse(fs.readFileSync("../docs/hardware-probe.json", "utf8")),
    { inputHeight, outputHeight, sharpness: 0.3, interpolation: targetFps },
    path.resolve("../../streamline-sdk-v2.14.16"),
  );
  const page = await browser.newPage();
  await page.goto(
    videoUrl ||
      "http://127.0.0.1:" + server.address().port + "/?fps=" + targetFps / 2,
    { waitUntil: "domcontentloaded", timeout: 45000 },
  );
  if (!videoUrl && !clip) await page.click("#generate");
  else {
    await page.waitForSelector("video", { timeout: 30000 });
    await page.evaluate(() => {
      const video = document.querySelector("video");
      video.muted = false;
      video.play().catch(() => {});
    });
  }
  await page.waitForFunction(
    () =>
      document.querySelector("video")?.readyState >= 2 &&
      !document.querySelector("video").paused,
    { timeout: 30000 },
  );
  if (videoUrl && youtubeQuality) {
    await new Promise((resolve) => setTimeout(resolve, 5000));
    await page.bringToFront();
    await page.hover(".html5-video-player");
    await page.click(".ytp-settings-button");
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll(".ytp-menuitem-label")].some((el) =>
          /Quality|Качество/i.test(el.textContent),
        ),
      { polling: 100 },
    );
    await page.evaluate(() =>
      [...document.querySelectorAll(".ytp-menuitem-label")]
        .find((el) => /Quality|Качество/i.test(el.textContent))
        .closest(".ytp-menuitem")
        .click(),
    );
    await page.waitForFunction(
      (q) =>
        [...document.querySelectorAll(".ytp-menuitem-label")].some((el) =>
          el.textContent.includes(q),
        ),
      { polling: 100 },
      youtubeQuality,
    );
    await page.evaluate(
      (q) =>
        [...document.querySelectorAll(".ytp-menuitem-label")]
          .find((el) => el.textContent.includes(q))
          .closest(".ytp-menuitem")
          .click(),
      youtubeQuality,
    );
    await page.waitForFunction(
      (q) =>
        document.querySelector("video").videoHeight >= parseInt(q) &&
        !document.querySelector("video").paused,
      { polling: 100, timeout: 45000 },
      youtubeQuality,
    );
  }
  console.log(
    "Video dimensions",
    await page.evaluate(() => ({
      width: document.querySelector("video").videoWidth,
      height: document.querySelector("video").videoHeight,
    })),
  );
  await page.bringToFront();
  await extension.triggerAction(page);
  const popupTarget = await browser.waitForTarget(
    (t) => t.url() === origin + "index.html" && t !== settings.target(),
    { timeout: 15000 },
  );
  const popup = await popupTarget.asPage();
  popup.on("pageerror", (e) => console.error("popup", e));
  console.log("Popup opened", popup.url());
  await popup.waitForFunction(
    () =>
      Array.from(document.querySelectorAll("button")).some((b) =>
        b.textContent.includes("Start Video Processing"),
      ),
    { timeout: 15000, polling: 100 },
  );
  console.log(await popup.evaluate(() => document.body.innerText));
  const cachedReport = await popup.evaluate(
    async () =>
      (await chrome.storage.local.get("sdkReport")).sdkReport?.initialized,
  );
  assert.equal(
    cachedReport,
    true,
    "Popup should have the cached hardware report",
  );
  await popup.waitForFunction(
    () =>
      Array.from(document.querySelectorAll("button")).some(
        (b) => b.textContent.includes("Start Video Processing") && !b.disabled,
      ),
    { timeout: 30000, polling: 100 },
  );
  await popup.select(
    ".video-settings label:nth-of-type(1) select",
    String(inputHeight),
  );
  await popup.select(
    ".video-settings label:nth-of-type(2) select",
    String(outputHeight),
  );
  await popup.select(
    ".video-settings label:nth-of-type(4) select",
    String(targetFps),
  );
  const controls = await popup.$$eval(".video-settings select", (elements) =>
    elements.map((el) => Number(el.value)),
  );
  assert.deepEqual(controls, [inputHeight, outputHeight, targetFps]);
  const interpolationControl = ".video-settings label:nth-of-type(4) select";
  await popup.select(interpolationControl, "0");
  await popup.waitForFunction(
    async () =>
      (await chrome.storage.local.get("videoSettings")).videoSettings
        .interpolation === 0,
    { polling: 100 },
  );
  await popup.select(interpolationControl, String(targetFps));
  await popup.waitForFunction(
    async () =>
      (await chrome.storage.local.get("videoSettings")).videoSettings
        .interpolation ===
      Number(
        document.querySelector(".video-settings label:nth-of-type(4) select")
          .value,
      ),
    { polling: 100 },
  );
  await popup.evaluate(() =>
    Array.from(document.querySelectorAll("button"))
      .find((b) => b.textContent.includes("Start Video Processing"))
      .click(),
  );
  console.log("Start clicked");
  await page.bringToFront();
  const samples = [];
  let firstActive = 0;
  for (let attempt = 0; attempt < 45; attempt++) {
    const { capture } = await settings.evaluate(() =>
      chrome.storage.session.get("capture"),
    );
    console.log("Capture status", capture);
    if (capture?.state === "Error") break;
    if (capture?.state === "Active" && capture.generatedFrames >= 10) {
      if (!firstActive) firstActive = Date.now();
      samples.push(capture);
      if (Date.now() - firstActive >= 12000 && capture.generatedFrames >= 60)
        break;
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  const { capture } = await settings.evaluate(() =>
    chrome.storage.session.get("capture"),
  );
  console.log(capture);
  assert.equal(capture.state, "Active");
  assert(capture.videoRegion);
  assert(capture.generatedFrames >= 60);
  assert(capture.inline);
  const overlay = await page.evaluate(() => {
    const c = document.querySelector("canvas[data-neuralchrome=inline]");
    const v = document.querySelector("video");
    return {
      width: c?.width,
      height: c?.height,
      playing: !v.paused,
      muted: v.muted,
      visible: c?.getBoundingClientRect().width > 0,
    };
  });
  assert(overlay.visible && overlay.playing && !overlay.muted);
  assert.equal(overlay.height, outputHeight);
  assert.equal(capture.outputHeight, outputHeight);
  let audioRms = await page.evaluate(async () => {
    const video = document.querySelector("video"),
      stream = video.captureStream(),
      tracks = stream.getAudioTracks();
    if (!tracks.length) {
      stream.getTracks().forEach((t) => t.stop());
      return 0;
    }
    const context = new AudioContext();
    await context.resume();
    const analyser = context.createAnalyser();
    context.createMediaStreamSource(stream).connect(analyser);
    const data = new Float32Array(analyser.fftSize);
    let peak = 0;
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setTimeout(r, 100));
      analyser.getFloatTimeDomainData(data);
      peak = Math.max(
        peak,
        Math.sqrt(data.reduce((a, v) => a + v * v, 0) / data.length),
      );
    }
    await context.close();
    stream.getTracks().forEach((t) => t.stop());
    return peak;
  });
  assert(audioRms > 0.0001, "Original video audio must remain available");
  if (videoUrl) {
    await page.hover(".html5-video-player");
    await page.screenshot({ path: "../docs/inline-player-youtube.png" });
    await page.click(".ytp-play-button");
    await page.waitForFunction(() => document.querySelector("video").paused, {
      polling: 100,
      timeout: 10000,
    });
    await page.click(".ytp-play-button");
    await page.waitForFunction(() => !document.querySelector("video").paused, {
      polling: 100,
      timeout: 10000,
    });
  }

  const resolutionSuffix =
    inputHeight === 360 && outputHeight === 1080
      ? ""
      : `-${inputHeight}p-to-${outputHeight}p`;
  fs.writeFileSync(
    `../docs/inline-video-e2e-${chromePath ? "stable-" : ""}${videoUrl ? "youtube-" : clip ? "encoded-" : ""}${targetFps}${resolutionSuffix}.json`,
    JSON.stringify(
      {
        targetFps,
        videoUrl,
        settingsPersistenceChecked: true,
        audioRms,
        playerControlsChecked: !!videoUrl,
        ...capture,
        samples,
      },
      null,
      2,
    ),
  );
  const stopped = await settings.evaluate(async () => {
    const result = await chrome.runtime.sendMessage({
      target: "background",
      command: "stop",
    });
    return { result, ...(await chrome.storage.session.get("capture")) };
  });
  assert.equal(stopped.result.ok, true);
  assert.equal(stopped.capture.state, "Stopped");
  assert.equal(
    await page.evaluate(
      () => !!document.querySelector("canvas[data-neuralchrome=inline]"),
    ),
    false,
  );
} finally {
  await browser.close();
  server.close();
}
