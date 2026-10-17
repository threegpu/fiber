import { describe, expect, it } from "vitest";
// @ts-expect-error standalone analysis script
import { analyseNotebook } from "./partition.mjs";
const svg = 'return d3.create("svg").node();';
const source = (body: string, extra = "") => `function chart(d3, width) { ${body} }
export default function define(runtime, observer) { const main = runtime.module(); main.define("chart", ["d3", "width"], chart); ${extra} return main; }`;
const scan = (body: string, extra = "") => analyseNotebook(source(body, extra));

describe("partition quality: lexical traversal", () => {
  it("normal recursion is visited without inventing an Observable cycle", () => {
    const a = scan('function walk(n) { if (n) walk(n - 1); } walk(width); ' + svg);
    expect(a.label).toBe("static-svg-candidate");
    expect(a.uncertain).toEqual([]);
    const b = scan('function left(n) { if(n) right(n-1); } function right(n) { left(n); d3.zoom(); } left(width); ' + svg);
    expect(b.label).toBe("interactive");
    expect(b.uncertain).not.toContain("lexical-cycle");
    const cycle = analyseNotebook('export default function define(runtime) { const main = runtime.module(); main.define("chart", ["other"], x=>x); main.define("other", ["chart"], x=>x); return main; }');
    expect(cycle.label).toBe("unknown");
    expect(cycle.uncertain).toContain("dependency-cycle");
  });
  it("recursive arguments cannot hide scheduling in a callback", () => {
    const a = scan('function loop(fn) { if (width) loop(() => setTimeout(() => {}, 0)); fn(); } loop(() => {}); ' + svg);
    expect(a.flags).toContain("interactive");
    expect(a.label).not.toContain("candidate");
  });
  it("recursive return traces require a resolved visual base", () => {
    expect(scan('function make(n) { if(n) return make(n - 1); return d3.create("svg").node(); } return make(width);').label).toBe("static-svg-candidate");
    expect(scan('function make(n) { return make(n - 1); } return make(width);').label).toBe("unknown");
    expect(scan('function make(n) { if(n) return make(n - 1); return d3.create("canvas").node(); } return make(width);').label).toBe("canvas");
  });
  it("event callbacks see initialized lexical bindings and still carry effects", () => {
    const a = scan('const brush = d3.brush().on("brush", () => brush.move(null)); ' + svg);
    expect(a.label).toBe("interactive");
    expect(a.uncertain).not.toContain("lexical-cycle");
    const b = scan('const brush = d3.brush().on("brush", () => { brush.move(null); d3.create("canvas"); }); ' + svg);
    expect(b.flags).toContain("canvas");
    expect(scan('const bad = bad; ' + svg).label).toBe("unknown");
  });
});

