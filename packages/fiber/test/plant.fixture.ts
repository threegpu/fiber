// V1 B1 — THE PROCEDURAL PLANT GENERATOR.
//
// Lives in packages/fiber/test for the reason planet.fixture.ts does: the
// library has no runner of its own, and a fixture that only runs by hand does
// not run. apps/example/scripts/check.mjs runs it.
//
// THE GUARDS COME FIRST. "Same parameters, same mesh" is satisfied perfectly by
// `return theSameMeshAlways()`, so section 1 proves the generator actually
// generates before section 2 asks it to be stable. And the sharp case here is
// that the vacuous plant IS REACHABLE BY DESIGN — at `crook: 0` the seed is
// meant to do nothing — so that is asserted from both sides rather than left as
// a surprise.
//
// THE COMPARATOR IS THE WHOLE MESH. A bounding box observes six numbers and a
// vertex count observes one; a review of the flora gate found nine mutations
// surviving a comparator that narrow. Everything here compares a digest of the
// full position buffer, the index, the flex attribute and the groups.
//
// Run: npx tsx packages/fiber/test/plant.fixture.ts   (exit 0 = pass)

import * as THREE from "three";
import {
  branchingPlant,
  branchRings,
  branchSides,
  leafNodes,
  plantFrames,
  plantSegments,
  simpleTree,
  type BranchingPlantOptions,
} from "../src/scatter";

