import { describe, expect, it } from "vitest";
// @ts-expect-error standalone analysis script
import { analyseNotebook } from "./partition.mjs";
const svg = 'return d3.create("svg").node();';
const source = (body: string) => `function chart(d3) { ${body} ${svg} }
export default function define(runtime, observer) { const main=runtime.module(); main.define("chart",["d3"],chart); return main; }`;
const scan = (body: string) => analyseNotebook(source(body));

describe("partition review regressions", () => {
  it.each([
    'const o={get value(){setTimeout(()=>{},0);return 1;}};o.value;',
    'const o={get value(){setTimeout(()=>{},0);return 1;}};const clone={...o};',
    'const o={set value(x){setTimeout(()=>{},0);}};',
    'Object.defineProperty({},"value",{get(){setTimeout(()=>{},0);}});',
    'Object.defineProperties({},{value:{get(){setTimeout(()=>{},0);}}});',
    'Reflect.defineProperty({},"value",{get(){setTimeout(()=>{},0);}});',
    'const o={};o.__defineGetter__("value",()=>setTimeout(()=>{},0));',
    'class X{get value(){setTimeout(()=>{},0);}}',
    'class X{set value(x){setTimeout(()=>{},0);}}',
    'Object.assign({}, {get value(){setTimeout(()=>{},0);return 1;}});',
    'JSON.stringify({get value(){setTimeout(()=>{},0);return 1;}});',
  ])("accessor refuses implicit execution: %s", body => {
    const a=scan(body); expect(a.uncertain).toContain("accessor"); expect(a.label).toBe("unknown");
  });
  it("tagged templates scan local tags and refuse unresolved tags", () => {
    expect(scan('const tag=()=>setTimeout(()=>{},0);tag`x`;').flags).toContain("interactive");
    expect(scan('const tag=()=>1;tag`x`;').label).toBe("static-svg-candidate");
    expect(scan('const tag=JSON.parse("{}").tag;tag`x`;').uncertain).toContain("unresolved-call");
    expect(scan('String.raw`x`;').label).toBe("static-svg-candidate");
  });
  it.each(["hierarchy", "create", "select", "selectAll", "range", "groups", "sort"])("provider scans every function argument: %s", method => {
    expect(scan(`d3.${method}({},()=>{setTimeout(()=>{},0);return null;});`).flags).toContain("interactive");
    expect(scan(`d3.${method}({},()=>d3.create("canvas"));`).flags).toContain("canvas");
  });
  it.each([
    'const s=d3.create("svg");Object.assign(s,{attr:()=>setTimeout(()=>{},0)});s.attr("width",1);',
    'const s=d3.create("svg");Object.setPrototypeOf(s,{attr:()=>setTimeout(()=>{},0)});s.attr("width",1);',
    'const s=d3.create("svg");s.attr=()=>setTimeout(()=>{},0);s.attr("width",1);',
    'const s=d3.create("svg");s.attr=1;',
    'const s=d3.create("svg");s.node().getContext=()=>setTimeout(()=>{},0);',
    'const o={run(){}};o.run=()=>setTimeout(()=>{},0);o.run();',
    'function X(){} X.prototype.run=()=>setTimeout(()=>{},0);',
  ])("mutation drops assumed behaviour: %s", body => {
    const a=scan(body);expect(a.uncertain).toContain("unresolved-mutation");expect(a.label).toBe("unknown");
  });
  it("mutation cannot retain a return trace from an overwritten node method", () => {
    const a=analyseNotebook(source('const s=d3.create("svg");Object.assign(s,{node:()=>1});return s.node();').replace(svg, ""));
    expect(a.returnTraces.some((t: {kind: string})=>t.kind==="unknown")).toBe(true);
    expect(a.label).toBe("unknown");
  });
  it.each([
    'String({toString(){setTimeout(()=>{},0);return "x";}});',
    '[1].join({toString(){setTimeout(()=>{},0);return "-";}});',
    '`${{valueOf(){setTimeout(()=>{},0);return 1;}}}`;',
    'JSON.stringify({toJSON(){setTimeout(()=>{},0);return 1;}});',
    'const o={[Symbol.toPrimitive](){setTimeout(()=>{},0);return 1;}};',
    'class X{toString(){setTimeout(()=>{},0);}}',
    'class X{[Symbol.toPrimitive](){setTimeout(()=>{},0);}}',
  ])("coercion hooks refuse implicit execution: %s", body => {
    const a=scan(body);expect(a.uncertain).toContain("coercion-hook");expect(a.label).toBe("unknown");
  });
  it.each([
    'class X{static value=setTimeout(()=>{},0);}',
    'class X{static{setTimeout(()=>{},0);}}',
    'class X{[setTimeout(()=>{},0)](){}}',
    'class X{run=()=>setTimeout(()=>{},0)}new X().run();',
    'const X=class{static value=setTimeout(()=>{},0);};',
  ])("class initialisation fails closed: %s", body => {
    expect(scan(body).label).toBe("unknown");expect(scan(body).uncertain).toContain("unmodelled-class");
  });
  it.each(['()=> (function*(){yield 1;})()', 'function*(){yield 1;}', 'async function*(){yield 1;}'])("generator dependency recomputes chart: %s", fn => {
    const text=`function chart(d3,value){value;${svg}} export default function define(runtime){const main=runtime.module();main.define("chart",["d3","value"],chart);main.define("value",[],${fn});return main;}`;
    const a=analyseNotebook(text);expect(a.label).toBe("interactive");expect(a.flags).toContain("interactive");
    expect(a.closure).toEqual(["chart","value"]);
  });
  it.each([
    'main.define("data",[],(()=>{main.define("chart",["d3"],d3=>d3.create("svg").node());return()=>1;})());',
    'main.variable((()=>{main.define("chart",[],()=>1);return observer("data");})()).define("data",[],()=>1);',
    'main.variable(observer((()=>{main.define("chart",[],()=>1);return "data";})())).define("data",[],()=>1);',
    'main.define(...["chart",[],()=>1]);',
    'main.define("cha"+"rt",[],()=>1);',
    'main.variable(observer(...["data"])).define("data",[],()=>1);',
  ])("hidden registration cannot prove no chart: %s", registration => {
    const a=analyseNotebook(`export default function define(runtime,observer){const main=runtime.module();${registration}return main;}`);
    expect(a.label).toBe("unknown");expect(a.graphComplete).toBe(false);expect(a.uncertain).toContain("unresolved-registration");
  });
  it("remaining reviewer attacks fail closed or retain their effect", () => {
    for(const body of [
      'const {f=()=>setTimeout(()=>{},0)}={};f();',
      'const p=new Proxy({}, {get(){setTimeout(()=>{},0);return 1;}});p.value;',
      'Reflect.apply(()=>setTimeout(()=>{},0),null,[]);',
    ]) expect(scan(body).label).not.toBe("static-svg-candidate");
    expect(scan('d3.create("svg").node().getContext;').label).toBe("static-svg-candidate");
    expect(scan('d3.create("svg").node().getContext("2d");').flags).toContain("canvas");
  });
});

