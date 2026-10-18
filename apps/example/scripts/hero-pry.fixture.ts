// X1.4: the hero mark obeys the magician's rule (Ty, 2026-10-18). At rest and under hover it never
// turns in depth; only a drag turns it and pulls its pieces apart; release springs it back to the
// exact front pose. Drives the same pose code the hero scene runs every frame (hero-pry.ts).
//
// Mutants, each applied for real before this file was believed:
//   drag(): delete the `if (p.pointer !== id) return`    -> "hover" goes red (pointer moves turn the mark)
//   release(): delete `p.pull.to = 0`                    -> "release" goes red (pieces stay apart)
//   release(): delete `if (p.pointer !== id) return`     -> "one pointer at a time" goes red
//   dropIfLost(): delete the release                     -> "a lost capture lets go" goes red
//   step(): delete the snap to exactly 0                 -> "release" goes red (the spring never lands)
//   poseMark(): `rotation.y = 0.01 + pry.yaw.x`          -> "idle" goes red (the mark drifts in depth)
// Run: tsx scripts/hero-pry.fixture.ts
import assert from "node:assert/strict";
import * as THREE from "three";
import { MAX_TURN, SPREAD, atFront, createPry, drag, dropIfLost, grab, piecesOf, poseMark, release, step } from "../src/components/hero-pry";

const DT = 1 / 60;

// Four boxes laid out like the mark's four facets: top, right, bottom, left of the centre.
function markLike() {
  const root = new THREE.Group();
  const group = new THREE.Group();
  root.add(group);
  const spots: [number, number, number][] = [[0.3, 0.6, 0.1], [1.2, -0.2, 0.2], [-0.8, -1.2, 0.5], [-1.4, -0.7, -0.1]];
  for (const [x, y, z] of spots) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.05));
    mesh.position.set(x, y, z);
    group.add(mesh);
  }
  group.updateMatrixWorld(true);
  return { group, pieces: piecesOf(group) };
}

const frame = (pry: ReturnType<typeof createPry>, group: THREE.Group, pieces: ReturnType<typeof piecesOf>, t: number) => {
  step(pry, DT);
  poseMark(group, pieces, pry, t);
};

const atRest = (group: THREE.Group, pieces: ReturnType<typeof piecesOf>) => {
  assert.equal(group.rotation.x, 0, "rotation.x");
  assert.equal(group.rotation.y, 0, "rotation.y");
  for (const p of pieces) assert.ok(p.object.position.equals(p.rest), "a piece left its place");
};

let passed = 0;
const test = (name: string, body: () => void) => {
  body();
  passed += 1;
  console.log(`ok  ${name}`);
};

test("the fixture is real: four pieces, each with a distinct outward direction", () => {
  const { pieces } = markLike();
  assert.equal(pieces.length, 4);
  for (const p of pieces) assert.ok(Math.abs(p.dir.length() - 1) < 1e-9, "direction is a unit vector");
  for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) assert.ok(pieces[i].dir.dot(pieces[j].dir) < 0.99, "two pieces pull the same way");
});

test("idle: 20 s of frames never turn the mark in depth", () => {
  const { group, pieces } = markLike();
  const pry = createPry();
  let moved = false;
  for (let i = 0; i < 1200; i++) {
    frame(pry, group, pieces, i * DT);
    assert.equal(group.rotation.x, 0);
    assert.equal(group.rotation.y, 0);
    moved ||= group.position.y !== 0 || group.rotation.z !== 0;
  }
  assert.ok(moved, "idle motion in the picture plane is still alive");
  for (const p of pieces) assert.ok(p.object.position.equals(p.rest));
});

test("hover: the pointer moving over the mark changes nothing", () => {
  const { group, pieces } = markLike();
  const pry = createPry();
  for (let i = 0; i < 300; i++) {
    drag(pry, 1, Math.sin(i / 7) * 0.4, Math.cos(i / 5) * 0.4); // pointer moves, nothing grabbed
    frame(pry, group, pieces, i * DT);
    atRest(group, pieces);
  }
  assert.ok(atFront(pry));
});

test("drag right turns it right, drag up tips it back, and pulls its pieces apart", () => {
  const { group, pieces } = markLike();
  const pry = createPry();
  grab(pry, 1);
  drag(pry, 1, 0.15, 0.1);
  for (let i = 0; i < 60; i++) frame(pry, group, pieces, i * DT);
  assert.ok(group.rotation.y > 0.05, `yaw ${group.rotation.y}`);
  assert.ok(group.rotation.x < -0.03, `pitch ${group.rotation.x}`);
  for (const p of pieces) assert.ok(p.object.position.distanceTo(p.rest) > 0.05, "a piece did not move");
  // Each piece moved along its own outward direction.
  for (const p of pieces) {
    const along = p.object.position.clone().sub(p.rest).normalize().dot(p.dir);
    assert.ok(along > 0.999, `moved off its line: ${along}`);
  }
});