let failed = 0;
function check(label: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok || !detail ? "" : ` — ${detail}`}`);
  if (!ok) failed++;
}

/** EVERYTHING the geometry is, as one string. Positions to full precision —
 *  this is a determinism claim as well as a difference claim, so rounding here
 *  would hide exactly the drift it exists to catch. */
function digest(geometry: THREE.BufferGeometry): string {
  const position = geometry.attributes.position.array as ArrayLike<number>;
  const flex = geometry.attributes.aFlex?.array as ArrayLike<number> | undefined;
  const index = geometry.index?.array as ArrayLike<number> | undefined;
  return [
    Array.from(position).join(","),
    flex ? Array.from(flex).join(",") : "-",
    index ? Array.from(index).join(",") : "-",
    JSON.stringify(geometry.groups),
  ].join("|");
}

function build(options: BranchingPlantOptions): THREE.BufferGeometry {
  return branchingPlant(options);
}

function digestOf(options: BranchingPlantOptions): string {
  const geometry = build(options);
  const out = digest(geometry);
  geometry.dispose();
  return out;
}

const BASE: BranchingPlantOptions = { seed: 0, height: 6, levels: 3, splits: 3 };

// ═════════════════════════════════════════════════════════════════════════════
// 1. NON-VACUITY — it actually generates, and every parameter is load-bearing.
// ═════════════════════════════════════════════════════════════════════════════

// 1a. THE SEED MAKES A DIFFERENT PLANT. Without this, "same parameters, same
//     mesh" is proved by a generator that ignores its parameters entirely.
const seeds = [0, 1, 2, 3, 7].map((seed) => digestOf({ ...BASE, seed }));
check("five seeds are five different plants", new Set(seeds).size === 5,
  `${new Set(seeds).size} distinct`);

// 1b. AND THE VACUOUS PLANT IS REACHABLE ON PURPOSE. `crook` is how hard the
//     seed bends each branch off its ideal and `curvature` how much it bends
//     along its own length; with both at 0 and no leaves the fan is perfectly
//     regular and the seed genuinely has nothing to do. Asserting only 1a would leave
//     that looking like a bug the first time someone hit it.
const REGULAR = { ...BASE, crook: 0, curvature: 0, leafSize: 0 };
check("at crook 0 and curvature 0 the seed does nothing, by design",
  digestOf({ ...REGULAR, seed: 0 }) === digestOf({ ...REGULAR, seed: 99 }));
check("and crook alone turns the seed back on",
  digestOf({ ...REGULAR, crook: 0.35, seed: 0 }) !== digestOf({ ...REGULAR, crook: 0.35, seed: 99 }));
check("and so does curvature alone",
  digestOf({ ...REGULAR, curvature: 0.5, seed: 0 }) !== digestOf({ ...REGULAR, curvature: 0.5, seed: 99 }));

// 1c. EVERY PARAMETER MOVES THE GEOMETRY, one at a time. A parameter that
//     changes nothing is a lie in the signature.
const baseline = digestOf(BASE);
const levers: [string, BranchingPlantOptions][] = [
  ["height", { height: 11 }],
  ["levels", { levels: 2 }],
  ["splits", { splits: 4 }],
  ["spread", { spread: 70 }],
  ["falloff", { falloff: 0.55 }],
  ["trunkRadius", { trunkRadius: 0.4 }],
  ["leafSize", { leafSize: 1.6 }],
  ["crook", { crook: 0.9 }],
  ["curvature", { curvature: 1 }],
  ["leafSpacing", { leafSpacing: 0.07 }],
  ["seed", { seed: 5 }],
];
for (const [name, override] of levers) {
  check(`${name} moves the geometry on its own`,
    digestOf({ ...BASE, ...override }) !== baseline);
}

// ═════════════════════════════════════════════════════════════════════════════
// 1d. ABSOLUTE CLAIMS — where the geometry actually IS.
//
//     THE HOLE THIS FILLS IS THE ONE THAT MATTERED. Every assertion above is
//     RELATIVE: digest(A) !== digest(B). A review replaced the quaternion that
//     aims each branch with the identity — every branch then points straight up,
//     the branching structure is gone entirely — and all 28 checks stayed green,
//     along with leaves-at-the-base, breadth-first-vs-depth-first, halved
//     spread, three-sided branches, and a removed taper. Twelve mutants in all.
//     Relative checks prove a generator generates *something* distinct and
//     deterministic; they cannot say it is a plant.
// ═════════════════════════════════════════════════════════════════════════════

/** The extreme reach of a mesh in the ground plane — how far the plant spreads
 *  from its own trunk. A pole has almost none; a tree has a crown. */
function spreadRadius(geometry: THREE.BufferGeometry): number {
  const position = geometry.attributes.position;
  let worst = 0;
  for (let v = 0; v < position.count; v++) {
    const radius = Math.hypot(position.getX(v), position.getZ(v));
    if (radius > worst) worst = radius;
  }
  return worst;
}

function topOf(geometry: THREE.BufferGeometry): number {
  geometry.computeBoundingBox();
  return geometry.boundingBox!.max.y;
}

{
  // IT BRANCHES. A plant whose limbs all point along the trunk has no crown, so
  // its reach in the ground plane collapses toward the trunk radius. This is the
  // check the identity-quaternion mutant walks into.
  const plant = build({ ...BASE, seed: 3 });
  const reach = spreadRadius(plant);
  const top = topOf(plant);
  check("the plant spreads — limbs leave the trunk line", reach > top * 0.25,
    `reach ${reach.toFixed(2)} against height ${top.toFixed(2)}`);
  check("and it is a plant, not a bush — it is taller than it is wide", top > reach,
    `${top.toFixed(2)} vs ${reach.toFixed(2)}`);
  plant.dispose();

  // SPREAD IS THE LEVER THAT CONTROLS THAT, and it controls it in the stated
  // direction. Halving `spread` survived every relative check.
  const narrow = build({ ...BASE, seed: 3, spread: 12 });
  const wide = build({ ...BASE, seed: 3, spread: 70 });
  check("a wider spread reaches further", spreadRadius(wide) > spreadRadius(narrow) * 1.5,
    `${spreadRadius(wide).toFixed(2)} vs ${spreadRadius(narrow).toFixed(2)}`);
  check("spread 0 grows a pole", spreadRadius(build({ ...BASE, spread: 0, curvature: 0 })) < 0.5);
  narrow.dispose();
  wide.dispose();
}

{
  // HEIGHT SIZES THE PLANT. Hardcoding the root length so `height` no longer
  // reached the skeleton survived everything, because `height` also feeds the
  // flex curve and so still moved the digest. Nothing measured the plant.
  let off = 0;
  const measured: string[] = [];
  for (const height of [2, 6, 11, 30]) {
    const plant = build({ ...BASE, height });
    const top = topOf(plant);
    measured.push(`${height}->${top.toFixed(2)}`);
    // Branch lean means the skeleton reaches ~94% of `height`; leaf cards centre
    // on their tips and push back past it by up to half a card. The band is wide
    // because both effects are real, and narrow enough that a plant ignoring
    // `height` cannot sit inside it for four different values.
    if (top < height * 0.9 || top > height * 1.25) off++;
    plant.dispose();
  }
  check("height sizes the plant, at every scale", off === 0, measured.join(" "));
}

{
  // FALLOFF SHORTENS EACH GENERATION. Removing the length taper survived, and
  // removing the radius taper survived, because `falloff` also feeds the
  // geometric series that sets the root length.
  const squat = build({ ...BASE, falloff: 0.4 });
  const open = build({ ...BASE, falloff: 0.9 });
  // At the same total height, a fast taper puts most of the height in the trunk
  // and leaves a tight crown; a slow one spreads it through the branches.
  check("a faster taper makes a tighter crown",
    spreadRadius(squat) < spreadRadius(open),
    `${spreadRadius(squat).toFixed(2)} vs ${spreadRadius(open).toFixed(2)}`);
  check("both still finish near the declared height",
    Math.abs(topOf(squat) - 6) < 1.6 && Math.abs(topOf(open) - 6) < 1.6,
    `${topOf(squat).toFixed(2)} / ${topOf(open).toFixed(2)}`);
  squat.dispose();
  open.dispose();
}

{
  // LEAFSIZE SIZES THE CARD. Hardcoding the card survived, because `leafSize`
  // also offsets where the card is placed.
  const small = build({ ...BASE, leafSize: 0.3 });
  const large = build({ ...BASE, leafSize: 2 });
  check("bigger leaves reach further", spreadRadius(large) > spreadRadius(small) + 0.5,
    `${spreadRadius(large).toFixed(2)} vs ${spreadRadius(small).toFixed(2)}`);
  check("bigger leaves do not add vertices — only the card grows",
    large.attributes.position.count === small.attributes.position.count);
  small.dispose();
  large.dispose();
}

{
  // GROUP 0 IS BARK AND GROUP 1 IS LEAVES — identity, not presence. Swapping the
  // two indices survived a check that only counted them, and it renders bark
  // with the leaf alpha-cutout material across a whole forest.
  //
  // The arithmetic is the point. A branch is a tube of `rings` rings and `sides`
  // sides, closed by a cap: 2·sides·(rings − 1) + sides triangles. The default
  // skeleton is 1+3+9+27 = 40 segments, so bark is 72 + 3·49 + 9·30 + 27·25 =
  // 1164 triangles. A leaf is a folded card of 4, one per leaf node.
  const plant = build(BASE);
  const [bark, leaves] = plant.groups;
  const skeleton = plantSegments(BASE);
  const barkTriangles = skeleton.segments.reduce((sum, { depth }) =>
    sum + 2 * branchSides(depth) * (branchRings(depth) - 1) + branchSides(depth), 0);
  const leafCount = leafNodes(skeleton, plantFrames(skeleton), { seed: BASE.seed, size: skeleton.leafCard }).length;
  check("the reference skeleton is 40 segments and 1164 bark triangles",
    skeleton.segments.length === 40 && barkTriangles === 1164, `${skeleton.segments.length}, ${barkTriangles}`);
  check("group 0 carries exactly the bark triangles", bark.materialIndex === 0 && bark.count === barkTriangles * 3,
    `material ${bark.materialIndex}, ${bark.count / 3} triangles`);
  check("group 1 carries exactly the leaf triangles",
    leafCount > 0 && leaves.materialIndex === 1 && leaves.count === leafCount * 4 * 3,
    `material ${leaves.materialIndex}, ${leaves.count / 3} triangles, ${leafCount} leaves`);
  check("bark comes first, so a [bark, canopy] material array lands right",
    bark.start === 0 && leaves.start === bark.count);
  // THE BLIND SPOT IN THE LINE ABOVE, named rather than left implicit: counting
  // triangles can only tell the two groups apart while their counts DIFFER. The
  // default is 1164 against 2380, so a swap is unmistakable — but a configuration
  // where they happened to match would let the swap through. Asserted here so
  // the check keeps the property it depends on.
  check("the two groups have different sizes, which is what makes them tellable apart",
    bark.count !== leaves.count, `${bark.count / 3} vs ${leaves.count / 3} triangles`);
  plant.dispose();
}

{
  // LEAVES GROW ON THE TERMINAL TWIGS. Placing them at the base of the plant
  // survived every relative check, and it is the difference between a leafy
  // crown and foliage growing out of the trunk. Leaves droop, so they need not
  // top the highest branch; they must all start above the trunk.
  const leafy = build({ ...BASE, seed: 5 });
  const bare = build({ ...BASE, seed: 5, leafSize: 0 });
  const firstLeaf = bare.attributes.position.count;
  let lowestLeaf = Infinity;
  for (let v = firstLeaf; v < leafy.attributes.position.count; v++) lowestLeaf = Math.min(lowestLeaf, leafy.attributes.position.getY(v));
  const trunkTop = plantSegments({ ...BASE, seed: 5 }).segments[0].end.y;
  check("the leaves are in the crown — none hangs down to the trunk", lowestLeaf > trunkTop,
    `${lowestLeaf.toFixed(3)} vs ${trunkTop.toFixed(3)}`);
  check("and they reach further out than the bare skeleton",
    spreadRadius(leafy) > spreadRadius(bare),
    `${spreadRadius(leafy).toFixed(3)} vs ${spreadRadius(bare).toFixed(3)}`);
  leafy.dispose();
  bare.dispose();
}

{
  // THE LEAVES ARE ATTACHED TO THE BRANCHES, and this is the one that finally
  // catches an identity aim quaternion. Replacing that quaternion leaves the
  // SKELETON correct — every segment still starts where its parent ended — and
  // only the drawn cylinders point wrong. So the plant still spreads, still
  // stands its height, still has a crown-shaped bounding box, and every check
  // above stays green while the geometry is a scatter of disconnected vertical
  // sticks with foliage hanging in the air beside them.
  //
  // What that actually breaks is contact: a leaf grows from its twig's surface,
  // so if the twig is not drawn along its own direction the leaf ends up nowhere
  // near any bark. Measured against the bark's triangles, not its vertices: a
  // twig's rings are further apart than a leaf is long.
  const plant = build(BASE);
  const position = plant.attributes.position;
  const [barkGroup, leafGroup] = plant.groups;
  const index = plant.index!;
  const corner = (i: number) => new THREE.Vector3().fromBufferAttribute(position, index.getX(i));
  const bark: THREE.Triangle[] = [];
  for (let i = barkGroup.start; i < barkGroup.start + barkGroup.count; i += 3) bark.push(new THREE.Triangle(corner(i), corner(i + 1), corner(i + 2)));
  // A leaf is 6 vertices, its base edge being 0 and 2. The leaf is folded, so
  // vertex 1 rides above the twig by design: the edge's midpoint is the petiole.
  const firstLeaf = index.getX(leafGroup.start);
  let worstGap = 0;
  const petiole = new THREE.Vector3(), other = new THREE.Vector3(), nearestPoint = new THREE.Vector3();
  for (let v = firstLeaf; v < position.count; v += 6) {
    petiole.fromBufferAttribute(position, v).add(other.fromBufferAttribute(position, v + 2)).multiplyScalar(0.5);
    let nearest = Infinity;
    for (const triangle of bark) nearest = Math.min(nearest, petiole.distanceTo(triangle.closestPointToPoint(petiole, nearestPoint)));
    worstGap = Math.max(worstGap, nearest);
  }
  // Leaves follow the twig's round arc; the drawn twig is a five-sided tube with
  // one straight run past its collar. The most those two can differ is the arc's
  // sagitta, length·turn/8, plus the flat of a side. That is 3 cm on this plant.
  const allowed = Math.max(...plantSegments(BASE).tips.map(({ length, turn, radius }) =>
    (length * turn) / 8 + radius * (1 - Math.cos(Math.PI / branchSides(3)))));
  check("every leaf touches the branch it grows on", leafGroup.count > 0 && worstGap <= allowed,
    `worst gap ${worstGap.toFixed(4)}, allowed ${allowed.toFixed(4)}`);
  check("and that allowance is small against a leaf", allowed < 0.25 * 0.16, allowed.toFixed(4));
  plant.dispose();
}

{
  // THE ABSOLUTE PIN. Everything above says the geometry moves the right way;
  // this says where it actually IS. Same species of check as the flora gate's
  // recipe strings — a measured look, held to a tolerance, so that a change
  // shows up as a diff someone has to justify rather than as nothing at all.
  //
  // It exists because three mutants survived every relative check: halving the
  // branch lean (every comparison still ordered correctly, just smaller), taking
  // the taper off a branch's own length so twigs are as fat as the trunk, and
  // dropping the cylinders from five sides to three. None changes a direction;
  // all change the plant.
  const plant = build(BASE);
  const position = plant.attributes.position;
  const index = plant.index!;
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const areaOf = (group: { start: number; count: number }): number => {
    let total = 0;
    for (let k = group.start; k < group.start + group.count; k += 3) {
      a.fromBufferAttribute(position, index.getX(k));
      b.fromBufferAttribute(position, index.getX(k + 1));
      c.fromBufferAttribute(position, index.getX(k + 2));
      total += b.sub(a).cross(c.sub(a)).length() / 2;
    }
    return total;
  };
  const near = (value: number, expected: number, tolerance = 0.02) =>
    Math.abs(value - expected) <= expected * tolerance;

  const bark = areaOf(plant.groups[0]);
  const leaf = areaOf(plant.groups[1]);
  // Re-pinned 2026-12-19, after three redesigns this file was not run against:
  // branches that grow out of their parent (d24557cc), curved branches
  // (0750d1b6), and real leaves in place of canopy cards (9ea5887d).
  check(`the reference plant's bark surface is 7.242 m² (${bark.toFixed(3)})`, near(bark, 7.242));
  check(`its foliage surface is 8.822 m² (${leaf.toFixed(3)})`, near(leaf, 8.822));
  check(`it reaches 2.804 m from its trunk (${spreadRadius(plant).toFixed(3)})`,
    near(spreadRadius(plant), 2.804));
  check(`it stands 5.910 m tall (${topOf(plant).toFixed(3)})`, near(topOf(plant), 5.91));
  plant.dispose();
}

