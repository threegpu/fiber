// Probe cases for the d3 modules classed pure (plus d3-format and the non-DOM exports of
// d3-interpolate). Each case calls a public export with fixed inputs and returns plain data.
// Rules: no Math.random (seeded randomLcg only), no local-time functions (UTC only), no
// locale-dependent output. Node's output is the golden file; S3/S4 compare device runs to it.

import * as A from "d3-array";
import * as Chord from "d3-chord";
import * as Color from "d3-color";
import * as Contour from "d3-contour";
import { Delaunay } from "d3-delaunay";
import { dispatch } from "d3-dispatch";
import * as Dsv from "d3-dsv";
import * as Ease from "d3-ease";
import * as Force from "d3-force";
import * as Format from "d3-format";
import * as Geo from "d3-geo";
import * as H from "d3-hierarchy";
import * as I from "d3-interpolate";
import { path, pathRound } from "d3-path";
import * as Polygon from "d3-polygon";
import { quadtree } from "d3-quadtree";
import * as R from "d3-random";
import * as S from "d3-scale";
import * as Chromatic from "d3-scale-chromatic";
import * as Shape from "d3-shape";
import * as T from "d3-time";
import * as Timer from "d3-timer";
import * as TF from "d3-time-format";

const utc = (...a) => new Date(Date.UTC(...a));
const iso = (d) => d.toISOString();
const draws = (n, make) => {
  const next = make();
  return Array.from({ length: n }, () => next());
};
const lcg = () => R.randomLcg(42);

const bump = Array.from({ length: 25 }, (_, i) => 4 - (((i % 5) - 2) ** 2 + (Math.floor(i / 5) - 2) ** 2));
const tree = () => ({
  name: "r",
  children: [{ name: "a", value: 3 }, { name: "b", children: [{ name: "c", value: 1 }, { name: "d", value: 2 }] }],
});
const sized = (root) => H.hierarchy(root).sum((d) => d.value || 0);