test("a longer pull pulls further, never past the limits", () => {
  const spread = (ox: number) => {
    const { group, pieces } = markLike();
    const pry = createPry();
    grab(pry, 1);
    drag(pry, 1, ox, 0);
    for (let i = 0; i < 120; i++) frame(pry, group, pieces, i * DT);
    return pieces[0].object.position.distanceTo(pieces[0].rest);
  };
  assert.ok(spread(0.05) < spread(0.15), "a longer drag did not pull further");
  const { group, pieces } = markLike();
  const pry = createPry();
  grab(pry, 1);
  drag(pry, 1, 50, -50);
  for (let i = 0; i < 120; i++) frame(pry, group, pieces, i * DT);
  assert.ok(Math.abs(group.rotation.y) <= MAX_TURN + 1e-6 && Math.abs(group.rotation.x) <= MAX_TURN + 1e-6, "turn is capped");
  assert.ok(pieces[0].object.position.distanceTo(pieces[0].rest) <= SPREAD + 1e-6, "pull is capped");
});

test("release: it springs back over time and lands on the exact front pose", () => {
  const { group, pieces } = markLike();
  const pry = createPry();
  grab(pry, 1);
  drag(pry, 1, 0.3, 0.2);
  for (let i = 0; i < 90; i++) frame(pry, group, pieces, i * DT);
  const turned = group.rotation.y;
  assert.ok(turned > 0.2);
  release(pry, 1);
  frame(pry, group, pieces, 90 * DT);
  assert.ok(group.rotation.y > 0.1 * turned, "it jumped to the front instead of springing");
  let frames = 1;
  while (!atFront(pry) && frames < 600) {
    frame(pry, group, pieces, (90 + frames) * DT);
    frames += 1;
  }
  assert.ok(frames < 240, `still moving after ${frames} frames`);
  atRest(group, pieces);
  // Once landed it stays landed.
  for (let i = 0; i < 120; i++) {
    frame(pry, group, pieces, (90 + frames + i) * DT);
    atRest(group, pieces);
  }
});

test("a frame hitch while dragging or springing stays finite and bounded, and still moves", () => {
  const { group, pieces } = markLike();
  const pry = createPry();
  grab(pry, 1);
  drag(pry, 1, 0.4, 0.4);
  step(pry, 0.5);
  poseMark(group, pieces, pry, 1);
  const held = group.rotation.y;
  assert.ok(held > 0.2 && held <= MAX_TURN + 1e-6, `yaw after a hitch while dragging: ${held}`);
  release(pry, 1);
  step(pry, 0.5);
  poseMark(group, pieces, pry, 2);
  assert.ok(Number.isFinite(group.rotation.y) && Math.abs(group.rotation.y) <= MAX_TURN + 1e-6);
  assert.notEqual(group.rotation.y, held, "the spring did not move on a long frame");
});

test("one pointer at a time: a second finger cannot take, move or release the drag", () => {
  const { group, pieces } = markLike();
  const pry = createPry();
  assert.equal(grab(pry, 1), true);
  assert.equal(grab(pry, 2), false, "a second pointer took hold");
  drag(pry, 1, 0.2, 0);
  drag(pry, 2, -0.3, 0.3); // the second finger moves: no effect
  release(pry, 2); // the second finger lifts: no effect
  assert.equal(pry.grabbed, true, "the second finger's release let go of the first");
  for (let i = 0; i < 60; i++) frame(pry, group, pieces, i * DT);
  assert.ok(group.rotation.y > 0.2, "the first finger's drag was disturbed");
  release(pry, 1);
  assert.equal(pry.grabbed, false);
  assert.equal(grab(pry, 2), true, "the mark cannot be taken again after a release");
});

test("a lost capture lets go, so a cancelled touch cannot leave the mark held and refuse every later grab", () => {
  const { group, pieces } = markLike();
  const pry = createPry();
  dropIfLost(pry, () => false); // nothing held: harmless
  assert.equal(pry.pointer, null);
  grab(pry, 7);
  drag(pry, 7, 0.2, 0.1);
  for (let i = 0; i < 30; i++) frame(pry, group, pieces, i * DT);
  dropIfLost(pry, (id) => id === 7); // R3F still holds it: stays held
  assert.equal(pry.pointer, 7);
  assert.ok(group.rotation.y > 0.1);
  dropIfLost(pry, () => false); // R3F lost it (touch cancelled)
  assert.equal(pry.pointer, null);
  assert.equal(pry.grabbed, false);
  for (let i = 0; i < 300; i++) frame(pry, group, pieces, i * DT);
  atRest(group, pieces);
  assert.equal(grab(pry, 8), true, "the next touch could not grab the mark");
});

test("a drag with a non-finite offset (a zero-size canvas) is ignored", () => {
  const { group, pieces } = markLike();
  const pry = createPry();
  grab(pry, 1);
  drag(pry, 1, Number.NaN, 0.1);
  drag(pry, 1, 0.1, Infinity);
  for (let i = 0; i < 30; i++) frame(pry, group, pieces, i * DT);
  assert.ok(Number.isFinite(group.rotation.x) && Number.isFinite(group.rotation.y));
  assert.equal(group.rotation.y, 0);
});

test("it can be pried again after it landed, and a release with nothing grabbed is harmless", () => {
  const { group, pieces } = markLike();
  const pry = createPry();
  release(pry, 1);
  frame(pry, group, pieces, 0);
  atRest(group, pieces);
  for (let round = 0; round < 3; round++) {
    grab(pry, 1);
    drag(pry, 1, 0.2, 0);
    for (let i = 0; i < 40; i++) frame(pry, group, pieces, i * DT);
    assert.ok(group.rotation.y > 0.1, `round ${round} did not turn`);
    release(pry, 1);
    for (let i = 0; i < 300; i++) frame(pry, group, pieces, i * DT);
    atRest(group, pieces);
  }
});

console.log(`\nhero pry: ${passed} passed`);
