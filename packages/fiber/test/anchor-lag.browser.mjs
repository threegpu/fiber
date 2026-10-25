// Same-frame fiducials: a real Canvas and an HTML line during compositor scroll.
// The overlay is the negative control; an absent line or absent scroll cannot pass.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { createServer } from "vite";
import puppeteer from "puppeteer-core";
import sharp from "sharp";

const root = fileURLToPath(new URL(".", import.meta.url));
const repo = resolve(root, "../../..");
const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p && existsSync(p));
assert(executablePath, "Set CHROME_PATH to Chrome with WebGPU");
const artifacts = process.env.ANCHOR_ARTIFACTS ?? "/private/tmp/anchor-lag";
mkdirSync(artifacts, { recursive: true });
const width = 1000, height = 700;
const server = await createServer({
  configFile: false, root,
  optimizeDeps: { entries: ["anchor-lag.html"] },
  server: { host: "127.0.0.1", port: 0 },
  resolve: { alias: [
    { find: "three/webgpu", replacement: resolve(repo, "node_modules/three/build/three.webgpu.js") },
    { find: "three/tsl", replacement: resolve(repo, "node_modules/three/build/three.tsl.js") },
  ] },
});
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function lines(buf) {
  const { data, info } = await sharp(buf).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  if (info.width !== width || info.height !== height) console.log("frame dimensions", info.width, info.height);
  assert.equal(info.width, width, "Screencast must preserve CSS pixels");
  assert.equal(info.height, height, "Screencast must preserve CSS pixels");
  const find = (from, to, magenta) => {
    let weight = 0, moment = 0;
    for (let y = 0; y < height; y++) {
      let count = 0, intensity = 0;
      for (let x = from; x < to; x++) {
        const k = (y * width + x) * info.channels;
        const r = data[k], g = data[k + 1], b = data[k + 2];
        if (b > 20 && (magenta ? r > 20 && g < 20 : g > 20 && r < 20)) {
          count++;
          intensity += b;
        }
      }
      // Fractional compositor translation can distribute a 1 px line over two rows.
      if (count >= 100) { weight += intensity; moment += y * intensity; }
    }
    return weight >= 100 * 128 ? moment / weight : null;
  };
  const htmlRow = find(200, 380, false), canvasRow = find(420, 620, true);
  if (htmlRow === null || canvasRow === null) writeFileSync(resolve(artifacts, "missing-line.png"), buf);
  assert(htmlRow !== null && canvasRow !== null, "Both real fiducials must be visible in every frame");
  return { htmlRow, canvasRow, offset: canvasRow - htmlRow };
}
let browser;
const rows = [], raw = [], errors = [];
try {
  await server.listen();
  browser = await puppeteer.launch({ executablePath, headless: false, defaultViewport: null, args: ["--enable-unsafe-webgpu", "--window-size=1200,1100"] });
  console.log("speed\tvariant\tmax |offset| (px)\tframes analysed");
  const page = await browser.newPage();
  const windowSession = await page.createCDPSession();
  const { windowId } = await windowSession.send("Browser.getWindowForTarget");
  const chrome = await page.evaluate(() => ({ width: outerWidth - innerWidth, height: outerHeight - innerHeight }));
  await windowSession.send("Browser.setWindowBounds", { windowId, bounds: { width: width + chrome.width, height: height + chrome.height } });
  await page.setViewport({ width, height, deviceScaleFactor: 1 });
  await windowSession.detach();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  for (const variant of ["overlay", "inflow"]) {
    await page.goto(`${server.resolvedUrls.local[0]}anchor-lag.html?variant=${variant}`);
    await page.bringToFront();
    await page.waitForFunction(() => window.anchorFrames >= 20);
    const cdp = await page.createCDPSession();
    for (const speed of [300, 1200, 3000]) {
      await page.evaluate(() => { document.querySelector("#anchor-scroll").scrollTop = 0; });
      await pause(250);
      const frames = [];
      let phase = "rest";
      const capture = (f) => {
        frames.push({ phase, time: f.metadata.timestamp, buf: Buffer.from(f.data, "base64") });
        cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
      };
      cdp.on("Page.screencastFrame", capture);
      await cdp.send("Page.startScreencast", { format: "png", everyNthFrame: 1, maxWidth: width, maxHeight: height });
      await pause(150);
      for (const [direction, yDistance] of [["down", -320], ["up", 320]]) {
        phase = direction;
        await cdp.send("Input.synthesizeScrollGesture", { x: 700, y: 600, yDistance, speed, gestureSourceType: "mouse" });
      }
      phase = "stop";
      // Screencast omits unchanged frames. Damage a corner after stopping so
      // the static inflow bitmap is sampled too; neither fiducial is changed.
      await pause(50);
      await page.evaluate(() => {
        const marker = document.createElement("div");
        marker.style.cssText = "position:fixed;left:0;top:0;width:2px;height:2px;background:white;z-index:10";
        document.body.append(marker);
        setTimeout(() => marker.remove(), 100);
      });
      await pause(200);
      await cdp.send("Page.stopScreencast");
      cdp.off("Page.screencastFrame", capture);
      const samples = [];
      for (const f of frames) samples.push({ phase: f.phase, time: f.time, ...await lines(f.buf) });
      raw.push({ speed, variant, samples });
      for (const direction of ["down", "up"]) {
        const positions = samples.filter((s) => s.phase === direction).map((s) => s.htmlRow);
        assert(positions.length >= 3 && Math.max(...positions) - Math.min(...positions) >= 150, `${variant}/${speed}/${direction}: gesture must visibly move the HTML line`);
      }
      assert(samples.some((s) => s.phase === "stop"), "Must capture the stopped frame");
      const maxOffset = Math.max(...samples.map((s) => Math.abs(s.offset)));
      rows.push({ speed, variant, maxOffset, frames: samples.length });
      console.log(`${speed}\t${variant}\t${maxOffset}\t${samples.length}`);
    }
    await cdp.detach();
  }
  assert.deepEqual(errors, [], "No browser errors");
  const control = rows.filter((r) => r.variant === "overlay");
  assert(control[2].maxOffset > 1, "T1: overlay also meets 1 px; STOP, mechanism not demonstrated");
  assert(control[2].maxOffset > control[0].maxOffset, "T1: overlay offset is not speed-correlated; STOP");
  for (const row of rows.filter((r) => r.variant === "inflow"))
    assert(row.maxOffset <= 1, `inflow/${row.speed}: ${row.maxOffset} px exceeds 1 px`);
  console.log("PASS: overlay fails the 1 px bound; inflow stays within 1 px at every speed");
} finally {
  writeFileSync(resolve(artifacts, "result.json"), JSON.stringify({ rows, raw, errors }, null, 2));
  await browser?.close();
  await server.close();
}

process.exit(0);
