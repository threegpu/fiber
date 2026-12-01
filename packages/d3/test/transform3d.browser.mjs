// Compare the real transform parser with Chrome's independent DOMMatrix implementation.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import puppeteer from "puppeteer-core";

const cases = [
  null, "", "matrix(1,2,3,4,5,6)", "translate(10)", "translate(10,20)",
  "scale(2)", "scale(2,3)", "rotate(30)", "rotate(30,7,-11)", "skewX(15)", "skewY(-20)",
  "translate3d(1,2,3)", "translateX(5)", "translateY(-6)", "translateZ(7)",
  "scale3d(2,3,4)", "scaleX(2)", "scaleY(3)", "scaleZ(-2)",
  "rotateX(30)", "rotateY(-45)", "rotateZ(60)", "rotate3d(2,3,4,37)", "rotate3d(0,0,0,45)",
  "matrix3d(1,2,3,0,5,6,7,0,9,10,11,0,13,14,15,1)",
  "matrix3d(1,2,3,0.01,5,6,7,0.02,9,10,11,0.03,13,14,15,0.9)",
  "translate3d(1px,2px,3px) rotateX(30deg)",
  "translate(10,20) rotateX(30) scale3d(2,1,0.5) rotateY(-45) translate3d(1,2,3)",
  "rotateY(30) translateZ(12) rotateX(45)",
  "translateX(10) scaleY(-2) rotate3d(1,2,3,45)",
  "rotateZ(30) translateY(12) scaleZ(0.5)",
  "skewX(12) rotateX(30) skewY(-9) translateZ(3)",
  "scale3d(2,3,4) rotateY(30) translate3d(-2,4,8)",
  "rotate(40,10,20) translateZ(9) rotateY(-30)",
  "translate3d(-1.2e1,+2e-2,.5) rotate3d(-2,3,-4,-60) scaleX(-2)",
  "matrix(1,.2,-.3,2,4,5) rotateX(25) translateZ(7)",
  "rotateX(90) rotateY(90) rotateZ(90) translate(3,4)",
  "translateZ(5) scaleZ(2) rotateX(-30) rotate3d(2,2,0,15)",
  "matrix3d(1,2,3,.01,5,6,7,.02,9,10,11,.03,13,14,15,.9) translate3d(2,3,4) rotateY(37)",
];

// SVG has unitless lengths/angles and rotate(angle,cx,cy); CSS spells these explicitly.
function cssOf(value) {
  if (value === null || value.trim() === "") return "none";
  return value.replace(/([a-zA-Z][a-zA-Z0-9]*)\s*\(([^)]*)\)/g, (_, name, raw) => {
    const args = raw.match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?(?:px|deg)?/g).map(parseFloat);
    if (name === "rotate" && args.length === 3) {
      return `translate(${args[1]}px,${args[2]}px) rotate(${args[0]}deg) translate(${-args[1]}px,${-args[2]}px)`;
    }
    const units = args.map((arg, i) => `${arg}${name.startsWith("translate") ? "px" : /^(rotate|skew)/.test(name) && (name !== "rotate3d" || i === 3) ? "deg" : ""}`);
    return `${name}(${units.join(",")})`;
  });
}

const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((path) => path && existsSync(path));
assert.ok(executablePath, "Set CHROME_PATH to Chrome for the DOMMatrix proof");
const server = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, root: fileURLToPath(new URL("../", import.meta.url)),
  server: { host: "127.0.0.1", port: 0 }, plugins: [{ name: "transform-proof-page", configureServer(server) {
    server.middlewares.use((request, response, next) => {
      if (request.url !== "/") return next();
      response.setHeader("Content-Type", "text/html");
      response.end("<!doctype html><title>Transform proof</title>");
    });
  } }] });
let browser;
try {
  await server.listen();
  browser = await puppeteer.launch({ executablePath, headless: true });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(server.resolvedUrls.local[0]);
  const rows = await page.evaluate(async (inputs) => {
    const { parseTransform3D } = await import("/src/transform.ts");
    const keys = Array.from({ length: 16 }, (_, i) => `m${Math.floor(i / 4) + 1}${i % 4 + 1}`);
    return inputs.map(({ source, css }) => {
      const actual = parseTransform3D(source), expected = new DOMMatrix(css);
      return { source, actual: keys.map((key) => actual[key]), expected: keys.map((key) => expected[key]) };
    });
  }, cases.map((source) => ({ source, css: cssOf(source) })));
  assert.deepEqual(errors, [], "Browser errors are not proof");
  assert.equal(rows.length, cases.length);
  let maxError = 0;
  for (const row of rows) for (let i = 0; i < 16; i++) {
    const delta = Math.abs(row.actual[i] - row.expected[i]);
    assert.ok(Number.isFinite(delta) && delta <= 1e-6, `${row.source} entry ${i}: ${row.actual[i]} != ${row.expected[i]}`);
    maxError = Math.max(maxError, delta);
  }
  console.log(JSON.stringify({ cases: rows.length, entries: rows.length * 16, tolerance: 1e-6, maxError }));
} finally {
  await browser?.close();
  await server.close();
}