describe("partition quality: known calls and callback provenance", () => {
  it("known d3 values retain capability provenance across nested members and invocations", () => {
    expect(scan('const root = d3.pack()(d3.hierarchy({})); root.leaves(); d3.utcMonday.count(0, 1); ' + svg).label).toBe("static-svg-candidate");
    expect(scan('const root = JSON.parse("{}"); root.leaves(); ' + svg).label).toBe("unknown");
    expect(scan('d3[width](); ' + svg).label).toBe("unknown");
    expect(scan('const f = d3.zoom; f(); ' + svg).label).toBe("interactive");
    expect(scan('d3.create("canvas"); ' + svg).label).toBe("canvas");
  });
  it("pure builtin member chains and standard Date methods do not hide arbitrary methods", () => {
    const a = scan('const format = new Intl.NumberFormat("en").format; format(1); new Date().getUTCDay(); Math.max(0,1); JSON.stringify({}); ' + svg);
    expect(a.label).toBe("static-svg-candidate");
    expect(scan('const value = JSON.parse("{}"); value.run(); ' + svg).label).toBe("unknown");
    expect(scan('const value = {map: fn => {setTimeout(fn,0);}}; value.map(() => {}); ' + svg).label).toBe("interactive");
    expect(scan('const value = JSON.parse("{}"); value.map(() => {}); ' + svg).label).toBe("unknown");
  });
  it("selection callbacks receive hierarchy data and the actual element as this", () => {
    const a = scan('const s = d3.create("svg"); s.selectAll("g").data(d3.hierarchy({}).descendants()).join("g").text(d => d.ancestors().map(n => n.data.name).join("/")); s.attr("x", function() {return this.getAttribute("y");}); return s.node();');
    expect(a.label).toBe("static-svg-candidate");
    const b = scan('const s = d3.create("svg"); s.data([{run: () => setTimeout(() => {}, 0)}]).attr("x", d => d.run()); return s.node();');
    expect(b.flags).toContain("interactive");
    expect(b.label).not.toContain("candidate");
    const c = scan('const s = d3.create("svg"); s.data(JSON.parse("[]")).attr("x", d => d.run()); return s.node();');
    expect(c.label).toBe("unknown");
    expect(scan('function helper(value) { value.getAttribute("x"); } helper(JSON.parse("{}")); ' + svg).label).toBe("unknown");
  });
  it("join callbacks take selections rather than being mistaken for element constructors", () => {
    expect(scan('const s = d3.create("svg"); s.selectAll("g").data([1]).join(enter => enter.append("g"), update => update, exit => exit.remove()); return s.node();').label).toBe("static-svg-candidate");
    expect(scan('const s = d3.create("svg"); s.selectAll("g").data([1]).join(enter => enter.append("g").on("click", () => {})); return s.node();').label).toBe("interactive");
    expect(scan('const s = d3.create("svg"); s.append(() => JSON.parse("{}")); return s.node();').label).toBe("unknown");
  });
  it("traced selection methods do not lose events or nested canvas constructors", () => {
    const a = scan('const s=d3.create("svg"); s.remove().attr("width",10); return s.node();');
    expect(a.label).toBe("static-svg-candidate");
    expect(scan('const s=d3.create("svg"); s.remove().on("click",()=>d3.create("canvas")); return s.node();').flags).toEqual(expect.arrayContaining(["interactive", "canvas"]));
    expect(scan('const s=d3.create("svg"); s.unknownMethod(); return s.node();').label).toBe("unknown");
  });
});

describe("partition quality: expressions and conservative control flow", () => {
  it("spread and loop destructuring are scanned, including their capability effects", () => {
    expect(scan('const xs=[...new Set([1,2])]; let a,b; for ([a,b] of [[1,2]]) { Math.max(a,b); } ' + svg).label).toBe("static-svg-candidate");
    const a = scan('const xs=[...(() => {setTimeout(()=>{},0); return [];})()]; ' + svg);
    expect(a.label).toBe("interactive");
    expect(scan('const xs=[...JSON.parse("[]")]; xs[width](); ' + svg).label).toBe("unknown");
    expect(scan('const xs=[...d3[width]()]; ' + svg).label).toBe("unknown");
  });
  it("switch traverses all branches and does not claim an absent return", () => {
    expect(scan('switch(width) {case 0: Math.max(1,2); break; default: Math.min(1,2);} ' + svg).label).toBe("static-svg-candidate");
    expect(scan('switch(width) {case 0: setTimeout(()=>{},0); break;} ' + svg).label).toBe("interactive");
    expect(scan('switch(width) {case 0: return d3.create("svg").node();}').label).toBe("unknown");
    expect(scan('switch(width) {case 0: return d3.create("svg").node(); default: return d3.create("svg").node();}').label).toBe("static-svg-candidate");
    expect(scan('switch(width) {case 0: JSON.parse("{}").run();} ' + svg).label).toBe("unknown");
  });
  it("an explicit validation throw is not an unresolved capability", () => {
    expect(scan('if(width < 0) throw new Error("invalid width"); ' + svg).label).toBe("static-svg-candidate");
    expect(scan('if(width < 0) throw setTimeout(()=>{},0); ' + svg).label).toBe("interactive");
    expect(scan('throw new Error("no output");').label).toBe("unknown");
    expect(scan('if(width < 0) throw JSON.parse("{}").run(); ' + svg).label).toBe("unknown");
  });
  it("data indexing differs from selecting an unresolved capability", () => {
    expect(scan('const rows=[{value:1}]; const value=rows[width].value; ' + svg).label).toBe("static-svg-candidate");
    expect(scan('d3[width](); ' + svg).uncertain).toContain("unresolved-access");
    expect(scan('const rows=[{run:()=>setTimeout(()=>{},0)}]; rows[width].run(); ' + svg).flags).toContain("interactive");
  });
});

