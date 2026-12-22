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
  ...(chromePath ? {executablePath:chromePath} : {}),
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
        b.textContent.includes("Start NIS Processing"),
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
        (b) => b.textContent.includes("Start NIS Processing") && !b.disabled,
      ),
    { timeout: 30000, polling: 100 },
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
      .find((b) => b.textContent.includes("Start NIS Processing"))
      .click(),
  );
  console.log("Start clicked");
  for (let attempt = 0; attempt < 45; attempt++) {
    const { capture } = await settings.evaluate(() =>
      chrome.storage.session.get("capture"),
    );
    console.log("Capture status", capture);
    if (capture?.state === "Error" || capture?.generatedFrames >= 60) break;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  const { capture } = await settings.evaluate(() =>
    chrome.storage.session.get("capture"),
  );
  console.log(capture);
  assert.equal(capture.state, "Active");
  assert(capture.videoRegion);
  assert(capture.generatedFrames >= 60);
  assert(capture.audioActive);
  assert.equal(capture.inputHeight, inputHeight);
  assert.equal(capture.outputHeight, outputHeight);
  if (!videoUrl)
    assert(
      capture.audioRms > 0.0001,
      "Captured test tone should be present in the audio output graph",
    );
  const resolutionSuffix =
    inputHeight === 360 && outputHeight === 1080
      ? ""
      : `-${inputHeight}p-to-${outputHeight}p`;
  fs.writeFileSync(
    `../docs/video-capture-e2e-${chromePath?"stable-":""}${videoUrl ? "youtube-" : clip ? "encoded-" : ""}${targetFps}${resolutionSuffix}.json`,
    JSON.stringify(
      { targetFps, videoUrl, settingsPersistenceChecked: true, ...capture },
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
} finally {
  await browser.close();
  server.close();
}
