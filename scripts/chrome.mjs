// How the browser checks start Chrome. On a machine with a GPU: headless, as it comes.
//
// A CI runner has none, so Chrome must draw WebGPU in software. Measured on Linux with Chrome 159: headless gives no
// adapter, or with SwiftShader allowed an adapter whose GPU process dies at the first canvas. A window on a virtual
// display, with SwiftShader also serving Vulkan, draws. So CI runs these checks under `xvfb-run -a`.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";

const software = Boolean(process.env.CI) && process.platform === "linux";

/** puppeteer.launch() options. `args` adds to the defaults. */
export function chrome(args = []) {
  const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium", "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find((path) => path && existsSync(path));
  assert.ok(executablePath, "this check needs Chrome: set CHROME_PATH");
  assert.ok(!software || process.env.DISPLAY, "software WebGPU needs a display: run this under `xvfb-run -a`");
  return {
    executablePath,
    headless: !software,
    args: [
      "--enable-unsafe-webgpu",
      ...(software ? ["--no-sandbox", "--enable-unsafe-swiftshader", "--enable-features=Vulkan", "--use-vulkan=swiftshader"] : []),
      ...args,
    ],
  };
}