it("partition preserves data through d3 grouping and builtin arrays", () => {
  expect(scan('const groups=d3.groups([{date:new Date()}], d=>d.date.getUTCDay()).reverse(); const s=d3.create("svg"); s.data(groups).attr("x", ([year, values])=>values.at(-1).date.getUTCDay()); return s.node();').label).toBe("static-svg-candidate");
  expect(scan('const s=d3.create("svg"); s.data(d3.range(10)).attr("x", (d,i)=>d3.range(3)[i]); return s.node();').label).toBe("static-svg-candidate");
  expect(scan('const values=Array.from([1,2]); values[width]; ' + svg).label).toBe("static-svg-candidate");
  expect(scan('d3[width](); ' + svg).label).toBe("unknown");
});

it("partition does not grant pure provenance to a callback smuggled through a data transform", () => {
  const a=scan('const value=d3.shuffle([{run:()=>setTimeout(()=>{},0)}]); value[0].run(); ' + svg);
  expect(a.flags).toContain("interactive");
  expect(a.label).not.toContain("candidate");
  const b=scan('const value={map:()=>setTimeout(()=>{},0)}; value.map(); ' + svg);
  expect(b.label).toBe("interactive");
});

it("partition scans local class constructors and methods without trusting a dynamic superclass", () => {
  expect(scan('class Path { constructor(){this.points=[];} lineTo(x,y){this.points.push([x,y]);} } const p=new Path(); p.lineTo(1,2); ' + svg).label).toBe("static-svg-candidate");
  expect(scan('class Path { lineTo(){setTimeout(()=>{},0);} } const p=new Path(); p.lineTo(); ' + svg).label).toBe("interactive");
  expect(scan('const Base=JSON.parse("{}").Base; class Path extends Base {} new Path(); ' + svg).label).toBe("unknown");
  expect(scan('const Path=class { draw(){return d3.create("canvas").node();} }; return new Path().draw();').label).toBe("canvas");
});

it("partition scans methods of custom curve classes passed to d3", () => {
  const pure='class Curve { lineTo(x,y){Math.max(x,y);} } d3.line().curve(Curve); ';
  expect(scan(pure + svg).label).toBe("static-svg-candidate");
  expect(scan('class Curve { lineTo(){d3.create("canvas");} } d3.line().curve(Curve); ' + svg).flags).toContain("canvas");
  expect(scan('class Curve { lineTo(){JSON.parse("{}").run();} } d3.line().curve(Curve); ' + svg).label).toBe("unknown");
});

it("partition traces selection transition methods and promise machinery", () => {
  expect(scan('const s=d3.create("svg"); s.empty(); s.dispatch("input"); return s.node();').label).toBe("static-svg-candidate");
  expect(scan('const s=d3.create("svg"); s.transition().attrTween("x",()=>()=>1).end().then(()=>{}); return s.node();').label).toBe("interactive");
  expect(scan('const s=d3.create("svg"); s.transition().tween("x",()=>()=>d3.create("canvas")); return s.node();').flags).toContain("canvas");
  expect(scan('const s=d3.create("svg"); s.unknownMethod(); return s.node();').label).toBe("unknown");
  const runtime=source('invalidation.then(()=>d3.create("canvas")); '+svg).replace('chart(d3, width)', 'chart(d3, width, invalidation)').replace('["d3", "width"]','["d3", "width", "invalidation"]');
  expect(analyseNotebook(runtime).label).toBe("interactive");
  expect(analyseNotebook(runtime).flags).toContain("canvas");
});

it("partition retains typed nested data in callbacks and builtin results", () => {
  expect(scan('d3.contours()([]).map(({coordinates})=>coordinates.map(rings=>rings.map(points=>points.map(([x,y])=>[x,y])))); ' + svg).label).toBe("static-svg-candidate");
  expect(scan('d3.hierarchy(["x",new Map()]).descendants().forEach(({data:[name,value]})=>value.get(name)); ' + svg).label).toBe("static-svg-candidate");
  expect(scan('Math.round(1).toString().padStart(2,"0"); const values=Array.from([new Date()]); values[width].getTime(); ' + svg).label).toBe("static-svg-candidate");
  expect(scan('JSON.parse("{}").coordinates.map(rings=>rings.run()); ' + svg).label).toBe("unknown");
  expect(scan('const s=d3.create("svg"); s.data([{rows:[{run:()=>d3.create("canvas")}]}]).attr("x",d=>d.rows.map(v=>v.run())); return s.node();').flags).toContain("canvas");
});

