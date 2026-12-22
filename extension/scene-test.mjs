import puppeteer from "puppeteer";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
const mode = process.argv[2] || "1";
const reflex = process.argv[3] || "0";
const label = mode === "6" ? "dlaa" : mode === "3" ? "quality" : "dlss";
const native = JSON.parse(fs.readFileSync("../native-host.json", "utf8"));
const origin = native.allowed_origins[0],
  extension = path.resolve("dist");
const browser = await puppeteer.launch({
  headless: false,
  pipe: true,
  enableExtensions: [extension],
  userDataDir: fs.mkdtempSync(path.resolve("../tests/scene-profile-")),
  args: ["--window-size=1300,950", "--no-first-run"],
});
try {
  console.log("Chrome launched");
  const page = await browser.newPage();
  page.on("console", (m) => console.log("scene:", m.text()));
  page.on("pageerror", (e) => console.log("scene page error:", e.message));
  console.log("Opening scene");
  await page.goto(origin + "scene.html", {
    waitUntil: "domcontentloaded",
    timeout: 30000,
  });
  await page.setViewport({ width: 1150, height: 850 });
  await page.evaluate(
    async (p, report) => {
      await chrome.storage.local.set({ sdkPath: p, sdkReport: report });
    },
    path.resolve("../../streamline-sdk-v2.14.16"),
    JSON.parse(fs.readFileSync("../docs/hardware-probe.json", "utf8")),
  );
  await page.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
  console.log("Scene settings loaded");
  await page.waitForFunction(
    (mode) =>
      Array.from(document.querySelector("#mode").options).some(
        (o) => o.value === mode,
      ),
    {},
    mode,
  );
  await page.select("#mode", mode);
  if (reflex !== "0") {
    await page.waitForFunction(
      () => !document.querySelector("#reflex").disabled,
    );
    await page.select("#reflex", reflex);
  }
  await page.waitForFunction(
    () => document.documentElement.dataset.sceneReady === "true",
  );
  await page.click("#start");
  console.log("Selected mode", await page.$eval("#mode", (e) => e.value));
  await page.waitForFunction(
    () => {
      const t = document.querySelector("#state").textContent;
      return (
        t.includes("DLSS Active") || t.includes("Error") || t.includes("failed")
      );
    },
    { timeout: 120000 },
  );
  console.log(
    "Renderer status",
    await page.$eval("#state", (e) => e.textContent),
  );
  assert.match(await page.$eval("#state", (e) => e.textContent), /DLSS Active/);
  await page.waitForFunction(
    () =>
      Number(
        document.querySelector("#state").textContent.match(/(\d+) frames/)?.[1],
      ) >= 15,
    { timeout: 60000 },
  );
  const result = await page.$eval("#state", (e) => e.textContent);
  fs.writeFileSync("../docs/" + label + "-scene-result.txt", result);
  console.log(result);
  fs.copyFileSync(
    path.join(process.env.TEMP, "NeuralChrome-DLSS-scene.bmp"),
    "../docs/" + label + "-output.bmp",
  );
  await page.screenshot({
    path: "../docs/" + label + "-scene.png",
    fullPage: true,
  });
  assert.match(result, /DLSS Active/);
  if (reflex !== "0") assert.match(result, /Reflex On/);
  await page.click("#stop");
  await page.waitForFunction(
    () => document.querySelector("#state").textContent === "Stopped",
    { timeout: 20000 },
  );
} finally {
  const processHandle=browser.process();await Promise.race([browser.close(),new Promise(resolve=>setTimeout(resolve,8000))]);if(processHandle?.exitCode===null)processHandle.kill();
}
process.exit(0);

