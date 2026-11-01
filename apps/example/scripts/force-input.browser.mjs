// Explicit diagnostic readback belongs to this test process, never the route.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";
import puppeteer from "puppeteer-core";
import { serve } from "./web-smoke.mjs";

const dist = process.argv[2]; assert.ok(dist, "Pass the Expo web export directory");
const artifacts = mkdtempSync(resolve(tmpdir(), "threegpu-touch-route-")); mkdirSync(artifacts, { recursive: true });
const source = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const trackedChanges = execFileSync("git", ["diff", "--name-only", "HEAD"], { encoding: "utf8" }).trim().split("\n").filter(Boolean);
const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome"].find((p) => p && existsSync(p));
assert.ok(executablePath, "WebGPU Chrome is required");
const server = await serve(dist); let browser; const errors = [];
try {
  browser = await puppeteer.launch({ executablePath, headless: false, args: ["--enable-unsafe-webgpu"] });
  const page = await browser.newPage(); await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 2 });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.evaluateOnNewDocument(() => {
    const proof = window.forceInputProof = { scenes: [], renderer: null, baseline: null, deviceRequests: 0,
      errors: [], hits: { snapshots: 0, copies: 0, writes: 0, raycasts: 0 }, events: [] };
    const note = (e) => proof.events.push([e.type, Math.round(performance.now()), document.visibilityState]);
    for (const type of ["visibilitychange", "pointercancel", "lostpointercapture"]) document.addEventListener(type, note, true);
    for (const type of ["blur", "focus"]) window.addEventListener(type, note, true);
    const requestAdapter = navigator.gpu.requestAdapter.bind(navigator.gpu);
    navigator.gpu.requestAdapter = async (...args) => {
      const adapter = await requestAdapter(...args);
      if (adapter) { const request = adapter.requestDevice.bind(adapter); adapter.requestDevice = (...args) => { proof.deviceRequests++; return request(...args); }; }
      return adapter;
    };
    window.__THREE_DEVTOOLS__ = new EventTarget();
    window.__THREE_DEVTOOLS__.addEventListener("observe", ({ detail }) => {
      if (detail.isScene) proof.scenes.push(detail);
      if (!detail.isWebGPURenderer) return;
      proof.renderer = detail;
      const init = detail.init.bind(detail);
      detail.init = async (...args) => {
        const result = await init(...args);
        proof.baseline = { storage: detail.info.memory.storageAttributes, bytes: detail.info.memory.storageAttributesSize };
        detail.backend.device.addEventListener("uncapturederror", (e) => proof.errors.push(e.error.message));
        return result;
      };
    });
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/d3-force-gpu`);
  await page.waitForFunction(() => document.body.textContent.includes("Ready: experimental GPU graph"), { timeout: 60000 });
  const button = async (text) => {
    const el = await page.waitForSelector(`::-p-text(${text})`); await el.click();
  };
  const frames = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  // The route opens in 3D. The 2D checks run first on the same renderer, then the 3D ones.
  // Resizing while 3D is shown must not leave the parked 2D camera with the old frustum.
  await page.setViewport({ width: 1180, height: 860, deviceScaleFactor: 2 }); await frames();
  await button("Show 2D"); await page.waitForFunction(() => document.body.textContent.includes("(2D)"), { timeout: 30000 });
  await button("Pause"); await frames();
  const initial = await page.evaluate(async () => {
    const p = window.forceInputProof, r = p.renderer;
    const scene = p.scenes.find((s) => s.getObjectByName("GPU force nodes"));
    if (!scene) throw new Error("Real route graph did not mount");
    // Find the live graph's storage by name; a mode switch makes a new graph, so this runs again.
    p.attach = () => {
      const mesh = scene.getObjectByName("GPU force nodes"), attrs = new Map();
      for (const n of [mesh.material.positionNode, mesh.material.colorNode]) n.traverse((node) => {
        if (node.isStorageBufferNode) attrs.set(node.value.name, node.value);
      });
      p.mesh = mesh; p.nodes = attrs.get("force-nodes"); p.view = attrs.get("force-view");
      p.selection = attrs.get("force-selection"); p.depth = attrs.get("force-depth") ?? null;
      if (!p.nodes || !p.view || !p.selection) throw new Error("Diagnostic failed to find actual GPU storage");
      p.protected = new Set([p.nodes, p.selection, p.depth].filter(Boolean).map((a) => r.backend.get(a).buffer));
    };
    p.attach();
    p.root = scene.__r3f.root.getState();
    if (p.root.events.enabled !== false) throw new Error("R3F pointer events are enabled");
    p.root.raycaster.intersectObjects = () => { p.hits.raycasts++; throw new Error("CPU raycast"); };
    const device = r.backend.device, snapshots = r.getArrayBufferAsync.bind(r);
    const createEncoder = device.createCommandEncoder.bind(device), write = device.queue.writeBuffer.bind(device.queue);
    let diagnostic = false;
    r.getArrayBufferAsync = (...args) => {
      if (!diagnostic) { p.hits.snapshots++; throw new Error("Production readback"); }
      return snapshots(...args);
    };
    device.createCommandEncoder = (...args) => {
      const encoder = createEncoder(...args), copy = encoder.copyBufferToBuffer.bind(encoder);
      encoder.copyBufferToBuffer = (...args) => {
        if (!diagnostic && p.protected.has(args[0])) { p.hits.copies++; throw new Error("Production position/selection copy"); }
        return copy(...args);
      }; return encoder;
    };
    device.queue.writeBuffer = (...args) => {
      if (!diagnostic && p.protected.has(args[0])) { p.hits.writes++; throw new Error("CPU position/selection upload"); }
      return write(...args);
    };
    p.read = async () => {
      await device.queue.onSubmittedWorkDone(); diagnostic = true;
      try {
        return { nodes: [...new Float32Array(await r.getArrayBufferAsync(p.nodes))],
          view: [...new Float32Array(await r.getArrayBufferAsync(p.view))],
          selection: [...new Uint32Array(await r.getArrayBufferAsync(p.selection))],
          depth: p.depth ? [...new Float32Array(await r.getArrayBufferAsync(p.depth))] : null };
      } finally { diagnostic = false; }
    };
    p.screen = (nodes, index, view) => {
      const v = p.mesh.position.clone().set(nodes[index * 4] * view[0] + view[1], nodes[index * 4 + 1] * view[0] + view[2], 0).project(p.root.camera);
      const rect = r.domElement.getBoundingClientRect();
      return { x: rect.left + (v.x + 1) * rect.width / 2, y: rect.top + (1 - v.y) * rect.height / 2 };
    };
    p.seed = [...p.nodes.array]; p.memory = () => ({ storage: r.info.memory.storageAttributes, bytes: r.info.memory.storageAttributesSize });
    const rect = r.domElement.getBoundingClientRect();
    if (!(rect.width > 0 && rect.height > 0)) throw new Error("Canvas has no logical size");
    const lens = p.root.camera;
    if (Math.abs(lens.right - lens.left - rect.width) > 0.5 || Math.abs(lens.top - lens.bottom - rect.height) > 0.5) {
      throw new Error(`2D camera frustum is stale: ${[lens.left, lens.right, lens.top, lens.bottom]} for ${rect.width}x${rect.height}`);
    }
    return { ...(await p.read()), baseline: p.baseline, memory: p.memory(), eventsEnabled: p.root.events.enabled,
      canvas: { width: rect.width, height: rect.height, dpr: devicePixelRatio },
      adapter: { vendor: device.adapterInfo.vendor, architecture: device.adapterInfo.architecture, isFallbackAdapter: device.adapterInfo.isFallbackAdapter } };
  });
  const read = () => page.evaluate(() => window.forceInputProof.read());
  const point = await page.evaluate((snapshot) => {
    const p = window.forceInputProof, panel = document.querySelector('[data-testid="force-panel"]').getBoundingClientRect();
    for (let id = 0; id < 64; id++) {
      const v = p.screen(snapshot.nodes, id, snapshot.view);
      if (v.x > 100 && v.x < 1100 && v.y > 150 && v.y < panel.top - 100) return { ...v, id };
    }
    throw new Error("No visible diagnostic node above panel");
  }, initial);
  await page.mouse.move(point.x, point.y); await page.mouse.down();
  let snapshot = await read(); assert.equal(snapshot.selection[0], point.id); assert.equal(snapshot.selection[1], 1);
  await page.mouse.move(point.x + 55, point.y - 35, { steps: 6 });
  const dragged = await read(); dragged.events = await page.evaluate(() => window.forceInputProof.events);
  assert.ok(Math.abs(dragged.nodes[point.id * 4] - initial.nodes[point.id * 4] - 55) < .01, `Picked node did not follow x: ${dragged.nodes[point.id * 4] - initial.nodes[point.id * 4]} selection ${dragged.selection} events ${JSON.stringify(dragged.events)}`);
  assert.ok(Math.abs(dragged.nodes[point.id * 4 + 1] - initial.nodes[point.id * 4 + 1] - 35) < .01, `Picked node did not follow y: ${dragged.nodes[point.id * 4 + 1] - initial.nodes[point.id * 4 + 1]}`);
  await page.screenshot({ path: resolve(artifacts, "drag.png") });
  await page.mouse.up(); snapshot = await read(); assert.equal(snapshot.selection[1], 0);
  await page.mouse.move(80, 150); await page.mouse.down(); await page.mouse.move(120, 180, { steps: 5 }); await page.mouse.up();
  const panned = await read(); assert.equal(panned.view[0], snapshot.view[0], "Orbit changed zoom");
  assert.ok(panned.view[7] < 0.999 && Math.abs(Math.hypot(...panned.view.slice(4)) - 1) < 1e-5, "Empty-space drag did not orbit the GPU view");
  const cdp = await page.createCDPSession();
  const touch = (type, touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
  await touch("touchStart", [{ id: 11, x: 400, y: 250 }, { id: 22, x: 600, y: 250 }]);
  await touch("touchMove", [{ id: 22, x: 700, y: 270 }, { id: 11, x: 300, y: 270 }]);
  const pinched = await read(); assert.ok(Math.abs(pinched.view[0] - 2) < .01, "Two real pointers did not pinch");
  await touch("touchEnd", [{ id: 11, x: 300, y: 270 }]);
  const handoff = await read(); assert.deepEqual(handoff.view, pinched.view, "Two-to-one handoff jumped");
  await touch("touchEnd", []);
  // A real finger pair turning a quarter about a fixed midpoint twists the view 90 degrees about the camera axis.
  await touch("touchStart", [{ id: 44, x: 500, y: 300 }, { id: 55, x: 600, y: 300 }]);
  await touch("touchMove", [{ id: 44, x: 550, y: 250 }, { id: 55, x: 550, y: 350 }]); await touch("touchEnd", []);
  const twisted = await read(), [ax, ay, az, aw] = twisted.view.slice(4), [bx, by, bz, bw] = handoff.view.slice(4);
  const turn = [aw * -bx + ax * bw + ay * -bz - az * -by, aw * -by - ax * -bz + ay * bw + az * -bx,
    aw * -bz + ax * -by - ay * -bx + az * bw, aw * bw + ax * bx + ay * by + az * bz];
  assert.ok(Math.abs(Math.abs(turn[2]) - Math.SQRT1_2) < .01 && Math.abs(Math.abs(turn[3]) - Math.SQRT1_2) < .01, `Two real pointers did not twist: ${turn}`);
  await button("Reset view"); const home = await read();
  assert.deepEqual(home.view, [1, 0, 0, 0, 0, 0, 0, 1], "Reset view did not return home");
  const panelBox = await (await page.waitForSelector("::-p-text(Reheat)")).boundingBox();
  assert.ok(panelBox, "The real panel button must exist");
  const panelPoint = { x: panelBox.x + panelBox.width / 2, y: panelBox.y + panelBox.height / 2 };
  const beforePanel = await read();
  await touch("touchStart", [{ id: 33, ...panelPoint }]);
  await touch("touchMove", [{ id: 33, x: 700, y: 220 }]); await touch("touchEnd", []);
  const afterPanel = await read(); assert.deepEqual(afterPanel, beforePanel, "Panel-origin touch reached graph");
  await button("Resume");
  await page.waitForFunction((before) => window.forceInputProof.renderer.info.compute.calls > before + 5, {}, await page.evaluate(() => window.forceInputProof.renderer.info.compute.calls));
  await button("Pause"); const resumed = await read();
  assert.notDeepEqual(resumed.nodes.slice(point.id * 4, point.id * 4 + 2), dragged.nodes.slice(point.id * 4, point.id * 4 + 2), "Released node stayed pinned");
  const final = await page.evaluate(() => {
    const p = window.forceInputProof;
    return { hits: p.hits, errors: p.errors, deviceRequests: p.deviceRequests, seedUnchanged: p.seed.every((v, i) => p.nodes.array[i] === v), version: p.nodes.version, memory: p.memory() };
  });
  assert.equal(final.deviceRequests, 1); assert.equal(final.seedUnchanged, true); assert.equal(final.version, 0);
  assert.equal(initial.memory.storage, 12); assert.ok(initial.memory.bytes > 0 && initial.memory.bytes <= 1 << 20);
  assert.equal(initial.adapter.isFallbackAdapter, false);
  assert.ok(Object.values(final.hits).every((n) => n === 0)); assert.deepEqual(final.errors, []); assert.deepEqual(errors, []);
  // 3D: the same renderer swaps to a perspective camera and a fresh 3D graph.
  await button("Show 3D"); await page.waitForFunction(() => document.body.textContent.includes("(3D)"), { timeout: 30000 }); await frames();
  await button("Resume"); await new Promise((r) => setTimeout(r, 3000)); await button("Pause"); await frames();
  await page.screenshot({ path: resolve(artifacts, "deep-settled.png") });
  const deep = await page.evaluate(() => { const p = window.forceInputProof; p.attach(); return p.read(); });
  assert.ok(deep.depth && deep.depth.length === 64 * 4, "3D graph has no depth buffer");
  // GPU buffers are made on first use; a paused 3D graph has only its drawn ones. 13 is the 3D total.
  const deepStorage = (await page.evaluate(() => window.forceInputProof.memory())).storage;
  assert.ok(deepStorage > 0 && deepStorage <= 13, `3D storage outside its bound: ${deepStorage}`);
  const aim = await page.evaluate((snapshot) => {
    const p = window.forceInputProof, panel = document.querySelector('[data-testid="force-panel"]').getBoundingClientRect();
    const rect = p.renderer.domElement.getBoundingClientRect(), [scale, tx, ty, tz] = snapshot.view;
    for (let id = 0; id < 64; id++) {
      const v = p.mesh.position.clone().set(snapshot.nodes[id * 4] * scale + tx, snapshot.nodes[id * 4 + 1] * scale + ty,
        snapshot.depth[id * 4] * scale + tz).project(p.root.camera);
      const x = rect.left + (v.x + 1) * rect.width / 2, y = rect.top + (1 - v.y) * rect.height / 2;
      if (x > 100 && x < 1100 && y > 150 && y < panel.top - 100) return { x, y };
    }
    throw new Error("No visible 3D node above panel");
  }, deep);
  // The front-most node under the pointer is grabbed; it moves parallel to the screen and keeps its depth.
  await page.mouse.move(aim.x, aim.y); await page.mouse.down();
  const grabbed = await read(), held = grabbed.selection[0]; assert.equal(grabbed.selection[1], 1, "3D press did not grab a node");
  await page.mouse.move(aim.x + 50, aim.y - 30, { steps: 6 }); const carried = await read(); await page.mouse.up();
  const moved = Math.hypot(carried.nodes[held * 4] - grabbed.nodes[held * 4], carried.nodes[held * 4 + 1] - grabbed.nodes[held * 4 + 1]);
  assert.ok(moved > 5, `3D drag did not move the node: ${moved}`);
  assert.ok(Math.abs(carried.depth[held * 4] - grabbed.depth[held * 4]) < 1e-3, "3D drag changed the node's depth");
  await page.mouse.move(80, 150); await page.mouse.down(); await page.mouse.move(130, 190, { steps: 5 }); await page.mouse.up();
  const orbited = await read();
  assert.ok(orbited.view[7] < 0.999 && orbited.view[0] === carried.view[0], `3D orbit did not turn the view: ${orbited.view}`);
  // Spreading two real fingers flies in: the view moves toward the camera and does not scale.
  await touch("touchStart", [{ id: 61, x: 500, y: 400 }, { id: 62, x: 700, y: 400 }]);
  await touch("touchMove", [{ id: 61, x: 400, y: 400 }, { id: 62, x: 800, y: 400 }]); await touch("touchEnd", []);
  const flown = await read();
  assert.ok(flown.view[0] === orbited.view[0] && flown.view[3] > orbited.view[3] + 10, `3D pinch did not fly in: ${flown.view}`);
  await touch("touchStart", [{ id: 71, x: 500, y: 400 }, { id: 72, x: 600, y: 400 }]);
  await touch("touchMove", [{ id: 71, x: 550, y: 350 }, { id: 72, x: 550, y: 450 }]); await touch("touchEnd", []);
  const spun = await read(), [sx, sy, sz, sw] = spun.view.slice(4), [fx, fy, fz, fw] = flown.view.slice(4);
  const roll = [sw * -fx + sx * fw + sy * -fz - sz * -fy, sw * -fy - sx * -fz + sy * fw + sz * -fx,
    sw * -fz + sx * -fy - sy * -fx + sz * fw, sw * fw + sx * fx + sy * fy + sz * fz];
  assert.ok(Math.abs(Math.abs(roll[2]) - Math.SQRT1_2) < .01 && Math.abs(Math.abs(roll[3]) - Math.SQRT1_2) < .01, `3D twist did not roll: ${roll}`);
  await page.screenshot({ path: resolve(artifacts, "deep.png") });
  await button("Reset view"); const homed = await read();
  assert.deepEqual(homed.view, [1, 0, 0, 0, 0, 0, 0, 1], "3D Reset view did not return home");
  const deepFinal = await page.evaluate(() => ({ hits: window.forceInputProof.hits, errors: window.forceInputProof.errors }));
  assert.ok(Object.values(deepFinal.hits).every((n) => n === 0)); assert.deepEqual(deepFinal.errors, []);
  // Client-side Back unmounts the real route while retaining the diagnostic renderer reference.
  await page.evaluate(() => { history.pushState({}, "", "/"); dispatchEvent(new PopStateEvent("popstate")); });
  await page.waitForFunction((baseline) => {
    const m = window.forceInputProof.memory(); return m.storage === baseline.storage && m.bytes === baseline.bytes;
  }, { timeout: 10000 }, initial.baseline);
  const released = await page.evaluate(() => window.forceInputProof.memory());
  assert.deepEqual(await page.evaluate(() => window.forceInputProof.errors), []); assert.deepEqual(errors, []);
  const report = { source, trackedChanges, capturedAt: new Date().toISOString(), browser: await browser.version(),
    initial, dragged, panned, pinched, handoff, twisted, home, deep, grabbed, carried, orbited, flown, spun, homed, beforePanel, afterPanel, resumed, final, released, errors };
  writeFileSync(resolve(artifacts, "result.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ artifacts, hits: final.hits, deviceRequests: final.deviceRequests, released, checks: ["drag", "release", "orbit", "pinch", "handoff", "twist", "reset-view", "3d-drag", "3d-orbit", "3d-fly", "3d-twist", "3d-reset", "panel", "unmount"] }));
} catch (error) {
  writeFileSync(resolve(artifacts, "failure.json"), JSON.stringify({ error: String(error), errors }, null, 2));
  console.error(artifacts); throw error;
} finally { await browser?.close(); await new Promise((done) => server.close(done)); }