// The review's remaining graph and scope controls. Source stays synthetic and self-contained.
describe("partition review graph and scope controls", () => {
  it.each([
    'main.variable((main.define("chart",["d3"],d3=>d3.create("svg").node()),observer())).define("data",[],()=>1);',
    'const child=runtime.module(other);main.import("chart",child);',
    'const child=runtime.module((runtime,observer)=>{main.define("chart",[],()=>1);return runtime.module();});',
    'main.variable(observer.call(null,"chart")).define("chart",["d3"],d3=>d3.create("svg").node());',
    'main.redefine("chart",[],()=>1);',
  ])("unmodelled registration refuses completeness: %s", registration => {
    const a=analyseNotebook(`export default function define(runtime,observer){const main=runtime.module();${registration}return main;}`);
    expect(a.label).toBe("unknown");
    expect(a.uncertain.length).toBeGreaterThan(0);
  });
  it.each([
    ['d3,Inputs', '["d3"]', svg, 'static-svg-candidate'],
    ['d3,Inputs', '["d3"]', 'Inputs();'+svg, 'unknown'],
    ['d3', '["d3","Inputs"]', svg, 'needs-unavailable'],
    ['Plot', '["d3"]', 'return Plot.create("svg").node();', 'static-svg-candidate'],
    ['d3', '["Plot"]', 'return d3.plot();', 'needs-unavailable'],
  ])("scope uses dependency positions: %s %s", (params, deps, body, label) => {
    const a=analyseNotebook(`function chart(${params}){${body}} export default function define(runtime,observer){const main=runtime.module();main.define("chart",${deps},chart);return main;}`);
    expect(a.label).toBe(label);
  });
});