// ═════════════════════════════════════════════════════════════════════════════
// 2. THE CHECK B1 ASKS FOR — same parameters, same mesh.
// ═════════════════════════════════════════════════════════════════════════════

check("the same parameters build the identical mesh", digestOf(BASE) === baseline);
// Call ORDER must not matter either: the RNG is created per call, so a
// generator that reached for a module-level stream would pass the line above
// and fail this one.
{
  const first = digestOf({ ...BASE, seed: 4 });
  digestOf({ ...BASE, seed: 88 });
  digestOf({ ...BASE, seed: 12, levels: 5 });
  check("interleaving other plants does not change it", digestOf({ ...BASE, seed: 4 }) === first);
}

// ═════════════════════════════════════════════════════════════════════════════
// 3. THE FLEX CONTRACT — ONE curve for the whole plant.
//    `simpleTree` argues this in prose: two flex laws disagree where parts meet,
//    so a gust slides a limb off its parent. Prose is not a check.
// ═════════════════════════════════════════════════════════════════════════════

{
  const geometry = build({ ...BASE, seed: 3 });
  const position = geometry.attributes.position;
  const flex = geometry.attributes.aFlex.array as ArrayLike<number>;

  let outOfRange = 0;
  let rootMoves = 0;
  // flex must be a function of HEIGHT ALONE, and NAMING the function is what
  // makes that checkable. The first cut binned vertices by rounded y and
  // compared them to each other; at y=6 the curve's slope is 1/3, so two
  // vertices 5e-6 apart in y round into one bin and differ by more than the
  // tolerance. It reported 14 disagreements over a perfectly correct plant —
  // a check measuring its own rounding. Comparing every vertex against the one
  // declared curve has no bins and no artefact, and it is the stronger claim.
  const HEIGHT = 6;
  const curve = (y: number) => Math.min(1, Math.max(0, (y / HEIGHT) ** 2));
  let offCurve = 0;
  let worst = 0;
  for (let v = 0; v < position.count; v++) {
    const value = flex[v];
    if (!(value >= 0 && value <= 1)) outOfRange++;
    const y = position.getY(v);
    if (y <= 1e-6 && value > 1e-6) rootMoves++;
    const drift = Math.abs(value - curve(y));
    if (drift > worst) worst = drift;
    if (drift > 1e-5) offCurve++;
  }
  check("flex stays within 0..1", outOfRange === 0, `${outOfRange} vertices`);
  check("the root never moves", rootMoves === 0, `${rootMoves} vertices`);
  check("every vertex sits on ONE declared curve, not one per branch", offCurve === 0,
    `${offCurve} vertices off it, worst drift ${worst.toExponential(2)}`);
  check("the tips do move — a rigid plant would satisfy every line above",
    Math.max(...Array.from(flex)) > 0.5, String(Math.max(...Array.from(flex))));
  geometry.dispose();
}

