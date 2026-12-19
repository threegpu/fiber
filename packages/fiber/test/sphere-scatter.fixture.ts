// V1 B2 — INSTANCED SCATTER ON A SPHERE.
//
// Lives in packages/fiber/test for the reason planet.fixture.ts and
// plant.fixture.ts do: the library has no runner of its own, and a fixture that
// only runs by hand does not run. apps/example/scripts/check.mjs runs it.
//
// THE HEADLINE MUTANT, applied for real before this file was believed (the rule
// in ~/.claude/review-contract.md, born from B1 shipping 28 green checks over a
// generator whose branching had been deleted):
//
//     placeSphereCell: replace
//         quaternion.setFromUnitVectors(Y, up).multiply(local)
//     with
//         quaternion.copy(local)
//
//   — every plant on the planet then grows parallel to the world Y axis, which
//   is correct at the north pole and lying face-down at the equator. It is the
//   single most destructive edit available here: the count is right, the
//   positions are right, every plant still sits exactly on the ground, and the
//   world is ruined. APPLIED: section 1B went red, worst tilt 1.919 rad against
//   a 0.240 limit. Restored: 29 green.
//
//   The reason it needs naming is that NOTHING ELSE HERE CATCHES IT. Contact
//   with the ground survives it. Cell membership survives it. Tier subsetting,
//   determinism, the biome question and all 11,578 instance counts survive it.
//   An orientation is not observable from any aggregate — only from an ABSOLUTE
//   claim about which way one instance points, measured against the ground
//   under that same instance.
//
// Second mutant, recorded for the same reason: delete the per-placement `grows`
// rejection in placeSphereCell, keeping the five-point union. APPLIED: section 3
// went red, 2,516 plants on the wrong side of the boundary. Restored: green.
// Nothing else notices, because the union alone still produces a plausible,
// deterministic, well-formed forest — just one whose rainforest bleeds a whole
// cell into the desert beside it.
//
// Third mutant: make `onPatch` always true, so the global cell grid places over
// its whole 3x3 of cells instead of over the ground that actually exists.
// APPLIED: 1,707 plants standing in the air past the edge of the world.
// Restored: green.
//
// A fourth, found by this file rather than predicted by it, and fixed in the
// source: cells at a cube-face edge hang over onto the next face, and placing
// there anyway put 274 of 8,386 instances outside the cell that drew them and
// doubled the density along every seam. Section 1C caught it. The cells are now
// clipped to their own face.
//
// ── THE MUTANT TABLE. Every check here is bound against a named break, and an
// independent review proved three of them had QUIETLY LOST their signal. Re-run
// this table whenever a fixture, a check, or the path it drives changes.
//
//   insideFace -> () => true          274 strays          (section 3b)
//   clip -> identity                  6 anchors past the face edge (3b)
//   face dropped from the cell seed   two faces draw one sequence  (3b)
//   onPatch removed                   1,707 floating      (section 1E)
//   onPatch square -> disc            corners go bare     (1E-corner)
//   orientation -> identity           1.919 rad vs a 0.240 limit (1B)
//   per-placement `grows` removed     2,516 on the wrong side (section 3)
//
// HOW THREE OF THEM DIED. Sections 1C/1E were routed through the production
// footprint path by an earlier fix — a good fix, closing a real gap. But
// `onPatch` is strictly tighter than the face clip wherever a patch exists (0
// of 17,766 face rejections would have survived it), so the later gate
// laundered the earlier one and `insideFace`, `clip` and the far-side guard
// became deletable with every check green. One fix disarmed three checks and
// nothing noticed. Section 3b exists to drive the OTHER legal shape — no
// footprint — where the face clip is the only thing standing.
//
// The lesson is now a rule in ~/.claude/review-contract.md: a check's killed
// mutants are part of its definition, and a green run after a fixture change
// proves nothing the old fixture guarded.
//
// Run: npx tsx packages/fiber/test/sphere-scatter.fixture.ts   (exit 0 = pass)

