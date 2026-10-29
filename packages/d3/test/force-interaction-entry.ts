import { WebGPURenderer, Scene, OrthographicCamera, PerspectiveCamera, Color, Matrix4, WebGPUCoordinateSystem, type Camera } from "three/webgpu";
import { Fn, storage, vec4 } from "three/tsl";
import { ownCanvasOutput } from "../../fiber/src/canvas-output";
import { createForceState } from "../src/force-gpu/state";
import { createForceInteraction, type ForceInteraction } from "../src/force-gpu/interaction";
import { FORCE_NO_SELECTION } from "../src/force-gpu/interaction-state";
import { createForceIntegrator } from "../src/force-gpu/integrator";
import { createForceNodeMesh } from "../src/force-gpu/node-renderer";
import { createForceEdgeMesh } from "../src/force-gpu/edge-renderer";

function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
let deviceRequests = 0;
const requestAdapter = navigator.gpu.requestAdapter.bind(navigator.gpu);
navigator.gpu.requestAdapter = async (...args) => {
  const adapter = await requestAdapter(...args);
  if (adapter) { const request = adapter.requestDevice.bind(adapter); adapter.requestDevice = (...args) => { deviceRequests++; return request(...args); }; }
  return adapter;
};
const canvas = document.querySelector("canvas")!, renderer = new WebGPURenderer({ canvas, antialias: false });
await renderer.init();
const backend = renderer.backend as unknown as { device: GPUDevice; get(key: object): { buffer: GPUBuffer } }, device = backend.device;
const output = ownCanvasOutput(renderer, () => {}), scene = new Scene(); scene.background = new Color(0);
const errors: string[] = [];
device.addEventListener("uncapturederror", (event: GPUUncapturedErrorEvent) => errors.push(event.error.message));
const camera = new OrthographicCamera(0, 256, 0, 256, 0.1, 100); camera.position.z = 10;
camera.coordinateSystem = WebGPUCoordinateSystem; camera.updateProjectionMatrix(); camera.updateMatrixWorld(true);
const snapshots = renderer.getArrayBufferAsync, encoderFactory = device.createCommandEncoder.bind(device), writeBuffer = device.queue.writeBuffer.bind(device.queue);
const hits = { snapshots: 0, copies: 0, writes: 0 };
const readSelection = async (interaction: ForceInteraction) => new Uint32Array(await renderer.getArrayBufferAsync(interaction.resources.buffers.selection))[0];
const memory = () => ({ storage: renderer.info.memory.storageAttributes, bytes: renderer.info.memory.storageAttributesSize });