// ═════════════════════════════════════════════════════════════════════════════
// 4. THE WORK BUDGET — a parameter must not be able to hang the renderer.
// ═════════════════════════════════════════════════════════════════════════════

{
  // The ideal skeleton at the declared maxima is 3,906 segments — about 72,000
  // vertices. (An earlier version of this comment said 19,530 and "a quarter of
  // a million", roughly 5x over. It read as measured and was not, and the
  // overstatement is what made a 512 cap look like a harmless trim.) The
  // generator stops at 512. This asserts the ceiling holds AND that a truncated
  // plant is still deterministic — a budget that cut at a different point each
  // time would be worse than no budget.
  const heavy = { ...BASE, levels: 5, splits: 5, seed: 2 };
  const geometry = build(heavy);
  check("the heaviest legal plant stays bounded", geometry.attributes.position.count < 20000,
    `${geometry.attributes.position.count} vertices`);
  check("a truncated plant is still deterministic", digestOf(heavy) === digest(geometry));

  // THE BUDGET MUST TAKE DETAIL, NOT LIMBS — the finding that made this section
  // worth rewriting. Growth used to be depth-first, so at (5,5) all 511
  // non-root segments went down ONE top-level branch and the other four were
  // simply absent: a one-armed tree wearing a ceiling that read as harmless.
  // A truncated plant must still look like the plant, so it must still spread.
  // Measured against a plant well inside the budget, at the same height.
  const modest = build({ ...BASE, seed: 2 });
  check("a budget-truncated plant still branches in every direction",
    spreadRadius(geometry) > spreadRadius(modest) * 0.6,
    `reach ${spreadRadius(geometry).toFixed(2)} against ${spreadRadius(modest).toFixed(2)}`);
  check("and still stands its full height",
    topOf(geometry) > 6 * 0.8, `${topOf(geometry).toFixed(2)}`);
  modest.dispose();
  geometry.dispose();

  // TWO-SIDED. A ceiling assertion alone is satisfied by a budget of 4, so the
  // budget must also be shown to BIND — a plant that asks for more than it gets
  // has to come back smaller than the one that asks for exactly what fits.
  // Counted in segments, which is what the budget is spent in: the ideal (5,5)
  // skeleton is 3,906, and generations are grown whole, so 156 of them fit.
  const withinBudget = build({ ...BASE, levels: 3, splits: 3 });
  const overBudget = build({ ...BASE, levels: 5, splits: 5 });
  const grown = plantSegments({ ...BASE, levels: 5, splits: 5 }).segments.length;
  check("the budget actually binds — the greedier plant is capped, not obeyed", grown === 1 + 5 + 25 + 125,
    `${grown} segments`);
  // The index buffer is 16-bit: past 65,535 vertices it would wrap silently.
  check("and its vertices fit the 16-bit index, leaves included",
    overBudget.attributes.position.count <= 65535, `${overBudget.attributes.position.count} vertices`);
  check("and it is still bigger than the modest one, so the cap is not the floor",
    overBudget.attributes.position.count > withinBudget.attributes.position.count,
    `${overBudget.attributes.position.count} vs ${withinBudget.attributes.position.count}`);
  withinBudget.dispose();
  overBudget.dispose();

  // Out-of-range input is clamped, not obeyed.
  const absurd = build({ ...BASE, levels: 99, splits: 99 });
  check("out-of-range levels and splits are clamped",
    absurd.attributes.position.count < 20000, `${absurd.attributes.position.count} vertices`);
  absurd.dispose();
}