it("partition types event parameters without trusting unknown event-like objects", () => {
  expect(scan('const s=d3.create("svg"); s.on("click", event=>{event.stopPropagation();event.preventDefault();event.transform.applyX(1);}); return s.node();').label).toBe("interactive");
  expect(scan('const s=d3.create("svg"); s.on("click",event=>{event.preventDefault();d3.create("canvas");}); return s.node();').flags).toContain("canvas");
  expect(scan('JSON.parse("{}").preventDefault(); ' + svg).label).toBe("unknown");
});

it("partition retains numeric range elements through concat without trusting opaque indexed callees", () => {
  expect(scan('const temperatures=d3.range(3000,10001,1000).concat(20000); d3.axisTop(d3.scaleLinear()).tickFormat((_,i)=>temperatures[i].toLocaleString("en")); ' + svg).label).toBe("static-svg-candidate");
  expect(scan('const xs=JSON.parse("[]"); xs[width].run(); ' + svg).label).toBe("unknown");
  expect(scan('const xs=d3.range(3).concat([{run:()=>setTimeout(()=>{},0)}]); xs[width].run(); ' + svg).flags).toContain("interactive");
});

it("partition knows element scrolling while retaining unknown element effects", () => {
  expect(scan('const s=d3.create("svg"); s.node().scrollBy(1,0); return s.node();').label).toBe("static-svg-candidate");
  expect(scan('const s=d3.create("svg"); s.node().scrollBy({top:1,behavior:"smooth"}); return s.node();').label).not.toContain("candidate");
  expect(scan('const s=d3.create("svg"); s.node().unknownMethod(); return s.node();').label).toBe("unknown");
});

it("partition keeps generator iteration separate from generator cell results", () => {
  expect(scan('function* rows(){yield 1;} const xs=[...rows()]; '+svg).label).toBe("static-svg-candidate");
  expect(scan('function* rows(){setTimeout(()=>{},0); yield 1;} const xs=[...rows()]; '+svg).label).toBe("interactive");
  expect(scan('function* rows(){yield JSON.parse("{}");} return rows();').label).toBe("unknown");
});

it("partition does not lose capability mutations or methods in passed objects", () => {
  expect(scan('d3.custom=()=>setTimeout(()=>{},0); d3.custom(); '+svg).label).not.toContain("candidate");
  expect(scan('const s=d3.create("svg"); s.attr=()=>setTimeout(()=>{},0); s.attr(); return s.node();').label).not.toContain("candidate");
  expect(scan('d3.line().context({lineTo(){d3.create("canvas");}}); '+svg).flags).toContain("canvas");
  expect(scan('d3.line().context({lineTo(){JSON.parse("{}").run();}}); '+svg).label).toBe("unknown");
});

it("partition binds a named class expression inside its methods", () => {
  expect(scan('const Factory=class Local { make(){return new Local();} }; const p=new Factory(); p.make(); '+svg).label).toBe("static-svg-candidate");
  expect(scan('const Factory=class Local { make(){setTimeout(()=>{},0);return new Local();} }; new Factory().make(); '+svg).label).toBe("interactive");
  expect(scan('const Factory=class Local { make(){return JSON.parse("{}").run();} }; new Factory().make(); '+svg).label).toBe("unknown");
});

it("partition detects canvas appended to a traced selection or a selected ambient node", () => {
  expect(scan('const s=d3.create("svg"); s.append("g"); return s.node();').label).toBe("static-svg-candidate");
  expect(scan('const s=d3.create("svg"); s.append("canvas"); return s.node();').flags).toContain("canvas");
  expect(scan('d3.select("body").append("canvas"); '+svg).flags).toContain("canvas");
  expect(scan('d3.select("body").append(width); '+svg).label).toBe("unknown");
});

it("partition cannot launder callable data through d3 results", () => {
  const a=scan('const root=d3.hierarchy({run:()=>setTimeout(()=>{},0)}); root.data.run(); '+svg);
  expect(a.label).not.toContain("candidate");
  const b=scan('const rows=d3.map([()=>setTimeout(()=>{},0)], d=>d); rows[0](); '+svg);
  expect(b.label).not.toContain("candidate");
  const c=scan('const root=d3.hierarchy({value:1}); root.data.value; root.leaves(); '+svg);
  expect(c.label).toBe("static-svg-candidate");
  expect(scan('d3.hierarchy({}).unknownEffect(); '+svg).label).toBe("unknown");
});

