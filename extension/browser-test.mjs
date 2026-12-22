import puppeteer from "puppeteer";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import crypto from "node:crypto";
const extension = path.resolve("dist");
const key = JSON.parse(
  fs.readFileSync(path.join(extension, "manifest.json"), "utf8"),
).key;
const id = crypto
  .createHash("sha256")
  .update(Buffer.from(key, "base64"))
  .digest("hex")
  .slice(0, 32)
  .replace(/[0-9a-f]/g, (c) => String.fromCharCode(97 + parseInt(c, 16)));
const browser = await puppeteer.launch({
  headless: false,
  pipe: true,
  enableExtensions: [extension],
  userDataDir: fs.mkdtempSync(path.resolve("../tests/chrome-profile-")),
  args: ["--window-size=1400,950", "--no-first-run"],
});
try {
  const page = await browser.newPage();
  page.on("console", (msg) => console.log("chrome:", msg.text()));
  page.on("pageerror", (err) => console.log("pageerror:", err.message));
  await page.setViewport({ width: 420, height: 700 });
  await page.goto("chrome-extension://" + id + "/index.html");
  await page.waitForFunction(
    () =>
      document.body.innerText.includes("RTX 3060") &&
      document.body.innerText.includes("Host online"),
    { timeout: 90000 },
  );
  assert.match(await page.$eval("body", (el) => el.innerText), /Host online/);
  await page.screenshot({ path: "../docs/popup.png", fullPage: true });
  await page.setViewport({ width: 1400, height: 950 });
  await page.goto("chrome-extension://" + id + "/index.html?advanced=1");
  await page.waitForFunction(
    () =>
      document.body.innerText.includes("RTX 3060") &&
      document.body.innerText.includes("Host online"),
    { timeout: 90000 },
  );
  await page.screenshot({ path: "../docs/dashboard.png", fullPage: true });
  await page.evaluate(() =>
    Array.from(document.querySelectorAll("button"))
      .find((b) => b.textContent.trim() === "Streamline SDK")
      .click(),
  );
  await page.waitForFunction(() =>
    document.body.innerText.includes("sl.interposer.dll"),
  );
  await page.screenshot({ path: "../docs/sdk.png", fullPage: true });
  // Exercise failed SDK validation, then restore a known valid bin path.
  const validPath = path.resolve("../../streamline-sdk-v2.14.16/bin");
  await page.$eval("input", (el) => {
    el.value = "";
    el.focus();
  });
  await page.keyboard.type(path.resolve("../missing-sdk"));
  await page.evaluate(() =>
    Array.from(document.querySelectorAll("button"))
      .find((b) => b.textContent.includes("Validate SDK"))
      .click(),
  );
  await page.waitForFunction(
    () => document.body.innerText.includes("SDK Missing"),
    { timeout: 90000 },
  );
  await page.click("input", { clickCount: 3 });
  await page.keyboard.down("Control");await page.keyboard.press("a");await page.keyboard.up("Control");
  await page.keyboard.type(validPath);
  await page.evaluate(() =>
    Array.from(document.querySelectorAll("button"))
      .find((b) => b.textContent.includes("Validate SDK"))
      .click(),
  );
  await page.waitForFunction(
    () =>
      document.body.innerText.includes("Result::eOk") &&
      document.body.innerText.includes("Loaded"),
    { timeout: 90000 },
  );
  console.log(
    "Chrome for Testing: popup, dashboard, native connection, SDK page, invalid and bin paths passed",
  );
} finally {
  const processHandle=browser.process();await Promise.race([browser.close(),new Promise(resolve=>setTimeout(resolve,8000))]);if(processHandle?.exitCode===null)processHandle.kill();
}
process.exit(0);

