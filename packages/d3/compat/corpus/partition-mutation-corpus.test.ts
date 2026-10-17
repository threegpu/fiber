import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "acorn";
import { expect, it } from "vitest";
// @ts-expect-error standalone analyser
import { readCorpusAnalyses } from "./partition.mjs";
const here=dirname(fileURLToPath(import.meta.url));
it("real corpus metadata assignments retain identity without treating stored methods as calls",()=>{
  const manifest=JSON.parse(readFileSync(join(here,"manifest.json"),"utf8"));
  const analyses=readCorpusAnalyses(manifest,here);
  const withAssign=new Set<string>();let scalesReturns=0;
  const walk=(node:any,visit:(node:any)=>void)=>{
    if(!node?.type)return;visit(node);
    for(const value of Object.values(node)){
      if(Array.isArray(value))value.forEach(child=>walk(child,visit));
      else if(value&&typeof value==="object"&&"type" in value)walk(value,visit);
    }
  };
  for(const notebook of manifest.notebooks){
    const text=readFileSync(join(here,"notebooks",notebook.name.replace(/^@/,"").replaceAll("/","__"),"module.js"),"utf8");
    const ast=parse(text,{ecmaVersion:"latest",sourceType:"module",locations:true});
    const assignLines=new Set<number>();
    walk(ast,node=>{
      const call=node.type==="ReturnStatement"?node.argument:node;
      if(call?.type!=="CallExpression"||call.callee.object?.name!=="Object"||call.callee.property?.name!=="assign")return;
      withAssign.add(notebook.name);assignLines.add(call.loc.start.line);
      if(node.type==="ReturnStatement"&&call.arguments[0]?.callee?.property?.name==="node"&&call.arguments[1]?.properties?.some((p:any)=>p.key.name==="scales")){
        scalesReturns++;
        expect(analyses[notebook.name].returnTraces,notebook.name).toContainEqual(expect.objectContaining({line:node.loc.start.line,kind:"svg"}));
      }
    });
    expect(analyses[notebook.name].uncertaintyEvidence.filter((e:any)=>e.reason==="unresolved-mutation"&&e.construct==="CallExpression"&&assignLines.has(e.line)),notebook.name).toEqual([]);
  }
  expect(withAssign.size).toBe(32);
  expect(scalesReturns).toBe(21);
});
