import { expect, it } from "vitest";
// @ts-expect-error standalone analyser
import { analyseNotebook } from "./partition.mjs";
const source=(body:string)=>`function chart(d3,width){${body}} export default function define(runtime){const main=runtime.module();main.define("chart",["d3","width"],chart);return main;}`;
const scan=(body:string)=>analyseNotebook(source(body));
const candidate=(body:string)=>{
  const a=scan(body);expect(a.label).toBe("static-svg-candidate");expect(a.uncertain).toEqual([]);
  expect(a.returnTraces.length).toBeGreaterThan(0);expect(a.returnTraces.every((r:{kind:string})=>r.kind==="svg")).toBe(true);
};
it("metadata assignment preserves the SVG identity",()=>{
  candidate('const s=d3.create("svg"),color=d3.scaleOrdinal();return Object.assign(s.node(),{scales:{color}});');
  candidate('const s=d3.create("svg"),meta={scales:{color:d3.scaleOrdinal()}};return Object.assign(s.node(),meta);');
});
it.each(['attr','getContext','node','appendChild','setAttribute','addEventListener','dispatchEvent','zoom','create','join'])("modelled member collision is uncertain: %s",key=>{
  const a=scan(`const s=d3.create("svg");Object.assign(s,{${key}:()=>setTimeout(()=>{},0)});return s.node();`);
  expect(a.uncertain).toContain("unresolved-mutation");expect(a.label).toBe("unknown");
});
it("node getContext collision and reviewer selection attack remain uncertain",()=>{
  expect(scan('const s=d3.create("svg");return Object.assign(s.node(),{getContext(){setTimeout(()=>{},0);}});').uncertain).toContain("unresolved-mutation");
  expect(scan('const s=d3.create("svg");Object.assign(s,{attr:()=>setTimeout(()=>{},0)});s.attr("width",1);return d3.create("svg").node();').label).toBe("unknown");
});
it.each(['{...JSON.parse("{}")}', 'JSON.parse("{}")', '{[width]:()=>setTimeout(()=>{},0)}'])("unknown assigned keys fail closed: %s",value=>{
  const a=scan(`const s=d3.create("svg");return Object.assign(s.node(),${value});`);
  expect(a.uncertain).toContain("unresolved-mutation");expect(a.label).toBe("unknown");
});
it("stored update methods are unobserved until called",()=>{
  candidate('const s=d3.create("svg"),x=d3.scaleLinear(),rect=s.append("rect");return Object.assign(s.node(),{update(order){x.domain(order);rect.transition().attr("x",1);}});');
  expect(scan('const s=d3.create("svg");const node=Object.assign(s.node(),{update(){setTimeout(()=>{},0);}});node.update();return node;').flags).toContain("interactive");
});
it("property assignment distinguishes new metadata from modelled members",()=>{
  candidate('const s=d3.create("svg"),node=s.node();const f=()=>setTimeout(()=>{},0);node.legend=f;return node;');
  const a=scan('const s=d3.create("svg"),node=s.node();const f=()=>setTimeout(()=>{},0);node.attr=f;return node;');
  expect(a.uncertain).toContain("unresolved-mutation");expect(a.label).toBe("unknown");
  expect(scan('const s=d3.create("svg");s.node().legend=()=>setTimeout(()=>{},0);s.node().legend();return s.node();').flags).toContain("interactive");
});
it("new provider members retain their actual callable behaviour",()=>{
  candidate('d3.legend=()=>setTimeout(()=>{},0);return d3.create("svg").node();');
  expect(scan('d3.legend=()=>setTimeout(()=>{},0);d3.legend();return d3.create("svg").node();').flags).toContain("interactive");
});
it("accessors, prototype changes and coercion hooks stay closed",()=>{
  expect(scan('const s=d3.create("svg");return Object.assign(s.node(),{get legend(){return 1;}});').uncertain).toContain("accessor");
  expect(scan('const s=d3.create("svg");Object.setPrototypeOf(s,{});return s.node();').uncertain).toContain("unresolved-mutation");
  expect(scan('const s=d3.create("svg");return Object.assign(s.node(),{toString(){return "x";}});').uncertain).toContain("coercion-hook");
});
it("data writes retain their existing boundary while assign metadata keeps identity",()=>{
  candidate('const grid=new Float64Array(4);grid[width]=1;grid.x=1;return d3.create("svg").node();');
  candidate('const data=Object.assign([1,2],{names:["a","b"]});data.map(x=>x+1);return d3.create("svg").node();');
});
it("data-only method names do not collide on traced DOM metadata",()=>{
  candidate('const node=d3.create("svg").node();return Object.assign(node,{from:1,length:1,toFixed:()=>1});');
});
it("conditional replacement of added methods retains both behaviours",()=>{
  const a=scan('const node=d3.create("svg").node();node.legend=()=>setTimeout(()=>{},0);if(width)Object.assign(node,{legend:()=>1});node.legend();return node;');
  expect(a.flags).toContain("interactive");expect(a.label).toBe("interactive");
});