// ═════════════════════════════════════════════════════════════════════════════
// 5. THE DRAW-CALL CLAIM — two groups, not one per branch.
//    The first cut of this generator emitted a group per part: 67 draw calls
//    per plant, multiplied by every plant on screen. The merge coalesces runs
//    now, and this is what keeps it coalesced.
// ═════════════════════════════════════════════════════════════════════════════

{
  const leafy = build({ ...BASE, seed: 6 });
  check("a leafy plant is exactly two groups: bark and leaves", leafy.groups.length === 2,
    `${leafy.groups.length} groups`);
  check("the groups cover every triangle exactly once",
    leafy.groups.reduce((sum, g) => sum + g.count, 0) === leafy.index!.count);
  leafy.dispose();

  const bare = build({ ...BASE, seed: 6, leafSize: 0 });
  check("a bare skeleton is one group and grows no leaves", bare.groups.length === 1,
    `${bare.groups.length} groups`);
  check("and it really is smaller, not just differently grouped",
    bare.attributes.position.count < leafy.attributes.position.count);
  bare.dispose();
}

// ═════════════════════════════════════════════════════════════════════════════
// 6. TOTALITY — degenerate input produces a real mesh, never NaN.
// ═════════════════════════════════════════════════════════════════════════════

{
  // THE POPULATION IS THE CLAIM. A section headed "never NaN" whose ten poison
  // values were all FINITE is the vacuous-truth smell: it proved nothing about
  // NaN because it never contained one. Measured before the guard: a single
  // `levels: NaN` emitted 18,432 non-finite position floats, because
  // `Math.round(NaN)` is NaN, `depth >= NaN` is false forever, and growth ran to
  // the budget. three then computes a NaN bounding sphere and frustum culling
  // on the instanced mesh is undefined — a plant that is either always drawn or
  // never drawn, with no error anywhere.
  const values: unknown[] = [Number.NaN, Infinity, -Infinity, null, undefined, "x", {}, -5, 0];
  const keys: (keyof BranchingPlantOptions)[] = [
    "seed", "height", "levels", "splits", "spread", "falloff", "trunkRadius", "leafSize", "crook",
  ];
  let bad = 0;
  let tested = 0;
  for (const value of values) {
    for (const key of keys) {
      tested++;
      const geometry = build({ ...BASE, [key]: value } as BranchingPlantOptions);
      const position = geometry.attributes.position.array as ArrayLike<number>;
      let broke = geometry.attributes.position.count === 0;
      for (let i = 0; i < position.length && !broke; i++) {
        if (!Number.isFinite(position[i])) broke = true;
      }
      // A NaN bounding sphere is the downstream symptom, so check it directly
      // rather than trusting that finite vertices imply one.
      geometry.computeBoundingSphere();
      if (!Number.isFinite(geometry.boundingSphere?.radius ?? Number.NaN)) broke = true;
      if (broke) bad++;
      geometry.dispose();
    }
  }
  check(`every degenerate parameter still builds a finite, non-empty mesh (${tested} combinations)`,
    bad === 0, `${bad} broke`);

  // AND A HOSTILE VALUE MUST NOT MAKE A HUGE PLANT. `falloff` was the one
  // structural parameter without a clamp: at -1 the geometric series is exactly
  // zero, the 1e-6 floor took over, and a plant declared 6 metres came back
  // 7.4 MILLION metres tall — an instanced mesh whose bounding sphere never
  // leaves the frustum, which is the exact cost this file's central decision
  // exists to avoid.
  let huge = 0;
  for (const falloff of [-1, -2, 0, 1, 1.5, 1e9, 0.9999]) {
    const geometry = build({ ...BASE, falloff });
    if (topOf(geometry) > 6 * 3) huge++;
    geometry.dispose();
  }
  check("no falloff value can inflate a 6 metre plant", huge === 0, `${huge} inflated`);
}

// ═════════════════════════════════════════════════════════════════════════════
// 7. ADDITIVE — `simpleTree` is untouched.
//    Its exact geometry is pinned by the player app's flora gate. B1 adds a
//    generator beside it; the day a palette adopts this one, that is a
//    deliberate look change and those pins are what make it visible.
// ═════════════════════════════════════════════════════════════════════════════

{
  const tree = simpleTree({ height: 7, canopyWidth: 4 });
  tree.computeBoundingBox();
  const box = tree.boundingBox!;
  const size = [box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z]
    .map((v) => v.toFixed(3)).join("x");
  check("simpleTree still builds exactly what the flora gate pins",
    size === "4.000x7.000x3.464", size);
  check("simpleTree still carries its two material groups", tree.groups.length === 2,
    `${tree.groups.length}`);
  tree.dispose();
}

console.log(failed === 0
  ? "\nplant gate: OK — every parameter moves the mesh, the seed grows a different plant, the same parameters rebuild it byte for byte, flex is one curve, and the budget holds"
  : `\n${failed} failure(s)`);
process.exit(failed === 0 ? 0 : 1);