async function proof() {
  const rows = [], dragChecks = [], panChecks = [], images: { name: string; image: string; point: number[]; dpr: number; rgb?: number[]; radius?: number; empty?: number[]; tolerance?: number }[] = [];
  renderer.render(scene, camera); await device.queue.onSubmittedWorkDone(); const baseline = memory();
  try {
    for (const count of [1, 64, 65, 1024]) {
      renderer.setPixelRatio(1); renderer.setSize(256, 256, false);
      const state = createForceState(renderer, { nodes: Array.from({ length: count }, (_, i) =>
        i === 0 ? { x: 40, y: 50, vx: 80 } : i === count - 1 ? { x: 200, y: 100 } : { x: 1000 + i, y: 1000 }) });
      const interaction = createForceInteraction(state), view = createForceNodeMesh(state, { interaction });
      const integrator = createForceIntegrator(state, { alphaDecay: 0, retention: 1, strengthX: 0, strengthY: 0 }, [], interaction.resources);
      const initial = [...state.buffers.nodes.array]; scene.add(view.mesh);
      interaction.configure(camera, 256, 256); interaction.pick(-100, -100); renderer.render(scene, camera); await device.queue.onSubmittedWorkDone();
      const protectedBuffers = new Set([state.buffers.nodes, interaction.resources.buffers.selection].map((a) => backend.get(a).buffer));
      const guarded = async (action: () => void, activeCamera: Camera = camera) => {
        renderer.getArrayBufferAsync = () => { hits.snapshots++; throw new Error("Production interaction readback"); };
        device.createCommandEncoder = (...args) => {
          const encoder = encoderFactory(...args), copy = encoder.copyBufferToBuffer.bind(encoder);
          encoder.copyBufferToBuffer = ((...args: unknown[]) => {
            if (protectedBuffers.has(args[0] as GPUBuffer)) { hits.copies++; throw new Error("Production position/selection copy"); }
            return Reflect.apply(copy, encoder, args);
          }) as GPUCommandEncoder["copyBufferToBuffer"]; return encoder;
        };
        device.queue.writeBuffer = (...args: Parameters<GPUQueue["writeBuffer"]>) => {
          if (protectedBuffers.has(args[0])) { hits.writes++; throw new Error("CPU position/selection upload"); }
          return writeBuffer(...args);
        };
        try { action(); renderer.render(scene, activeCamera); await device.queue.onSubmittedWorkDone(); }
        finally { renderer.getArrayBufferAsync = snapshots; device.createCommandEncoder = encoderFactory; device.queue.writeBuffer = writeBuffer; }
      };
      const selected = async (x: number, y: number, expected: number, activeCamera: Camera = camera) => {
        await guarded(() => interaction.pick(x, y), activeCamera);
        const id = await readSelection(interaction);
        check(id === expected, `pick ${count}/${x}/${y}: ${id} != ${expected}`); return id;
      };
      try {
        await selected(40, 50, 0); await selected(62, 50, 0); await selected(63, 50, FORCE_NO_SELECTION);
        await selected(-1, 50, FORCE_NO_SELECTION);
        if (count > 1) await selected(200, 100, count - 1);
        await guarded(() => integrator.step());
        await selected(40, 50, FORCE_NO_SELECTION); await selected(120, 50, 0);
        if (count === 1) {
          images.push({ name: "selected-moved", image: canvas.toDataURL(), point: [120, 50], dpr: 1 });
          const transform = storage(interaction.resources.buffers.view, "vec4", 1);
          const changeView = Fn(() => { transform.element(0).assign(vec4(2, -80, -50, 0)); })().compute(1, [1]);
          try { await guarded(() => renderer.compute(changeView)); } finally { changeView.dispose(); }
          renderer.setPixelRatio(2); interaction.configure(camera, 256, 256);
          await selected(120, 50, FORCE_NO_SELECTION); await selected(160, 50, 0);
          images.push({ name: "view-dpr", image: canvas.toDataURL(), point: [160, 50], dpr: 2 });
          view.mesh.position.set(10, 20, 0); view.mesh.updateMatrixWorld(true);
          interaction.configure(camera, 256, 256, view.mesh.matrixWorld); await selected(170, 70, 0);
          images.push({ name: "model", image: canvas.toDataURL(), point: [170, 70], dpr: 2 });
          const perspective = new PerspectiveCamera(90, 1, 0.1, 1000); perspective.position.z = 256;
          perspective.coordinateSystem = WebGPUCoordinateSystem; perspective.updateProjectionMatrix(); perspective.updateMatrixWorld(true);
          interaction.configure(perspective, 256, 256, new Matrix4());
          // View maps the live node to(160,50); perspective maps to(208,103).
          view.mesh.position.set(0, 0, 0); view.mesh.updateMatrixWorld(true);
          await selected(208, 103, 0, perspective);
          images.push({ name: "perspective", image: canvas.toDataURL(), point: [208, 103], dpr: 2 });
          interaction.configure(camera, 256, 256);
          await guarded(() => { interaction.begin(166, 52); interaction.move(200, 100); });
          const dragged = [...new Float32Array(await renderer.getArrayBufferAsync(state.buffers.nodes))];
          check(Math.abs(dragged[0] - 137) < 0.001 && Math.abs(dragged[1] - 74) < 0.001, "Drag lost its graph-space grab offset");
          images.push({ name: "dragged", image: canvas.toDataURL(), point: [194, 98], dpr: 2 });
          integrator.setControls({ strengthX: 0.1 }); await guarded(() => integrator.step());
          const held = [...new Float32Array(await renderer.getArrayBufferAsync(state.buffers.nodes))];
          check(Math.abs(held[0] - 137) < 0.001 && held[2] === 0, "Simulation displaced dragged node");
          await guarded(() => { interaction.end(); integrator.step(); });
          const released = [...new Float32Array(await renderer.getArrayBufferAsync(state.buffers.nodes))];
          check(Math.abs(released[0] - 123.3) < 0.001 && released[2] < 0, "Release did not restore simulation motion");
          dragChecks.push({ dragged, held, released });
          await guarded(() => { interaction.pan(10, 10); interaction.move(30, 50); interaction.end(); });
          const panned = [...new Float32Array(await renderer.getArrayBufferAsync(interaction.resources.buffers.view))];
          check(panned[0] === 2 && panned[1] === -60 && panned[2] === -10, "GPU pan changed the wrong transform");
          await selected(186.6, 138, 0);
          await guarded(() => { interaction.pinchBegin(100, 100, 200, 100); interaction.pinchMove(50, 120, 250, 120); });
          const pinched = [...new Float32Array(await renderer.getArrayBufferAsync(interaction.resources.buffers.view))];
          check(pinched[0] === 4 && Math.abs(pinched[1] + 270) < 0.001 && Math.abs(pinched[2] + 100) < 0.001, "Pinch midpoint anchor moved");
          check(await readSelection(interaction) === 0, "Pinch cleared the selected node");
          await guarded(() => interaction.pinchMove(150, 120, 150, 120));
          const zero = [...new Float32Array(await renderer.getArrayBufferAsync(interaction.resources.buffers.view))];
          check(zero.every((v, i) => v === pinched[i]), "Zero-distance active pinch changed the view");
          await selected(223.2, 196, 0);
          images.push({ name: "pinched", image: canvas.toDataURL(), point: [223.2, 196], dpr: 2 });
          await guarded(() => { interaction.pan(40, 40); interaction.move(40, 40); interaction.end();
            interaction.pinchBegin(150, 120, 150, 120); interaction.pinchMove(145, 120, 155, 120); });
          const unchanged = [...new Float32Array(await renderer.getArrayBufferAsync(interaction.resources.buffers.view))];
          check(await readSelection(interaction) === 0, "Pan handoff cleared the selected node");
          check(unchanged.every((v, i) => Math.abs(v - pinched[i]) < 0.001), "Handoff or zero-distance pinch jumped");
          await guarded(() => { interaction.pinchBegin(100, 100, 200, 100); interaction.pinchMove(0, 100, 10000, 100); });
          check(new Float32Array(await renderer.getArrayBufferAsync(interaction.resources.buffers.view))[0] === 8, "Zoom maximum failed");
          await guarded(() => { interaction.pinchBegin(0, 100, 10000, 100); interaction.pinchMove(149.5, 100, 150.5, 100); });
          check(new Float32Array(await renderer.getArrayBufferAsync(interaction.resources.buffers.view))[0] === 0.25, "Zoom minimum failed");
          const afterView = [...new Float32Array(await renderer.getArrayBufferAsync(state.buffers.nodes))];
          check(afterView.every((v, i) => v === released[i]), "Pan/pinch changed simulation positions");
          panChecks.push({ panned, pinched, unchanged, simulationUnchanged: true });
        }
        await guarded(() => interaction.clear());
        check(await readSelection(interaction) === FORCE_NO_SELECTION, "GPU clear failed");
        check(state.buffers.nodes.version === 0 && initial.every((v, i) => state.buffers.nodes.array[i] === v), "CPU seed changed");
        rows.push({ count, gpuMoved: true, cpuSeedUnchanged: true });
      } finally { scene.remove(view.mesh); view.dispose(); integrator.dispose(); interaction.dispose(); state.dispose(); }
      check(memory().storage === baseline.storage && memory().bytes === baseline.bytes, "Interaction storage leak");
    }
    const state = createForceState(renderer, { nodes: [{ x: 100, y: 80 }, { x: 144, y: 80 }, { x: 300, y: 80 }] });
    const interaction = createForceInteraction(state);
    try {
      interaction.configure(camera, 256, 256); interaction.pick(122, 80);
      check(await readSelection(interaction) === 0, "tie must choose lowest index");
      interaction.pick(122.25, 80);
      check(await readSelection(interaction) === 1, "nearest must beat lower index");
      interaction.pick(256, 80);
      check(await readSelection(interaction) === FORCE_NO_SELECTION, "offscreen center picked");
    } finally { interaction.dispose(); state.dispose(); }
    const pinned = createForceState(renderer, { nodes: [{ x: 100, y: 80, fx: 100, fy: 80 }, { x: 200, y: 100, vx: 5 }] });
    const controller = createForceInteraction(pinned);
    const dynamics = createForceIntegrator(pinned, { alphaDecay: 0, retention: 1, strengthX: 0, strengthY: 0 }, [], controller.resources);
    const originalPins = [...pinned.buffers.pins.array];
    try {
      controller.configure(camera, 256, 256); controller.begin(100, 80); controller.move(150, 120); dynamics.step();
      const held = [...new Float32Array(await renderer.getArrayBufferAsync(pinned.buffers.nodes))];
      check(held[0] === 150 && held[1] === 120 && held[4] === 205, "Drag override or unrelated motion failed");
      controller.end(); dynamics.step();
      const released = [...new Float32Array(await renderer.getArrayBufferAsync(pinned.buffers.nodes))];
      check(released[0] === 100 && released[1] === 80 && released[4] === 210, "Manual pin was not preserved after drag");
      controller.begin(100, 80); controller.move(160, 130); controller.clear(); dynamics.step();
      const cancelled = [...new Float32Array(await renderer.getArrayBufferAsync(pinned.buffers.nodes))];
      check(cancelled[0] === 100 && cancelled[1] === 80, "Cancelled drag retained a temporary pin");
      check(originalPins.every((v, i) => pinned.buffers.pins.array[i] === v) && pinned.buffers.pins.version === 0, "Drag changed CPU manual pins");
      dragChecks.push({ manualPinHeld: held, manualPinReleased: released, cancelled });
    } finally { dynamics.dispose(); controller.dispose(); pinned.dispose(); }
    const linked = createForceState(renderer, { nodes: [{ x: 50, y: 100 }, { x: 150, y: 100 }], links: [{ source: 0, target: 1 }] });
    const input = createForceInteraction(linked), points = createForceNodeMesh(linked, { interaction: input });
    const edges = createForceEdgeMesh(linked, "#00ffff", input); scene.add(points.mesh, edges.mesh);
    try {
      input.configure(camera, 256, 256); input.pan(5, 5); input.move(25, 15); input.end();
      renderer.render(scene, camera); await device.queue.onSubmittedWorkDone();
      images.push({ name: "panned-link", image: canvas.toDataURL(), point: [120, 110], dpr: 1, rgb: [0, 255, 255], radius: 2, empty: [100, 100] });
    } finally { scene.remove(points.mesh, edges.mesh); points.dispose(); edges.dispose(); input.dispose(); linked.dispose(); }
    const tilted = createForceState(renderer, { nodes: [{ x: 20, y: 30 }, { x: 60, y: 30 }], links: [{ source: 0, target: 1 }] });
    const orbit = createForceInteraction(tilted), discs = createForceNodeMesh(tilted, { interaction: orbit });
    const lines = createForceEdgeMesh(tilted, "#00ffff", orbit); scene.add(discs.mesh, lines.mesh);
    // 60 degrees about y: graph x halves and moves into depth, so nodes land at x 138 and 158, not 148 and 188.
    const turn = storage(orbit.resources.buffers.view, "vec4", 2);
    const seedTurn = Fn(() => {
      turn.element(0).assign(vec4(1, 128, 128, -20)); turn.element(1).assign(vec4(0, Math.sin(Math.PI / 6), 0, Math.cos(Math.PI / 6)));
    })().compute(1, [1]);
    try {
      orbit.configure(camera, 256, 256); renderer.compute(seedTurn);
      // Without the turn, node 0 (x 148) would be nearest here; with it, node 1 (x 158) is.
      orbit.pick(165, 158); check(await readSelection(orbit) === 1, "Pick ignored the view rotation");
      orbit.pick(138, 158); check(await readSelection(orbit) === 0, "Pick missed the rotated node");
      renderer.render(scene, camera); await device.queue.onSubmittedWorkDone();
      images.push({ name: "orbit-node", image: canvas.toDataURL(), point: [138, 158], dpr: 1 });
      // The turned link spans x 138..158; an unturned one would start at 148.
      images.push({ name: "orbit-link", image: canvas.toDataURL(), point: [145, 158], dpr: 1, rgb: [0, 255, 255], radius: 1 });
      // On the turned plane, finger (148,168) is graph (40,40); a flat-plane drag would give (20,40), drawn at (138,168).
      orbit.begin(138, 158); orbit.move(148, 168);
      const tiltDrag = [...new Float32Array(await renderer.getArrayBufferAsync(tilted.buffers.nodes))];
      check(Math.abs(tiltDrag[0] - 40) < 1e-3 && Math.abs(tiltDrag[1] - 40) < 1e-3, `Tilted drag missed the plane: ${tiltDrag.slice(0, 2)}`);
      renderer.render(scene, camera); await device.queue.onSubmittedWorkDone();
      images.push({ name: "orbit-held", image: canvas.toDataURL(), point: [148, 168], dpr: 1, empty: [138, 168] });
      orbit.end(); check(new Uint32Array(await renderer.getArrayBufferAsync(orbit.resources.buffers.selection))[1] === 0, "Tilted drag did not release");
      // Nearly edge-on (88 degrees) the finger ray meets the plane ~2000 units away: the grab is refused and nothing moves.
      const edgeOn = Fn(() => { turn.element(1).assign(vec4(0, Math.sin(Math.PI * 44 / 180), 0, Math.cos(Math.PI * 44 / 180))); })().compute(1, [1]);
      try { renderer.compute(edgeOn); } finally { edgeOn.dispose(); }
      orbit.begin(128, 158);
      const refused = new Uint32Array(await renderer.getArrayBufferAsync(orbit.resources.buffers.selection));
      check(refused[0] !== FORCE_NO_SELECTION && refused[1] !== 1, `Edge-on grab started a drag: ${refused}`);
      orbit.move(200, 200); orbit.end();
      const flat = [...new Float32Array(await renderer.getArrayBufferAsync(tilted.buffers.nodes))];
      check(flat.every((v, i) => v === tiltDrag[i]), `Edge-on drag moved a node: ${flat}`);
    } finally { seedTurn.dispose(); scene.remove(discs.mesh, lines.mesh); discs.dispose(); lines.dispose(); orbit.dispose(); tilted.dispose(); }
    const spun = createForceState(renderer, { nodes: [{ x: 20, y: 30 }, { x: 60, y: 30 }], links: [{ source: 0, target: 1 }] });
    const spin = createForceInteraction(spun), spunNodes = createForceNodeMesh(spun, { interaction: spin });
    const spunLinks = createForceEdgeMesh(spun, "#00ffff", spin); scene.add(spunNodes.mesh, spunLinks.mesh);
    const place = storage(spin.resources.buffers.view, "vec4", 1);
    const seedPlace = Fn(() => { place.element(0).assign(vec4(1, 108, 128, -20)); })().compute(1, [1]);
    try {
      spin.configure(camera, 256, 256); renderer.compute(seedPlace);
      const readSpin = async () => [...new Float32Array(await renderer.getArrayBufferAsync(spin.resources.buffers.view))];
      const viewBuffer = backend.get(spin.resources.buffers.view).buffer; let viewWrites = 0;
      device.queue.writeBuffer = (...args: Parameters<GPUQueue["writeBuffer"]>) => { if (args[0] === viewBuffer) viewWrites++; return writeBuffer(...args); };
      // A third of the 256 px view turns 60 degrees about the camera's up axis through the screen centre.
      try { spin.begin(128, 60); spin.move(128 + 256 / 3, 60); } finally { device.queue.writeBuffer = writeBuffer; }
      check(viewWrites === 0, "CPU wrote the GPU view");
      const turned = [...new Float32Array(await renderer.getArrayBufferAsync(spin.resources.buffers.view))];
      const expected = [1, 118, 128, -20 + 10 * Math.sqrt(3), 0, 0.5, 0, Math.sqrt(3) / 2];
      check(turned.every((v, i) => Math.abs(v - expected[i]) < 1e-3), `Orbit view ${turned}`);
      // Unturned, nodes 0 and 1 tie here (x 128 and 168); turned, node 1 sits on it.
      spin.end(); spin.pick(148, 158); check(await readSelection(spin) === 1, "Pick did not follow the orbit");
      renderer.render(scene, camera); await device.queue.onSubmittedWorkDone();
      images.push({ name: "orbit-drag", image: canvas.toDataURL(), point: [148, 158], dpr: 1, empty: [168, 158] });
      // Tilted 60 degrees with the graph origin off the centre ray: the graph point under the screen centre must stay there.
      const tilt = Fn(() => { place.element(0).assign(vec4(1, 108, 128, -20)); })().compute(1, [1]);
      const tiltTurn = storage(spin.resources.buffers.view, "vec4", 2);
      const tiltOrient = Fn(() => { tiltTurn.element(1).assign(vec4(0, 0.5, 0, Math.sqrt(3) / 2)); })().compute(1, [1]);
      try { renderer.compute([tilt, tiltOrient]); } finally { tilt.dispose(); tiltOrient.dispose(); }
      const rotate = (q: number[], v: number[]) => {
        const [x, y, z, w] = q, c = [y * v[2] - z * v[1] + w * v[0], z * v[0] - x * v[2] + w * v[1], x * v[1] - y * v[0] + w * v[2]];
        return [v[0] + 2 * (y * c[2] - z * c[1]), v[1] + 2 * (z * c[0] - x * c[2]), v[2] + 2 * (x * c[1] - y * c[0])];
      };
      const centreGraph = (v: number[]) => { // centre ray (128,128,z) meets the plane through T with normal R*z
        const n = rotate(v.slice(4), [0, 0, 1]), z = v[3] - ((128 - v[1]) * n[0] + (128 - v[2]) * n[1]) / n[2];
        const local = rotate([-v[4], -v[5], -v[6], v[7]], [128 - v[1], 128 - v[2], z - v[3]]);
        return [local[0] / v[0], local[1] / v[0]];
      };
      for (const [dx, dy] of [[0, 40], [40, 0]]) {
        const before = await readSpin(), g = centreGraph(before);
        spin.begin(128, 60); spin.move(128 + dx, 60 + dy); spin.end();
        const after = await readSpin(), w = rotate(after.slice(4), [g[0] * after[0], g[1] * after[0], 0]);
        check(Math.abs(w[0] + after[1] - 128) < 1e-2 && Math.abs(w[1] + after[2] - 128) < 1e-2, `Orbit slid the centre point ${g} to ${[w[0] + after[1], w[1] + after[2]]}`);
      }
      spin.begin(128, 60); for (let i = 0; i < 1000; i++) spin.move(128 + (i % 7) * 30, 60 + (i % 5) * 20); spin.end();
      const long = [...new Float32Array(await renderer.getArrayBufferAsync(spin.resources.buffers.view))];
      check(long.every(Number.isFinite) && Math.abs(Math.hypot(...long.slice(4)) - 1) < 1e-5, `Long orbit drifted: ${long}`);
    } finally { seedPlace.dispose(); scene.remove(spunNodes.mesh, spunLinks.mesh); spunNodes.dispose(); spunLinks.dispose(); spin.dispose(); spun.dispose(); }
    const twisted = createForceState(renderer, { nodes: [{ x: 20, y: 30 }, { x: 60, y: 30 }], links: [{ source: 0, target: 1 }] });
    const twist = createForceInteraction(twisted), twistNodes = createForceNodeMesh(twisted, { interaction: twist });
    const twistLinks = createForceEdgeMesh(twisted, "#00ffff", twist); scene.add(twistNodes.mesh, twistLinks.mesh);
    const placeTwist = storage(twist.resources.buffers.view, "vec4", 1);
    const seedTwist = Fn(() => { placeTwist.element(0).assign(vec4(1, 108, 128, -20)); })().compute(1, [1]);
    const readView = async () => [...new Float32Array(await renderer.getArrayBufferAsync(twist.resources.buffers.view))];
    try {
      twist.configure(camera, 256, 256); renderer.compute(seedTwist); twist.pick(128, 158);
      // The finger pair turns a quarter about its midpoint (128,128): the graph turns with it.
      twist.pinchBegin(108, 128, 148, 128); twist.pinchMove(128, 108, 128, 148);
      const quarter = await readView(), expectQuarter = [1, 128, 108, -20, 0, 0, Math.SQRT1_2, Math.SQRT1_2];
      check(quarter.every((v, i) => Math.abs(v - expectQuarter[i]) < 1e-3), `Twist view ${quarter}`);
      check(await readSelection(twist) === 0, "Twist cleared the selected node");
      // Unturned, nothing is within reach here; turned, node 1 sits on it.
      twist.pick(98, 168); check(await readSelection(twist) === 1, "Pick did not follow the twist");
      renderer.render(scene, camera); await device.queue.onSubmittedWorkDone();
      images.push({ name: "twisted", image: canvas.toDataURL(), point: [98, 168], dpr: 1, empty: [168, 158] });
      // Spread to twice the distance while the midpoint slides 10 px: zoom and pan about the moving midpoint.
      twist.pinchMove(138, 88, 138, 168);
      const spread = await readView(), expectSpread = [2, 138, 88, -20, 0, 0, Math.SQRT1_2, Math.SQRT1_2];
      check(spread.every((v, i) => Math.abs(v - expectSpread[i]) < 1e-3), `Twist zoom/pan view ${spread}`);
      twist.pinchMove(138, 128, 138, 128); check((await readView()).every((v, i) => v === spread[i]), "Zero-distance twist changed the view");
      twist.end(); twist.resetView();
      const home = await readView(); check([1, 0, 0, 0, 0, 0, 0, 1].every((v, i) => home[i] === v), `Reset view left ${home}`);
      check(await readSelection(twist) === 1, "Reset view cleared the selected node");
    } finally { seedTwist.dispose(); scene.remove(twistNodes.mesh, twistLinks.mesh); twistNodes.dispose(); twistLinks.dispose(); twist.dispose(); twisted.dispose(); }
    // 3D in perspective: a 90-degree camera at z 256 puts (x, y, z) at screen x 128 + 128x/(256 - z).
    const lens = new PerspectiveCamera(90, 1, 0.1, 1000); lens.position.z = 256;
    lens.coordinateSystem = WebGPUCoordinateSystem; lens.updateProjectionMatrix(); lens.updateMatrixWorld(true);
    const cloud = createForceState(renderer, { nodes: [
      { x: 40, y: 0, z: 0 }, { x: 40, y: 0, z: 128 }, { x: 10, y: 0, z: 128 }, { x: 20, y: 0, z: 0 },
    ], links: [{ source: 0, target: 1 }] }, { dimensions: 3 });
    const sight = createForceInteraction(cloud), balls = createForceNodeMesh(cloud, { interaction: sight, radius: 6 });
    const strands = createForceEdgeMesh(cloud, "#00ffff", sight); scene.add(balls.mesh, strands.mesh);
    // Node 2 (near) and node 3 (far) land on x 138; node 2 is drawn first, so it shows only through the depth test.
    const near = storage(sight.resources.buffers.selection, "uvec4", 1);
    const selectNear = Fn(() => { near.element(0).x.assign(2); })().compute(1, [1]);
    try {
      sight.configure(lens, 256, 256); renderer.compute(selectNear);
      renderer.render(scene, lens); await device.queue.onSubmittedWorkDone();
      const frame = canvas.toDataURL();
      // Shaded discs: a pixel centre sits half a pixel from the disc centre, so allow a few levels.
      images.push({ name: "deep-far", image: frame, point: [148, 128], dpr: 1, rgb: [0, 255, 0], tolerance: 6 });
      images.push({ name: "deep-near", image: frame, point: [168, 128], dpr: 1, rgb: [0, 255, 0], tolerance: 6 });
      images.push({ name: "deep-link", image: frame, point: [158, 128], dpr: 1, rgb: [0, 255, 255], radius: 1 });
      images.push({ name: "deep-occlusion", image: frame, point: [138, 128], dpr: 1, tolerance: 6 });
      // Off-centre the sphere shade is lit but darker than full: green 150..240 (unshaded is 255, broken is 0).
      images.push({ name: "deep-shade", image: frame, point: [172, 128], dpr: 1, rgb: [0, 195, 0], tolerance: 45 });
    } finally { selectNear.dispose(); scene.remove(balls.mesh, strands.mesh); balls.dispose(); strands.dispose(); sight.dispose(); cloud.dispose(); }
    // 3D pick and drag. Three nodes on screen x 138: lowest-index would pick 0, last-checked 2, front-most 1.
    const stack = createForceState(renderer, { nodes: [{ x: 20, y: 0, z: 0 }, { x: 10, y: 0, z: 128 }, { x: 30, y: 0, z: -128 }] }, { dimensions: 3 });
    const grip = createForceInteraction(stack, { radius: 6 }), stackNodes = createForceNodeMesh(stack, { interaction: grip, radius: 6 });
    scene.add(stackNodes.mesh);
    try {
      grip.configure(lens, 256, 256);
      grip.pick(138, 128); check(await readSelection(grip) === 1, "3D pick missed the front node");
      // Outside every disc it falls back to the nearest centre within 22 px (a tie: lowest index).
      grip.pick(138, 145); check(await readSelection(grip) === 0, "3D pick lost the nearest-centre fallback");
      // Drag in the screen-parallel plane at z 128: screen (158,138) is (30,-10,128).
      grip.begin(138, 128); grip.move(158, 138);
      const flat = new Float32Array(await renderer.getArrayBufferAsync(stack.buffers.nodes)), deep = new Float32Array(await renderer.getArrayBufferAsync(stack.buffers.depth!));
      check(Math.abs(flat[4] - 30) < 1e-2 && Math.abs(flat[5] + 10) < 1e-2 && Math.abs(deep[4] - 128) < 1e-2, `3D drag left the finger: ${[flat[4], flat[5], deep[4]]}`);
      renderer.render(scene, lens); await device.queue.onSubmittedWorkDone();
      images.push({ name: "deep-held", image: canvas.toDataURL(), point: [158, 138], dpr: 1, tolerance: 6 });
      grip.end(); check(new Uint32Array(await renderer.getArrayBufferAsync(grip.resources.buffers.selection))[1] === 0, "3D drag did not release");
    } finally { scene.remove(stackNodes.mesh); stackNodes.dispose(); grip.dispose(); stack.dispose(); }
    // Fly: in 3D with a perspective camera a pinch dollies toward the point between the fingers.
    const field = createForceState(renderer, { nodes: [{ x: 20, y: 0, z: 0 }, { x: -40, y: 30, z: -60 }] }, { dimensions: 3 });
    const pilot = createForceInteraction(field, { radius: 6 }), fieldNodes = createForceNodeMesh(field, { interaction: pilot, radius: 6 });
    const viewOf = async () => [...new Float32Array(await renderer.getArrayBufferAsync(pilot.resources.buffers.view))];
    scene.add(fieldNodes.mesh);
    try {
      pilot.configure(lens, 256, 256);
      // Twice the finger distance at the centre: the pivot (the origin, 255.9 ahead) comes twice as close.
      pilot.pinchBegin(108, 128, 148, 128); pilot.pinchMove(88, 128, 168, 128); pilot.end();
      const dolly = await viewOf();
      check(dolly[0] === 1 && Math.abs(dolly[1]) < 1e-3 && Math.abs(dolly[2]) < 1e-3 && Math.abs(dolly[3] - 127.95) < 1e-2, `Pinch did not dolly: ${dolly}`);
      renderer.render(scene, lens); await device.queue.onSubmittedWorkDone();
      // Node 0 was 10 px right of centre; twice as close it is 20 px right.
      images.push({ name: "deep-dolly", image: canvas.toDataURL(), point: [148, 128], dpr: 1, rgb: [0, 255, 0], tolerance: 6 });
      // Orbit with the cloud centre on the screen-centre ray turns about it in place.
      pilot.begin(128, 40); pilot.move(168, 40); pilot.end();
      const turned = await viewOf();
      check(turned.slice(1, 4).every((v, i) => Math.abs(v - dolly[i + 1]) < 1e-2) && turned[7] < 0.999, `3D orbit moved the centre: ${turned}`);
      // Keep pinching in: fly through the centre and out past it without NaN or a flip.
      for (let i = 0; i < 40; i++) { pilot.pinchBegin(118, 128, 138, 128); pilot.pinchMove(115, 128, 141, 128); pilot.end(); }
      const through = await viewOf(), eye = [...through.slice(1, 4)];
      check(through.every(Number.isFinite) && Math.abs(Math.hypot(...through.slice(4)) - 1) < 1e-5, `Fly-through broke the view: ${through}`);
      // The cloud centre is now behind the camera (z 256 looking down -z) in the turned frame.
      check(Math.hypot(eye[0], eye[1], eye[2] - 256) > 0 && eye[2] > 256, `Fly-through stopped short of the centre: ${through}`);
      // Past the centre, orbit turns about a point ahead of the camera (>= 30 units), never one behind it:
      // T keeps its distance to that pivot. The centre ray starts at the near plane (0,0,255.9) and looks down -z.
      // A two-finger pan first moves the cloud centre off the centre ray, where a sheet pivot would differ.
      pilot.pinchBegin(60, 128, 80, 128); pilot.pinchMove(60, 150, 80, 150); pilot.end();
      const panned = await viewOf(), centre = panned.slice(1, 4);
      check(Math.hypot(centre[0], centre[1]) > 1, `Pan left the centre on the ray: ${panned}`);
      const reach = [centre[0], centre[1], centre[2] - 255.9], ahead = Math.max(-reach[2], 0.2 * Math.hypot(...reach), 30 * panned[0]);
      const pivot = [0, 0, 255.9 - ahead], span = (t: number[]) => Math.hypot(t[0] - pivot[0], t[1] - pivot[1], t[2] - pivot[2]);
      pilot.begin(128, 40); pilot.move(168, 60); pilot.end();
      const after = await viewOf();
      check(Math.abs(span(after.slice(1, 4)) - span(centre)) < 1e-2 && after[7] !== panned[7], `Orbit past the centre left its pivot: ${after}`);
    } finally { scene.remove(fieldNodes.mesh); fieldNodes.dispose(); pilot.dispose(); field.dispose(); }
    check(errors.length === 0, errors.join("; ")); check(deviceRequests === 1, "Extra GPU device");
    check(Object.values(hits).every((v) => v === 0), "Forbidden CPU interaction path");
    return { kind: "force-interaction-correctness", rows, dragChecks, panChecks, images, baseline, released: memory(), hits, deviceRequests,
      adapter: { vendor: device.adapterInfo.vendor, architecture: device.adapterInfo.architecture, isFallbackAdapter: device.adapterInfo.isFallbackAdapter }, errors, speedClaim: false };
  } finally { output.dispose(); renderer.dispose(); navigator.gpu.requestAdapter = requestAdapter; }
}
(window as unknown as { forceInteractionProof: typeof proof }).forceInteractionProof = proof;