import * as THREE from "three";
import {
  cellAt,
  cellDirection,
  placeSphereCell,
  sphereCells,
  type ScatterSpecies,
  type SphereBatch,
  type SphereCell,
  type SphereProvider,
  type SphereSpeciesResolver,
} from "../src/scatter";
import { planetFrame } from "../src/planet";

let failed = 0;
function check(label: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok || !detail ? "" : ` — ${detail}`}`);
  if (!ok) failed++;
}

// ── The world under test ─────────────────────────────────────────────────────

const RADIUS = 400;
const CELL = 64;
const EXTENT = 320;

/** A synthetic planet with REAL RELIEF. The frequencies are chosen so the slope
 *  spans roughly 0..1.5 over the patch: a field too smooth makes every slope
 *  test vacuous, since `slopeMax` would never reject anything. */
const provider: SphereProvider = {
  radius: RADIUS,
  heightAt(x, y, z) {
    return 5 * Math.sin(x * 60) * Math.cos(z * 60) + 4 * Math.sin(y * 45);
  },
};

/** Deliberately NOT near a pole: the headline mutant is invisible at +Y, where
 *  the surface up and the world up agree. Here they are 76 degrees apart. */
const CENTRE = ((): [number, number, number] => {
  const [x, y, z] = [1, 0.24, 0.31];
  const length = Math.sqrt(x * x + y * y + z * z);
  return [x / length, y / length, z / length];
})();

function species(name: string, overrides: Partial<ScatterSpecies> = {}): ScatterSpecies {
  return {
    name,
    geometry: new THREE.BufferGeometry(),
    material: new THREE.MeshBasicMaterial(),
    density: 400,
    ...overrides,
  };
}

const GRASS = species("grass", { density: 600, maxTier: 0, scale: [0.7, 1.4], tilt: 0.12 });
const TREE = species("tree", { density: 120, scale: [0.8, 1.3], tilt: 0.05 });
const EVERYWHERE: SphereSpeciesResolver = () => [GRASS, TREE];

const cells = sphereCells(CENTRE, RADIUS, EXTENT, CELL, [1, 3]);
const FOOTPRINT = { centre: CENTRE, half: EXTENT / 2 };
function placeAll(resolver: SphereSpeciesResolver, where = cells): SphereBatch[] {
  return where.flatMap((cell) => placeSphereCell(cell, provider, CELL, resolver, FOOTPRINT));
}
const batches = placeAll(EVERYWHERE);

/** Absolute world position of one instance: the cell origin its mesh sits at,
 *  plus the instance's own cell-relative translation. */
function worldOf(batch: SphereBatch, matrix: THREE.Matrix4): THREE.Vector3 {
  const local = new THREE.Vector3().setFromMatrixPosition(matrix);
  return local.add(new THREE.Vector3(batch.origin[0], batch.origin[1], batch.origin[2]));
}

/** Which way this instance calls "up" — its own local +Y in world space. */
function upOf(matrix: THREE.Matrix4): THREE.Vector3 {
  return new THREE.Vector3().setFromMatrixColumn(matrix, 1).normalize();
}

function* instances(source: SphereBatch[] = batches) {
  for (const batch of source) for (const matrix of batch.matrices) yield { batch, matrix };
}

// ═════════════════════════════════════════════════════════════════════════════
// 0. THE GUARDS. Every claim below is worthless if nothing is placed, if one
//    cell is enumerated, or if the resolver is never consulted — and each of
//    those failure modes passes a suite that only compares outputs.
// ═════════════════════════════════════════════════════════════════════════════

check("the grid enumerates a neighbourhood, not a point", cells.length >= 25,
  `${cells.length} cells`);
check("every cell is a distinct cell",
  new Set(cells.map((c) => c.key)).size === cells.length);
check("more than one LOD tier is reached",
  new Set(cells.map((c) => c.tier)).size >= 2,
  [...new Set(cells.map((c) => c.tier))].sort().join(","));

const total = [...instances()].length;
check("something is actually placed", total > 1000, `${total} instances`);

check("a resolver that grows nothing places nothing",
  placeAll(() => []).length === 0);

// One InstancedMesh per (species, cell) — discipline 1. A second batch for the
// same pair means the forest is drawn twice, which no count check would notice.
const pairs = batches.map((b) => `${b.cell.key}/${b.species.name}`);
check("one batch per (species, cell), never two",
  new Set(pairs).size === pairs.length, `${pairs.length} batches, ${new Set(pairs).size} pairs`);
check("no batch is empty — an empty InstancedMesh is a draw call for nothing",
  batches.every((b) => b.matrices.length > 0));

// ═════════════════════════════════════════════════════════════════════════════
// 1. THE ABSOLUTE ANCHORS — where an instance IS and which way it POINTS.
//
//    This is the section B1 did not have. Everything in sections 2 and 3 is a
//    comparison between two outputs of the code under test, and a suite built
//    only from those proves the placement is deterministic, distinct and finite.
//    It cannot say a plant is standing on the ground.
// ═════════════════════════════════════════════════════════════════════════════

// 1A. CONTACT. Every instance sits exactly on the surface of the field: the
//     length of its world position is the planet radius plus the field's own
//     height at its own direction. Kills a dropped height sample, a wrong
//     radius, a wrong cell origin, and a broken inverse of the cell mapping.
let worstContact = 0;
for (const { batch, matrix } of instances()) {
  const world = worldOf(batch, matrix);
  const length = world.length();
  const height = provider.heightAt(world.x / length, world.y / length, world.z / length);
  worstContact = Math.max(worstContact, Math.abs(length - (RADIUS + height)));
}
check("every instance stands ON the ground, not near it", worstContact < 1e-3,
  `worst gap ${worstContact.toExponential(2)} m`);

// 1B. STANDING UP. An instance's own +Y axis points along its own surface
//     normal direction, to within the lean its species declares. THE HEADLINE
//     MUTANT LIVES HERE — see the file header.
/** EXACTLY 2x the tiltiest species' lean, and the factor is derived rather than
 *  guessed — the first draft used sqrt(2) and this section failed by 0.003 rad,
 *  which is the bound being wrong and not the placement. The local rotation is
 *  the flat path's Euler (tx, yaw, tz), so its Y axis lands at
 *  cos(tx)cos(tz) - sin(tx)sin(tz)sin(yaw), which is cos(tx + tz) at the worst
 *  yaw. Both leans are bounded by `tilt`, so the angle is bounded by 2 * tilt.
 *  A bound this tight is the point: slack is where a mutant hides. */
const MAX_TILT = 2 * 0.12 + 1e-9;
let worstTilt = 0;
let leaning = 0;
for (const { batch, matrix } of instances()) {
  const world = worldOf(batch, matrix);
  const angle = upOf(matrix).angleTo(world.clone().normalize());
  if (angle > worstTilt) worstTilt = angle;
  if (angle > 1e-6) leaning++;
}
check("every instance stands along its OWN up, not the world's", worstTilt < MAX_TILT,
  `worst ${worstTilt.toFixed(3)} rad, limit ${MAX_TILT.toFixed(3)}`);

// And the non-vacuous half: "up" is per-instance, so a placement that used ONE
// up for a whole cell (or for the whole patch) is a different, quieter mutant.
// The patch spans 320 m on a 400 m planet, so the surface direction genuinely
// swings by tens of degrees across it.
const ups = [...instances()].map(({ batch, matrix }) => worldOf(batch, matrix).normalize());
let widest = 0;
for (const a of ups) widest = Math.max(widest, a.angleTo(new THREE.Vector3(...CENTRE)));
check("up is per instance — the patch really curves", widest > 0.25,
  `${widest.toFixed(3)} rad from the patch centre`);
check("and the lean is real rather than a rounding error", leaning === total,
  `${leaning}/${total} lean`);

// 1C. EVERY INSTANCE IS INSIDE THE CELL THAT DREW IT. `cellAt` and
//     `cellDirection` must be exact inverses, or a cell's plants stand in its
//     neighbour and the whole global grid is decorative.
let strays = 0;
for (const { batch, matrix } of instances()) {
  const world = worldOf(batch, matrix).normalize();
  const found = cellAt(CELL / RADIUS, world.x, world.y, world.z);
  if (found.face !== batch.cell.face || found.ci !== batch.cell.ci || found.cj !== batch.cell.cj) {
    strays++;
  }
}
check("every instance lies in the cell that placed it", strays === 0, `${strays} strays`);

// 1D. THE CELL-RELATIVE CONTRACT. A translation is an offset from the cell's own
//     surface point, so it is cell-sized — never planet-sized. This is what
//     keeps float32 precision at planet scale, and an absolute-position
//     regression passes 1A and 1B without it.
let worstOffset = 0;
for (const { matrix } of instances()) {
  worstOffset = Math.max(worstOffset, new THREE.Vector3().setFromMatrixPosition(matrix).length());
}
check("positions are cell-relative, not absolute", worstOffset < CELL * 1.5,
  `worst offset ${worstOffset.toFixed(1)} m against a ${CELL} m cell`);

// 1E. NOTHING STANDS IN THE AIR. A surface patch is the ONLY ground a planet
//     document draws, and the global cell grid overhangs it — 64 m cells cover
//     192 m around a 92 m patch on the seeded surface lab. Every instance must
//     fall inside the patch's own tangent-plane square, measured with the same
//     gnomonic projection `surfacePatch` steps in.
const frame = planetFrame(CENTRE);
let offPatch = 0;
let worstReach = 0;
for (const { batch, matrix } of instances()) {
  const world = worldOf(batch, matrix).normalize();
  const along = world.dot(new THREE.Vector3(...frame.up));
  const east = world.dot(new THREE.Vector3(...frame.east)) / along;
  const north = world.dot(new THREE.Vector3(...frame.north)) / along;
  const reach = Math.max(Math.abs(east), Math.abs(north)) * RADIUS;
  worstReach = Math.max(worstReach, reach);
  if (along <= 0 || reach > EXTENT / 2 + 1e-6) offPatch++;
}
check("no instance stands off the edge of the ground", offPatch === 0, `${offPatch} floating`);
// And the clip is not swallowing the patch: plants reach its rim, they do not
// huddle in the middle. Without this, `return false` passes the check above.
check("and the forest reaches the rim of the ground",
  worstReach > EXTENT / 2 * 0.97, `${worstReach.toFixed(1)} m of ${(EXTENT / 2).toFixed(1)}`);

// 1E-corner. THE GROUND IS A SQUARE, and `max(|east|,|north|)` cannot tell a
// square from the disc inscribed in it — both reach the rim at the axis
// midpoints. A review mutated the footprint test to `hypot(east, north)` and
// every check above stayed green while all four corners of the world went bare.
// So the corners are named: each quadrant must carry plants out past the radius
// of that disc, which only a square footprint can do.
const corners = [0, 0, 0, 0];
for (const { batch, matrix } of instances()) {
  const world = worldOf(batch, matrix).normalize();
  const along = world.dot(new THREE.Vector3(...frame.up));
  const east = world.dot(new THREE.Vector3(...frame.east)) / along * RADIUS;
  const north = world.dot(new THREE.Vector3(...frame.north)) / along * RADIUS;
  if (Math.hypot(east, north) <= EXTENT / 2) continue; // inside the disc: says nothing
  corners[(east > 0 ? 0 : 1) + (north > 0 ? 0 : 2)]++;
}
check("the ground is a SQUARE — all four corners grow", corners.every((n) => n > 0),
  `per quadrant beyond the inscribed disc: ${corners.join(",")}`);

// ═════════════════════════════════════════════════════════════════════════════
// 2. THE FOUR DISCIPLINES CARRIED OVER FROM THE FLAT PATH.
// ═════════════════════════════════════════════════════════════════════════════

const sample = cells.find((c) => c.tier === 0)!;
/** THROUGH THE FOOTPRINT, like production. The first version of this omitted it,
 *  so every discipline below was proved on a code path the renderer never runs —
 *  and the subset claim is exactly the one a clip could break, by rejecting a
 *  placement at tier 0 that tier 1 keeps. It does not (the clip is independent of
 *  the tier), but "it does not" is a thing to check rather than to reason about. */
function at(cell: SphereCell, tier: number): SphereBatch[] {
  return placeSphereCell({ ...cell, tier }, provider, CELL, EVERYWHERE, FOOTPRINT);
}

// Discipline 2 + 3 together, and they are one claim: dropping a tier REMOVES
// plants and moves none. Tier 1 must be the first N of tier 0's own sequence —
// identical matrices, not merely a similar count. Seeding by the tier, or
// re-drawing at a lower density, breaks this and nothing else.
const tier0 = at(sample, 0).find((b) => b.species.name === "tree")!;
const tier1 = at(sample, 1).find((b) => b.species.name === "tree")!;
check("a coarser tier keeps FEWER plants", tier1.matrices.length < tier0.matrices.length,
  `${tier1.matrices.length} of ${tier0.matrices.length}`);
check("and every plant it keeps is exactly where tier 0 had it",
  tier1.matrices.every((m, i) => m.equals(tier0.matrices[i])));
check("a species past its maxTier drops out entirely",
  at(sample, 1).every((b) => b.species.name !== "grass") &&
    at(sample, 0).some((b) => b.species.name === "grass"));

// Discipline 3's other half: two cells are two arrangements, and two species in
// one cell do not stack on the same points.
const neighbour = cells.find((c) => c.key !== sample.key && c.tier === sample.tier)!;
const digest = (b: SphereBatch) => b.matrices.map((m) => m.elements.join(",")).join("|");
check("two cells are two arrangements",
  digest(at(sample, 0)[0]) !== digest(at(neighbour, 0)[0]));
check("two species in one cell draw different sequences",
  digest(at(sample, 0)[0]) !== digest(at(sample, 0)[1]));

// Discipline 4: rejection happens AT placement, and both filters bite.
const steep = placeAll(() => [species("steep", { density: 400, slopeMax: 0.05 })]);
const anywhere = placeAll(() => [species("steep", { density: 400 })]);
const steepCount = [...instances(steep)].length;
const anywhereCount = [...instances(anywhere)].length;
check("a slope limit rejects placements", steepCount < anywhereCount * 0.75,
  `${steepCount} of ${anywhereCount}`);
check("and it is a limit, not a wall", steepCount > 0, `${steepCount}`);

const highOnly = placeAll(() => [species("high", { density: 400, heightRange: [4.5, Infinity] })]);
const highCount = [...instances(highOnly)].length;
check("a height band rejects placements below it",
  highCount > 0 && highCount < anywhereCount * 0.5, `${highCount} of ${anywhereCount}`);
check("nothing grows above the field's own ceiling",
  placeAll(() => [species("sky", { density: 400, heightRange: [50, Infinity] })]).length === 0);
// The absolute half of the height band: not "fewer", but "none below the line".
let belowLine = 0;
for (const { batch, matrix } of instances(highOnly)) {
  const world = worldOf(batch, matrix);
  if (world.length() - RADIUS < 4.5) belowLine++;
}
check("and every survivor really is above it", belowLine === 0, `${belowLine} below`);

// ═════════════════════════════════════════════════════════════════════════════
// 3. THE NEW QUESTION — WHICH SPECIES GROW HERE, asked per placement.
//
//    This is V1 A3-placed's check, and the mutant it is bound against is the
//    deletion of the per-placement rejection (see the file header). A resolver
//    split down a plane puts a hard boundary through the middle of several
//    cells; the union proposes both species in those cells, and only the
//    per-placement question keeps each on its own side.
// ═════════════════════════════════════════════════════════════════════════════

const WET = species("rainforest", { density: 300 });
const DRY = species("desert", { density: 300 });
/** The boundary is the plane through the patch centre's north axis — chosen so
 *  it cuts the patch rather than missing it. */
const split: SphereSpeciesResolver = (x, y, z) => (y * 1 - z * 0.3 > 0.24 ? [WET] : [DRY]);
const sides = placeAll(split);
let wet = 0, dry = 0, wrong = 0;
for (const { batch, matrix } of instances(sides)) {
  const world = worldOf(batch, matrix).normalize();
  const isWet = world.y * 1 - world.z * 0.3 > 0.24;
  if (batch.species.name === "rainforest") { wet++; if (!isWet) wrong++; }
  else { dry++; if (isWet) wrong++; }
}
check("both families grow somewhere in the patch", wet > 100 && dry > 100, `${wet} wet, ${dry} dry`);
check("and NOT ONE plant grows on the wrong side of the boundary", wrong === 0,
  `${wrong} misplaced`);
// The boundary really does cut cells, or the claim above is satisfied by a
// resolver the cells never straddle and the union path is never exercised.
const straddling = new Set(sides.filter((b) => b.species.name === "rainforest").map((b) => b.cell.key));
const mixed = sides.filter((b) => b.species.name === "desert" && straddling.has(b.cell.key));
check("the boundary cuts through cells, so the union path is exercised",
  mixed.length > 0, `${mixed.length} cells grow both`);

// ═════════════════════════════════════════════════════════════════════════════
// 3b. THE LIBRARY'S OTHER LEGAL CALL — no footprint.
//
//     `footprint` is OPTIONAL. `placeSphereCell(cell, provider, size, at)` is
//     public surface: the global grid with no patch to stand on. In that shape
//     the FACE clip is the only thing keeping the six grids a partition of the
//     sphere, and everything below is the signal it carries.
//
//     THIS SECTION EXISTS BECAUSE A REVIEW FOUND IT MISSING. Section 1C used to
//     be the face clip's only witness. Routing every check through the
//     production footprint path — a fix, made to close a different gap — left
//     `insideFace` deletable with all 31 checks green, because `onPatch` is
//     strictly tighter wherever a patch exists (0 of 17,766 face rejections
//     would have survived it). One fix disarmed another check and nothing
//     noticed. The lesson is now a line in ~/.claude/review-contract.md.
//
//     MUTANTS, applied: `insideFace` -> `() => true` puts 274 of 8,386
//     instances outside the cell that drew them. `clip` -> identity moves the
//     precision anchor and the species union off the face. Both restored.
// ═════════════════════════════════════════════════════════════════════════════

const loose = cells.flatMap((cell) => placeSphereCell(cell, provider, CELL, EVERYWHERE));
check("without a footprint the grid still places", [...instances(loose)].length > 1000,
  `${[...instances(loose)].length} instances`);
let looseStrays = 0;
for (const { batch, matrix } of instances(loose)) {
  const world = worldOf(batch, matrix).normalize();
  const found = cellAt(CELL / RADIUS, world.x, world.y, world.z);
  if (found.face !== batch.cell.face || found.ci !== batch.cell.ci || found.cj !== batch.cell.cj) {
    looseStrays++;
  }
}
check("and the FACE clip alone keeps every instance in its own cell",
  looseStrays === 0, `${looseStrays} strays`);
// The clip on the anchor: a cell hanging over the face edge must read its
// origin from a point it owns, or the whole batch is measured from the wrong
// place. Cells that do not overhang are unaffected, so this compares the
// overhanging ones against the face bound directly.
//
// MEASURED IN THE CELL'S OWN FACE COORDINATES, not by asking `cellAt` which
// face the anchor is on. The first draft did ask, and failed on 3 of 64 cells —
// correctly, but for the wrong reason: `clip` lands those anchors EXACTLY on a
// face seam (u or v = 1), where the dominant-axis tie legitimately resolves to
// the neighbour. Sitting on the shared edge is not being off the face. What
// `clip` actually promises is that no anchor is read from BEYOND the face, and
// that is what this asks.
const faceUV = (face: number, x: number, y: number, z: number): [number, number] => {
  switch (face) {
    case 0: return [y / x, z / x];
    case 1: return [y / -x, z / -x];
    case 2: return [z / y, x / y];
    case 3: return [z / -y, x / -y];
    case 4: return [x / z, y / z];
    default: return [x / -z, y / -z];
  }
};
let anchorOff = 0;
for (const batch of loose) {
  const [ox, oy, oz] = batch.origin;
  const length = Math.hypot(ox, oy, oz) || 1;
  const [u, v] = faceUV(batch.cell.face, ox / length, oy / length, oz / length);
  if (Math.abs(u) > 1 + 1e-9 || Math.abs(v) > 1 + 1e-9) anchorOff++;
}
check("and no cell reads its precision anchor from beyond its own face",
  anchorOff === 0, `${anchorOff} anchors past the face edge`);

// THE SEED CARRIES THE FACE. Two cells with equal (ci, cj) on DIFFERENT faces
// must not grow the same arrangement — that is a mirrored copse across a cube
// seam, and "two cells are two arrangements" above never catches it because the
// pair it compares is same-face. Mutant: drop `cell.face` from the hash.
// COMPARED ON A PURELY RNG-DERIVED QUANTITY — the per-instance scale — and not
// on the matrices. The first draft compared digests and was VACUOUS: a matrix
// carries the instance's position, two faces put their cells in different
// places on the sphere, so the digests differ whatever the seed does. It passed
// with the face removed from the hash. Scale is drawn straight from the stream
// and depends on nothing else, so it differs if and only if the seeds differ.
// (Grass declares no slope or height band, so with no footprint nothing is
// rejected and the stream is consumed in lockstep on both faces.)
const twinScales = (face: number) => {
  const batch = placeSphereCell(
    { face, ci: 1, cj: 1, ring: 0, tier: 0, key: `${face}:1:1` },
    provider, CELL, EVERYWHERE,
  ).find((b) => b.species.name === "grass")!;
  const scale = new THREE.Vector3();
  return batch.matrices.map((m) => scale.setFromMatrixScale(m).x.toFixed(9)).join(",");
};
check("two faces at the same cell coordinates draw two different sequences",
  twinScales(0) !== twinScales(4));

// ═════════════════════════════════════════════════════════════════════════════
// 4. STABILITY — same planet, same forest, forever. A forest that reshuffled on
//    remount would be unusable; this is the cheapest claim here and the last,
//    because on its own it is satisfied by returning nothing.
// ═════════════════════════════════════════════════════════════════════════════

check("the same cell places the same plants twice",
  digest(at(sample, 0)[0]) === digest(at(sample, 0)[0]));
check("the grid itself is stable",
  sphereCells(CENTRE, RADIUS, EXTENT, CELL, [1, 3]).map((c) => `${c.key}@${c.tier}`).join(" ") ===
    cells.map((c) => `${c.key}@${c.tier}`).join(" "));

// The cell mapping round-trips for points nowhere near this patch, including
// every face and the axis directions where the dominant-axis tie is decided.
let roundTrips = 0;
for (let face = 0; face < 6; face++) {
  for (const u of [-0.9, -0.3, 0, 0.4, 0.85]) {
    for (const v of [-0.85, -0.2, 0, 0.5, 0.9]) {
      const [x, y, z] = cellDirection(face, u, v);
      const back = cellAt(0.16, x, y, z);
      const want = { face, ci: Math.floor(u / 0.16), cj: Math.floor(v / 0.16) };
      if (back.face === want.face && back.ci === want.ci && back.cj === want.cj) roundTrips++;
    }
  }
}
check("the cell mapping round-trips on all six faces", roundTrips === 150, `${roundTrips}/150`);

console.log(failed === 0
  ? "\nsphere scatter gate: OK — instances stand ON the ground and along their OWN up, inside the cell that drew them, at cell-relative precision; tiers only ever remove plants; and no plant grows on the wrong side of a biome boundary"
  : `\n${failed} failure(s)`);
process.exit(failed === 0 ? 0 : 1);
