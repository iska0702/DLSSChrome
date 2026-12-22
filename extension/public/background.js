const host = "com.neuralchrome.host";
const offscreenUrl = "offscreen.html";
let starting = false;
async function videoRegion(tabId) {
  try {
    const [entry] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const candidates = Array.from(document.querySelectorAll("video"))
          .map((video) => ({ video, rect: video.getBoundingClientRect() }))
          .filter(
            ({ video, rect }) =>
              video.readyState >= 2 && rect.width > 0 && rect.height > 0,
          );
        candidates.sort(
          (a, b) => b.rect.width * b.rect.height - a.rect.width * a.rect.height,
        );
        const selected = candidates[0];
        if (!selected) return null;
        const { video, rect } = selected;
        let left = rect.left,
          top = rect.top,
          width = rect.width,
          height = rect.height;
        if (
          getComputedStyle(video).objectFit === "contain" &&
          video.videoWidth &&
          video.videoHeight
        ) {
          const scale = Math.min(
            width / video.videoWidth,
            height / video.videoHeight,
          );
          const contentWidth = video.videoWidth * scale,
            contentHeight = video.videoHeight * scale;
          left += (width - contentWidth) / 2;
          top += (height - contentHeight) / 2;
          width = contentWidth;
          height = contentHeight;
        }
        const x = Math.max(0, left),
          y = Math.max(0, top),
          right = Math.min(innerWidth, left + width),
          bottom = Math.min(innerHeight, top + height);
        if (right <= x || bottom <= y) return null;
        return {
          x: x / innerWidth,
          y: y / innerHeight,
          width: (right - x) / innerWidth,
          height: (bottom - y) / innerHeight,
          sourceWidth: video.videoWidth,
          sourceHeight: video.videoHeight,
        };
      },
    });
    return entry?.result || null;
  } catch {
    return null;
  }
}
function native(command, path, sharpness, videoSettings) {
  return new Promise((resolve, reject) => {
    const port = chrome.runtime.connectNative(host);
    let completed = false;
    port.onMessage.addListener((result) => {
      completed = true;
      port.disconnect();
      if (result.error) reject(new Error(result.error));
      else resolve(result);
    });
    port.onDisconnect.addListener(() => {
      if (!completed)
        reject(
          new Error(chrome.runtime.lastError?.message || "Host disconnected"),
        );
    });
    port.postMessage({ command, path, sharpness, ...videoSettings });
  });
}
async function documentReady() {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [chrome.runtime.getURL(offscreenUrl)],
  });
  if (!contexts.length)
    await chrome.offscreen.createDocument({
      url: offscreenUrl,
      reasons: ["USER_MEDIA"],
      justification:
        "Process a user-selected tab and preserve its original audio",
    });
}
async function start(path) {
  if (starting) return;
  starting = true;
  try {
    const [tab] = await chrome.tabs.query({
      active: true,
      lastFocusedWindow: true,
    });
    if (!tab?.id) throw new Error("No active tab");
    const { videoSettings: inlineSettings } =
      await chrome.storage.local.get("videoSettings");
    const inlineRegion = await videoRegion(tab.id);
    if (inlineRegion) {
      await chrome.storage.session.set({
        capture: { state: "Starting", inline: true, tabId: tab.id },
      });
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["inline-player.js"],
      });
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: (settings) => globalThis.neuralChromePlayer.start(settings),
        args: [
          {
            inputHeight: 720,
            outputHeight: 1440,
            sharpness: 0.3,
            interpolation: 0,
            ...inlineSettings,
          },
        ],
      });
      return;
    }
    if (tab.url && /(^|\.)youtube\.com$/.test(new URL(tab.url).hostname))
      throw new Error("Play a YouTube video before starting processing");
    const streamId = await chrome.tabCapture.getMediaStreamId({
      targetTabId: tab.id,
    });
    const region = await videoRegion(tab.id);
    await documentReady();
    await chrome.storage.session.set({ capture: { state: "Starting" } });
    const {
      profiles,
      selectedProfile,
      videoSettings: savedSettings,
    } = await chrome.storage.local.get([
      "profiles",
      "selectedProfile",
      "videoSettings",
    ]);
    const videoSettings = {
      inputHeight: 720,
      outputHeight: 1440,
      sharpness: 0.3,
      interpolation: 0,
      ...savedSettings,
    };
    const domain = tab.url ? new URL(tab.url).hostname : "";
    const chosen =
      profiles?.find(
        (p) =>
          p.domain && (domain === p.domain || domain.endsWith("." + p.domain)),
      ) || profiles?.find((p) => p.id === selectedProfile);
    const sharpness = savedSettings?.sharpness ?? chosen?.sharpness ?? 0.3;
    const endpoint = await native("startCapture", path, sharpness, {
      ...videoSettings,
      sharpness,
      targetFps: videoSettings.interpolation,
    });
    const result = await chrome.runtime.sendMessage({
      target: "offscreen",
      command: "start",
      streamId,
      endpoint,
      region,
      tabId: tab.id,
      inputHeight: videoSettings.inputHeight,
      interpolation: videoSettings?.interpolation ?? 0,
    });
    if (result?.error) throw new Error(result.error);
  } catch (e) {
    await chrome.storage.session.set({
      capture: { state: "Error", error: String(e) },
    });
    throw e;
  } finally {
    starting = false;
  }
}
async function stop() {
  const { capture } = await chrome.storage.session.get("capture");
  if (capture?.inline && capture.tabId) {
    await chrome.scripting
      .executeScript({
        target: { tabId: capture.tabId },
        func: () => globalThis.neuralChromePlayer?.stop(),
      })
      .catch(() => {});
  }
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
  });
  if (contexts.length) {
    await chrome.runtime
      .sendMessage({ target: "offscreen", command: "stop" })
      .catch(() => {});
    await chrome.offscreen.closeDocument();
  }
  await chrome.storage.session.set({ capture: { state: "Stopped" } });
}
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message.target !== "background") return;
  if (message.command === "start")
    start(message.path).then(
      () => reply({ ok: true }),
      (e) => reply({ error: String(e) }),
    );
  else if (message.command === "stop")
    stop().then(
      () => reply({ ok: true }),
      (e) => reply({ error: String(e) }),
    );
  else if (message.command === "status") {
    chrome.storage.session
      .get("capture")
      .then(async ({ capture }) => {
        if (sender.tab && (!capture?.inline || capture.tabId !== sender.tab.id))
          return;
        await chrome.storage.session.set({
          capture: {
            ...message.capture,
            ...(sender.tab ? { inline: true, tabId: sender.tab.id } : {}),
          },
        });
      })
      .then(() => reply({ ok: true }));
  } else if (message.command === "videoRegion") {
    videoRegion(message.tabId).then((region) => reply({ region }));
  } else return;
  return true;
});
chrome.commands.onCommand.addListener(async (command) => {
  if (command !== "toggle-processing") return;
  const { capture } = await chrome.storage.session.get("capture");
  if (["Starting", "Active", "Capturing"].includes(capture?.state))
    return stop();
  const { sdkPath } = await chrome.storage.local.get("sdkPath");
  start(sdkPath || "").catch(() => {});
});

async function clearInlineTab(tabId) {
  const { capture } = await chrome.storage.session.get("capture");
  if (capture?.inline && capture.tabId === tabId)
    await chrome.storage.session.set({ capture: { state: "Stopped" } });
}
chrome.tabs.onRemoved.addListener(clearInlineTab);
