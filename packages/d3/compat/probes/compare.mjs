// Compare a device's probe results with the Node golden file.
// Last-bit drift in transcendental math (sin, exp, pow, log) between engines is expected and
// reported as "close" with its relative size; anything larger is "different" and names where.

export const CLOSE = 1e-12;
const ORDER = ["equal", "close", "different", "error", "missing"];

export const worst = (verdicts) => verdicts.reduce((a, b) => (ORDER.indexOf(b) > ORDER.indexOf(a) ? b : a), "equal");

const NUMBER = /-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi;

function compareNumbers(a, g) {
  if (a === g) return { verdict: "equal" };
  if (!Number.isFinite(a) || !Number.isFinite(g)) return { verdict: "different" };
  const rel = Math.abs(a - g) / Math.max(1, Math.abs(a), Math.abs(g));
  return rel <= CLOSE ? { verdict: "close", maxRel: rel } : { verdict: "different", maxRel: rel };
}

function walk(a, g, path) {
  const where = (suffix = "") => `${path}${suffix}` || "(root)";
  if (typeof a === "number" && typeof g === "number") {
    const r = compareNumbers(a, g);
    return r.verdict === "different" ? { ...r, at: where(), actual: a, golden: g } : r;
  }
  if (typeof a === "string" && typeof g === "string") {
    if (a === g) return { verdict: "equal" };
    const skeleton = (s) => s.replace(NUMBER, "#");
    if (skeleton(a) === skeleton(g)) {
      const an = a.match(NUMBER).map(Number);
      const gn = g.match(NUMBER).map(Number);
      let maxRel = 0;
      for (let i = 0; i < an.length; i++) {
        const r = compareNumbers(an[i], gn[i]);
        if (r.verdict === "different") return { verdict: "different", at: where(), actual: a, golden: g };
        maxRel = Math.max(maxRel, r.maxRel ?? 0);
      }
      return maxRel > 0 ? { verdict: "close", maxRel } : { verdict: "equal" };
    }
    return { verdict: "different", at: where(), actual: a, golden: g };
  }
  if (Array.isArray(a) && Array.isArray(g)) {
    if (a.length !== g.length) return { verdict: "different", at: path ? `${path}.length` : "length", actual: a.length, golden: g.length };
    return fold(a.map((x, i) => () => walk(x, g[i], `${path}[${i}]`)));
  }
  if (a && g && typeof a === "object" && typeof g === "object" && !Array.isArray(a) && !Array.isArray(g)) {
    const ak = Object.keys(a).sort();
    const gk = Object.keys(g).sort();
    if (ak.join("\0") !== gk.join("\0")) return { verdict: "different", at: where(), actual: ak, golden: gk };
    return fold(gk.map((k) => () => walk(a[k], g[k], `${path}.${k}`)));
  }
  return a === g ? { verdict: "equal" } : { verdict: "different", at: where(), actual: a, golden: g };
}

function fold(thunks) {
  let maxRel = 0;
  let verdict = "equal";
  for (const thunk of thunks) {
    const r = thunk();
    if (r.verdict === "different") return r;
    if (r.verdict === "close") {
      verdict = "close";
      maxRel = Math.max(maxRel, r.maxRel);
    }
  }
  return verdict === "close" ? { verdict, maxRel } : { verdict };
}

export function compareCase(actual, golden) {
  const failed = actual && typeof actual === "object" && !Array.isArray(actual) && "error" in actual && !(golden && typeof golden === "object" && "error" in golden);
  if (failed) return { verdict: "error", message: String(actual.error) };
  return walk(actual, golden, "");
}

export function compareResults(actual, golden) {
  const out = {};
  for (const name of Object.keys(golden).sort()) {
    if (!(name in actual)) {
      out[name] = { status: "missing", cases: {} };
      continue;
    }
    const cases = {};
    const verdicts = [];
    for (const key of Object.keys(golden[name]).sort()) {
      const r = key in actual[name] ? compareCase(actual[name][key], golden[name][key]) : { verdict: "missing" };
      verdicts.push(r.verdict);
      if (r.verdict !== "equal") cases[key] = r;
    }
    out[name] = { status: worst(verdicts), cases };
  }
  for (const name of Object.keys(actual)) if (!(name in golden)) out[name] = { status: "unexpected", cases: {} };
  return out;
}