export const PROBES = {
  "d3-array": {
    stats: () => {
      const v = [4, 1, 9, 3.5, 7];
      return [A.sum(v), A.mean(v), A.median(v), A.quantile(v, 0.3), A.variance(v), A.deviation(v), A.extent(v)];
    },
    ticks: () => [A.ticks(0, 10, 5), A.ticks(0.1, 0.9, 4), A.tickStep(0, 1, 7), A.nice(0.13, 0.87, 5)],
    grouping: () => {
      const rows = [{ k: "x", n: 1 }, { k: "y", n: 2 }, { k: "x", n: 3 }];
      return [
        Array.from(A.group(rows, (d) => d.k), ([k, v]) => [k, v.length]),
        Array.from(A.rollup(rows, (v) => A.sum(v, (d) => d.n), (d) => d.k)),
        A.groupSort(rows, (v) => -v.length, (d) => d.k),
      ];
    },
    bins: () => [
      A.bin().thresholds(3)([1, 2, 3, 4, 5, 6, 7, 8, 9]).map((b) => [b.x0, b.x1, b.length]),
      A.bisectRight([1, 2, 2, 3], 2),
      A.bisectLeft([1, 2, 2, 3], 2),
      A.range(0, 1, 0.25),
      A.cumsum([1, 2, 3]),
    ],
  },
  "d3-chord": {
    chord: () => {
      const c = Chord.chord().padAngle(0.05)([[11, 2, 3], [2, 9, 1], [3, 1, 8]]);
      return [c.groups.map((g) => [g.index, g.startAngle, g.endAngle, g.value]), c.map((e) => [e.source.value, e.target.value])];
    },
    directed: () => Chord.chordDirected()([[1, 2], [3, 4]]).map((e) => [e.source.index, e.target.index, e.source.value]),
    ribbon: () => Chord.ribbon().radius(100)({ source: { startAngle: 0, endAngle: 1 }, target: { startAngle: 2, endAngle: 3 } }),
  },
  "d3-color": {
    rgb: () => [Color.rgb("steelblue").formatHex(), Color.rgb("#abc").formatRgb(), Color.color("rgba(1,2,3,0.5)").opacity],
    hsl: () => {
      const c = Color.hsl("steelblue");
      return [c.h, c.s, c.l, c.formatHsl()];
    },
    lab: () => {
      const c = Color.lab("steelblue");
      return [c.l, c.a, c.b];
    },
    hcl: () => {
      const c = Color.hcl("steelblue");
      return [c.h, c.c, c.l, Color.cubehelix("steelblue").h];
    },
    shade: () => [Color.rgb("steelblue").brighter(1.5).formatHex(), Color.lab("steelblue").darker(2).formatHex()],
  },
  "d3-contour": {
    contours: () =>
      Contour.contours().size([5, 5]).thresholds([0, 2])(bump).map((c) => [c.value, c.coordinates.map((p) => p.map((r) => r.length))]),
    singleRing: () => Contour.contours().size([5, 5]).contour(bump, 2).coordinates[0][0],
    density: () => {
      const out = Contour.contourDensity()
        .x((d) => d[0])
        .y((d) => d[1])
        .size([20, 20])
        .bandwidth(3)
        .thresholds([0.001, 0.003])([[5, 5], [8, 9], [12, 10]]);
      return out.map((c) => [c.value, c.coordinates.length, c.coordinates[0][0].length]);
    },
  },
  "d3-delaunay": {
    triangulation: () => {
      const d = Delaunay.from([[0, 0], [10, 0], [10, 10], [0, 10], [5, 4], [3, 7]]);
      return [Array.from(d.triangles), Array.from(d.halfedges), Array.from(d.hull)];
    },
    find: () => {
      const d = Delaunay.from([[0, 0], [10, 0], [10, 10], [0, 10], [5, 4]]);
      return [d.find(4, 4), d.find(9, 1), d.find(0.2, 9.5)];
    },
    voronoi: () => {
      const v = Delaunay.from([[0, 0], [10, 0], [10, 10], [0, 10], [5, 4]]).voronoi([0, 0, 10, 10]);
      return [v.cellPolygon(4), v.renderCell(4)];
    },
  },
  "d3-dispatch": {
    order: () => {
      const log = [];
      const d = dispatch("start", "end");
      d.on("start.a", (x) => log.push(["a", x]));
      d.on("start.b", (x) => log.push(["b", x]));
      d.call("start", {}, 1);
      d.on("start.a", null);
      d.call("start", {}, 2);
      d.apply("end", null, [3]);
      return log;
    },
    copy: () => {
      const log = [];
      const d = dispatch("e").on("e.x", () => log.push("x")).on("e.y", () => log.push("y"));
      const c = d.copy();
      c.on("e.y", null);
      d.call("e");
      c.call("e");
      return [log, typeof d.on("e.x"), c.on("e.y") === undefined];
    },
    unknownType: () => {
      try {
        dispatch("a").on("b", () => {});
      } catch (e) {
        return e.message;
      }
      return "no error";
    },
  },
  "d3-dsv": {
    csv: () => [Dsv.csvParse("name,age\nAda,36\nGrace,45"), Dsv.csvParse("name,age\nAda,36").columns],
    autoType: () => Dsv.csvParse("a,b,c\n1,2.5,2020-01-01\n,x,true", Dsv.autoType),
    format: () => [Dsv.csvFormat([{ a: 1, b: "x,y" }, { a: 2, b: 'q"r' }]), Dsv.tsvFormatRows([[1, 2], [3, "a\tb"]])],
    custom: () => [Dsv.dsvFormat("|").parseRows("1|2\n3|4"), Dsv.tsvParse("a\tb\n1\t2")],
  },
  "d3-ease": {
    curves: () =>
      [Ease.easeCubic, Ease.easeSin, Ease.easeExp, Ease.easeCircle, Ease.easeElastic, Ease.easeBack, Ease.easeBounce, Ease.easeLinear].map(
        (f) => [0, 0.25, 0.5, 0.75, 1].map(f),
      ),
    polyExponent: () => [Ease.easePoly.exponent(3)(0.5), Ease.easeElasticOut.amplitude(1.5).period(0.4)(0.3), Ease.easeBackIn.overshoot(2)(0.5)],
    inOut: () => [Ease.easeQuadInOut(0.3), Ease.easeBounceOut(0.8), Ease.easeSinIn(0.5)],
  },
  "d3-force": {
    // forceSimulation starts a timer; stop() it at once and step by hand. Positions start on
    // d3-force's phyllotaxis spiral and jiggle uses its own LCG, so this is deterministic.
    manyBody: () => {
      const nodes = Array.from({ length: 6 }, () => ({}));
      Force.forceSimulation(nodes).force("charge", Force.forceManyBody()).force("center", Force.forceCenter(0, 0)).stop().tick(40);
      return nodes.map((n) => [n.x, n.y]);
    },
    links: () => {
      const nodes = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
      const links = [{ source: "a", target: "b" }, { source: "b", target: "c" }, { source: "c", target: "d" }];
      Force.forceSimulation(nodes)
        .force("link", Force.forceLink(links).id((d) => d.id).distance(30))
        .force("charge", Force.forceManyBody().strength(-50))
        .stop()
        .tick(60);
      return [nodes.map((n) => [n.x, n.y]), links.map((l) => [l.source.id, l.target.id])];
    },
    collideRadial: () => {
      const nodes = Array.from({ length: 5 }, () => ({}));
      const sim = Force.forceSimulation(nodes)
        .force("collide", Force.forceCollide(8))
        .force("radial", Force.forceRadial(40, 0, 0))
        .force("x", Force.forceX(5).strength(0.05))
        .force("y", Force.forceY(-5).strength(0.05))
        .stop();
      sim.tick(30);
      return [nodes.map((n) => [n.x, n.y, n.vx, n.vy]), sim.alpha()];
    },
  },
  "d3-format": {
    common: () => [
      Format.format(",.2f")(1234567.891),
      Format.format("~s")(1500000),
      Format.format(".0%")(0.256),
      Format.format("+.3e")(12345.678),
      Format.format("$,.2f")(1234.5),
    ],
    prefix: () => [Format.formatPrefix(",.0", 1e6)(1.5e6), Format.precisionFixed(0.01), Format.precisionRound(0.01, 1.01), Format.precisionPrefix(1e5, 1.3e6)],
    specifier: () => ({ ...Format.formatSpecifier("+.2%") }),
  },
  "d3-geo": {
    measures: () => {
      const poly = { type: "Polygon", coordinates: [[[-10, 40], [-10, 50], [10, 50], [10, 40], [-10, 40]]] };
      return [Geo.geoArea(poly), Geo.geoCentroid(poly), Geo.geoBounds(poly), Geo.geoDistance([0, 0], [90, 0])];
    },
    projections: () => [
      Geo.geoMercator().scale(100).translate([0, 0])([10, 50]),
      Geo.geoOrthographic().rotate([10, 20]).scale(100).translate([0, 0])([30, 40]),
      Geo.geoEquirectangular().scale(100).translate([0, 0]).invert([10, 20]),
    ],
    path: () => {
      const poly = { type: "Polygon", coordinates: [[[-10, 40], [-10, 50], [10, 50], [10, 40], [-10, 40]]] };
      return Geo.geoPath(Geo.geoEquirectangular().scale(100).translate([0, 0]))(poly);
    },
    sphere: () => [
      Geo.geoInterpolate([0, 0], [90, 0])(0.5),
      Geo.geoRotation([30, 40])([10, 10]),
      Geo.geoGraticule().extent([[-20, -20], [20, 20]]).step([10, 10])().coordinates.length,
      Geo.geoLength({ type: "LineString", coordinates: [[0, 0], [90, 0]] }),
    ],
  },
  "d3-hierarchy": {
    tree: () => H.tree().size([100, 50])(sized(tree())).descendants().map((n) => [n.data.name, n.x, n.y]),
    treemap: () =>
      H.treemap().size([100, 60]).padding(2)(sized(tree())).leaves().map((n) => [n.data.name, n.x0, n.y0, n.x1, n.y1]),
    pack: () => H.pack().size([100, 100])(sized(tree())).descendants().map((n) => [n.data.name, n.x, n.y, n.r]),
    partition: () => H.partition().size([100, 30])(sized(tree())).descendants().map((n) => [n.data.name, n.x0, n.x1, n.y0, n.y1]),
    stratify: () =>
      H.stratify()([{ id: "a" }, { id: "b", parentId: "a" }, { id: "c", parentId: "a" }]).descendants().map((n) => [n.id, n.depth, n.height]),
    enclose: () => H.packEnclose([{ x: 0, y: 0, r: 1 }, { x: 3, y: 0, r: 1 }]),
  },
  "d3-interpolate": {
    numbers: () => [I.interpolateNumber(0, 10)(0.25), I.interpolateRound(0, 10)(0.26), I.interpolateArray([0, 1], [10, 11])(0.5), I.interpolateObject({ a: 0 }, { a: 10 })(0.5)],
    colors: () => [
      I.interpolateRgb("red", "blue")(0.5),
      I.interpolateRgb.gamma(2.2)("red", "blue")(0.5),
      I.interpolateHsl("red", "blue")(0.5),
      I.interpolateLab("red", "blue")(0.5),
      I.interpolateHcl("red", "blue")(0.5),
      I.interpolateCubehelix("red", "blue")(0.5),
    ],
    strings: () => [I.interpolateString("a1b22c", "a9b88c")(0.5), I.interpolateDate(utc(2020, 0, 1), utc(2020, 0, 3))(0.5).toISOString()],
    zoom: () => {
      const z = I.interpolateZoom([0, 0, 100], [100, 100, 200]);
      return [z(0.5), z.duration];
    },
    splines: () => [I.interpolateBasis([0, 10, 0])(0.3), I.quantize(I.interpolateRgb("red", "blue"), 3), I.piecewise(I.interpolateRgb, ["red", "green", "blue"])(0.75)],
  },
  "d3-path": {
    commands: () => {
      const p = path();
      p.moveTo(1, 2);
      p.lineTo(3, 4);
      p.quadraticCurveTo(5, 6, 7, 8);
      p.bezierCurveTo(1, 2, 3, 4, 5, 6);
      p.arc(10, 10, 5, 0, Math.PI / 2);
      p.rect(0, 0, 2, 3);
      p.closePath();
      return p.toString();
    },
    arcTo: () => {
      const p = path();
      p.moveTo(0, 0);
      p.arcTo(10, 0, 10, 10, 5);
      return p.toString();
    },
    rounded: () => {
      const p = pathRound(2);
      p.moveTo(1.23456, 2.34567);
      p.arc(1.23456, 2.34567, 3.45678, 0, Math.PI);
      return p.toString();
    },
  },
  "d3-polygon": {
    measures: () => {
      const sq = [[0, 0], [4, 0], [4, 3], [0, 3]];
      return [Polygon.polygonArea(sq), Polygon.polygonCentroid(sq), Polygon.polygonLength(sq)];
    },
    hull: () => Polygon.polygonHull([[0, 0], [1, 1], [2, 0], [1, 0.5], [1, -1]]),
    contains: () => [Polygon.polygonContains([[0, 0], [4, 0], [4, 3], [0, 3]], [1, 1]), Polygon.polygonContains([[0, 0], [4, 0], [4, 3], [0, 3]], [5, 1]), Polygon.polygonArea([[0, 0], [0, 3], [4, 3], [4, 0]])],
  },
  "d3-quadtree": {
    search: () => {
      const q = quadtree().addAll([[1, 1], [5, 5], [9, 2], [3, 8]]);
      return [q.size(), q.find(4, 4), q.find(100, 100, 5) === undefined, q.extent()];
    },
    visit: () => {
      const q = quadtree().addAll([[1, 1], [5, 5], [9, 2], [3, 8]]);
      let nodes = 0;
      q.visit(() => {
        nodes += 1;
      });
      return [nodes, q.data()];
    },
    remove: () => {
      const pts = [[1, 1], [5, 5], [9, 2]];
      const q = quadtree().addAll(pts);
      q.remove(pts[1]);
      return [q.size(), q.data()];
    },
  },
  "d3-random": {
    lcg: () => draws(3, lcg),
    uniformNormal: () => [draws(4, () => R.randomUniform.source(lcg())(1, 5)), draws(4, () => R.randomNormal.source(lcg())(0, 1))],
    discrete: () => [draws(5, () => R.randomInt.source(lcg())(10)), draws(5, () => R.randomBernoulli.source(lcg())(0.5)), draws(5, () => R.randomPoisson.source(lcg())(4))],
    continuous: () => [draws(3, () => R.randomExponential.source(lcg())(2)), draws(3, () => R.randomGamma.source(lcg())(2)), draws(3, () => R.randomLogNormal.source(lcg())(0, 1))],
  },
  "d3-scale": {
    linear: () => {
      const s = S.scaleLinear().domain([0, 10]).range([0, 100]);
      return [s(5), s.invert(50), s.ticks(5), s.tickFormat(5, "~s")(2.5), S.scaleLinear().domain([0, 10]).range([0, 100]).clamp(true)(20)];
    },
    nonlinear: () => [
      S.scaleLog().domain([1, 1000]).range([0, 3])(10),
      S.scalePow().exponent(0.5).domain([0, 100]).range([0, 10])(25),
      S.scaleSqrt().domain([0, 100]).range([0, 10])(16),
      S.scaleSymlog().domain([-100, 100]).range([0, 1])(10),
      S.scaleRadial().domain([0, 1]).range([0, 100])(0.5),
    ],
    time: () => {
      const s = S.scaleUtc().domain([utc(2020, 0, 1), utc(2020, 0, 11)]).range([0, 100]);
      return [s(utc(2020, 0, 6)), s.ticks(5).map(iso)];
    },
    band: () => {
      const s = S.scaleBand().domain(["a", "b", "c"]).range([0, 90]).padding(0.1);
      return [s.bandwidth(), s.step(), ["a", "b", "c"].map(s)];
    },
    discrete: () => [
      S.scaleQuantize().domain([0, 100]).range(["lo", "mid", "hi"])(60),
      S.scaleOrdinal(["x", "y"])("a"),
      S.scaleThreshold().domain([0, 10]).range(["n", "z", "p"])(5),
      S.scaleSequential([0, 1], (t) => t * 2)(0.25),
      S.scaleDiverging([-1, 0, 1], (t) => t)(0.5),
    ],
  },
  "d3-scale-chromatic": {
    interpolators: () => [
      Chromatic.interpolateViridis(0.3),
      Chromatic.interpolateRdYlBu(0.7),
      Chromatic.interpolateRainbow(0.5),
      Chromatic.interpolateSinebow(0.2),
      Chromatic.interpolateTurbo(0.5),
    ],
    schemes: () => [Chromatic.schemeCategory10, Chromatic.schemeBlues[5], Chromatic.schemePaired.length],
    cyclical: () => [Chromatic.interpolateWarm(0.4), Chromatic.interpolateCool(0.4), Chromatic.interpolateCubehelixDefault(0.5)],
  },
  "d3-shape": {
    line: () => {
      const pts = [[0, 0], [10, 20], [20, 10], [30, 30]];
      return [Shape.line()(pts), Shape.line().curve(Shape.curveBasis)(pts), Shape.line().curve(Shape.curveCardinal)(pts), Shape.line().curve(Shape.curveStep)(pts)];
    },
    area: () =>
      Shape.area().x((d) => d[0]).y0(0).y1((d) => d[1])([[0, 10], [10, 20], [20, 5]]),
    arcPie: () => [
      Shape.arc()({ innerRadius: 10, outerRadius: 20, startAngle: 0, endAngle: Math.PI / 2 }),
      Shape.pie()([1, 2, 3]).map((a) => [a.startAngle, a.endAngle]),
    ],
    stack: () =>
      Shape.stack().keys(["a", "b"])([{ a: 1, b: 2 }, { a: 3, b: 4 }]).map((s) => s.map((p) => [p[0], p[1]])),
    symbols: () => [Shape.symbol(Shape.symbolCircle, 100)(), Shape.symbol(Shape.symbolStar, 64)(), Shape.linkHorizontal()({ source: [0, 0], target: [10, 20] })],
  },
  // d3-timer needs a real host clock and frame callback. The checks avoid exact timings:
  // order of firing (spaced 25 ms apart), counts, and elapsed >= delay. Never an upper bound:
  // a throttled tab or a busy device is allowed to be late.
  "d3-timer": {
    flush: () => {
      const log = [];
      Timer.timeout(() => log.push("timeout"), 0);
      Timer.timerFlush();
      return [log, typeof Timer.now(), Timer.now() <= Timer.now()];
    },
    ordering: () =>
      new Promise((resolve) => {
        const log = [];
        const start = Timer.now();
        Timer.timeout(() => log.push("A75"), 75);
        Timer.timeout(() => {
          log.push("B125");
          resolve(log);
        }, 125);
        let n = 0;
        const t = Timer.interval(() => {
          log.push(`C${(n += 1)}`);
          if (n === 3) t.stop();
        }, 50);
        Timer.timeout(() => log.push(Timer.now() - start >= 125 ? "late-ok" : "late-early"), 126);
      }).then((log) => new Promise((r) => Timer.timeout(() => r(log), 150))),
    elapsed: () =>
      new Promise((resolve) => {
        Timer.timeout((elapsed) => resolve([elapsed >= 40, typeof elapsed === "number"]), 40);
      }),
  },
  "d3-time": {
    floor: () => {
      const d = utc(2020, 0, 15, 13, 30);
      return [T.utcDay.floor(d), T.utcWeek.floor(d), T.utcMonday.floor(d), T.utcMonth.floor(d), T.utcHour.round(d)].map(iso);
    },
    offset: () => [T.utcMonth.offset(utc(2020, 0, 31), 1), T.utcDay.offset(utc(2020, 1, 28), 2), T.utcYear.offset(utc(2020, 1, 29), 1)].map(iso),
    ranges: () => [
      T.utcMonth.range(utc(2020, 0, 1), utc(2020, 5, 1)).map(iso),
      T.utcDay.count(utc(2020, 0, 1), utc(2020, 11, 31)),
      T.utcYear.every(2).range(utc(2020, 0, 1), utc(2026, 0, 1)).map(iso),
    ],
  },
  "d3-time-format": {
    format: () => {
      const d = utc(2020, 1, 29, 13, 5, 9);
      return [TF.utcFormat("%Y-%m-%d %H:%M:%S")(d), TF.utcFormat("%A %B %d, %j, week %U")(d), TF.utcFormat("%b %e, %Y %I:%M %p")(d)];
    },
    parse: () => [TF.utcParse("%Y-%m-%d")("2020-02-29").toISOString(), TF.utcParse("%Y-%m-%d")("not a date"), TF.utcParse("%B %d, %Y")("March 5, 2021").toISOString()],
    iso: () => [TF.isoFormat(utc(2020, 1, 29, 12)), TF.isoParse("2020-02-29T12:00:00.000Z").toISOString()],
  },
};