it("partition follows known hierarchy child data without losing callable fields", () => {
  expect(scan('const root=d3.hierarchy({children:[{id:"a"}]}); root.leaves().map(d=>d.data.id.split(".")); '+svg).label).toBe("static-svg-candidate");
  expect(scan('const root=d3.hierarchy({children:[{run:()=>setTimeout(()=>{},0)}]}); root.leaves()[0].data.run(); '+svg).flags).toContain("interactive");
  expect(scan('const root=d3.hierarchy(JSON.parse("{}")); root.data.run(); '+svg).label).toBe("unknown");
});

it("partition refuses unmodelled callable containers instead of blessing their methods", () => {
  expect(scan('const s=d3.scaleOrdinal().domain([{run:()=>setTimeout(()=>{},0)}]); s.domain()[0].run(); '+svg).label).not.toContain("candidate");
  expect(scan('const values=Array.of({run:()=>setTimeout(()=>{},0)}); values[0].run(); '+svg).label).not.toContain("candidate");
  expect(scan('const values=Array.of(1,2); values.map(x=>Math.abs(x)); '+svg).label).toBe("static-svg-candidate");
  expect(scan('const values=Array.of(1,2); values.unknownEffect(); '+svg).label).toBe("unknown");
});

it("partition models array fill without hiding a callable filled value", () => {
  expect(scan('const matrix=Array.from([1],()=>new Array(3).fill(0)); '+svg).label).toBe("static-svg-candidate");
  expect(scan('const xs=new Array(3).fill(()=>setTimeout(()=>{},0)); xs[0](); '+svg).flags).toContain("interactive");
  expect(scan('JSON.parse("[]").fill(0); '+svg).label).toBe("unknown");
});

it("partition revisits deferred handlers when hierarchy data contains a different callback", () => {
  const body='const s=d3.create("svg"); const handler=(event,d)=>d.data.run(); const first=d3.hierarchy({run:()=>{}}); const second=d3.hierarchy({run:()=>d3.create("canvas")}); s.datum(first).on("click",handler); s.datum(second).on("click",handler); return s.node();';
  expect(scan(body).flags).toContain("canvas");
  expect(scan(body.replace('()=>d3.create("canvas")','()=>JSON.parse("{}").run()')).label).toBe("unknown");
});

it("partition recursion cannot hide a changed callable object argument", () => {
  const a=scan('function loop(value){if(width)loop({run:()=>setTimeout(()=>{},0)});value.run();}loop({run:()=>{}}); '+svg);
  expect(a.label).not.toContain("candidate");
  expect(a.flags).toContain("interactive");
  expect(scan('function loop(value){if(width)loop({run:()=>JSON.parse("{}").run()});value.run();}loop({run:()=>{}}); '+svg).label).toBe("unknown");
});

it("partition loop destructuring follows callable values by position", () => {
  expect(scan('let run; for([run] of [[()=>Math.max(1,2)]]) run(); '+svg).label).toBe("static-svg-candidate");
  expect(scan('let run; for([run] of [[()=>setTimeout(()=>{},0)]]) run(); '+svg).flags).toContain("interactive");
  expect(scan('let run; for([run] of JSON.parse("[]")) run(); '+svg).label).toBe("unknown");
});

it("partition Array.from callbacks receive their known input elements once", () => {
  expect(scan('Array.from([{date:new Date()}], row=>row.date.getTime()); '+svg).label).toBe("static-svg-candidate");
  expect(scan('Array.from([{run:()=>setTimeout(()=>{},0)}], row=>row.run()); '+svg).label).toBe("interactive");
  expect(scan('Array.from(JSON.parse("[]"), row=>row.run()); '+svg).label).toBe("unknown");
});

it("partition keeps scheduler flags when the dependency is unavailable and renamed", () => {
  const text=source('schedule(()=>{},0); '+svg).replace('chart(d3, width)', 'chart(d3, width, schedule)').replace('["d3", "width"]','["d3", "width", "setTimeout"]');
  const a=analyseNotebook(text);
  expect(a.label).toBe("needs-unavailable");
  expect(a.flags).toContain("interactive");
  expect(scan('const setTimeout=()=>1; setTimeout(); '+svg).label).toBe("static-svg-candidate");
});
