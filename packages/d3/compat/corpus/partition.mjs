// Static analysis only. Notebook source is data: never evaluate it or load its imports.
// A candidate is eligible for a scoring attempt, not evidence of execution or correctness.
import { parse } from "acorn";
import { RUNNER_PROFILE } from "./runner-profile.mjs";
import { HELPER_POLICY, parseHelperSpecifier } from "./helper-stubs.mjs";

export const LABELS = Object.freeze(["no-chart", "needs-helper", "needs-unavailable", "unknown", "interactive", "canvas", "plot", "static-html-candidate", "static-svg-candidate"]);
export const FLAGS = Object.freeze(["plot", "inputs", "html", "svg", "canvas", "interactive", "resources"]);
const FUNCTION = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
const UNKNOWN = Object.freeze({ kind: "unknown" });
const DATA = Object.freeze({ kind: "data" });
const literal = value => ({ kind: "literal", value });
const prop = node => node?.type === "MemberExpression" ? (!node.computed ? node.property.name : node.property.type === "Literal" ? node.property.value : undefined) : undefined;
const str = node => node?.type === "Literal" && typeof node.value === "string" ? node.value : undefined;
const children = node => Object.values(node ?? {}).flatMap(v => Array.isArray(v) ? v.filter(n => n?.type) : v?.type ? [v] : []);
function walk(node, visit) { if (!node) return; visit(node); for (const child of children(node)) walk(child, visit); }
const alternatives = value => value?.kind === "union" ? value.values : [value ?? UNKNOWN];
function union(values) {
  const flat = [...new Set(values.flatMap(alternatives))];
  return flat.length === 1 ? flat[0] : flat.length ? { kind: "union", values: flat } : UNKNOWN;
}
const JS_GLOBALS = new Set(["Math", "Array", "Object", "Number", "String", "Boolean", "BigInt", "Symbol", "Date", "RegExp", "Map", "Set", "WeakMap", "WeakSet", "Promise", "JSON", "Error", "TypeError", "RangeError", "Intl", "ArrayBuffer", "DataView", "Uint8Array", "Uint8ClampedArray", "Uint16Array", "Uint32Array", "Int8Array", "Int16Array", "Int32Array", "Float32Array", "Float64Array", "parseInt", "parseFloat", "isNaN", "isFinite", "Infinity", "NaN", "undefined", "console", "decodeURIComponent", "encodeURIComponent"]);
const SCHEDULERS = new Set(["setTimeout", "setInterval", "requestAnimationFrame"]);
const D3_INTERACTIVE = new Set(["drag", "zoom", "brush", "brushX", "brushY", "transition", "timer", "timeout", "interval", "forceSimulation"]);
const SELECTION_KEEP = new Set(["attr", "style", "property", "classed", "text", "html", "datum", "data", "on", "call", "each", "order", "sort", "raise", "lower", "filter", "merge", "transition", "duration", "delay", "ease", "selection", "interrupt"]);
const DATA_METHODS = new Set(["map", "flatMap", "filter", "reduce", "reduceRight", "forEach", "find", "findIndex", "some", "every", "slice", "splice", "sort", "reverse", "concat", "flat", "push", "pop", "shift", "unshift", "join", "includes", "indexOf", "lastIndexOf", "at", "get", "set", "has", "add", "delete", "clear", "keys", "values", "entries", "split", "replace", "replaceAll", "match", "test", "trim", "startsWith", "endsWith", "toString", "toFixed", "toPrecision", "toLocaleString", "toLowerCase", "toUpperCase", "getTime", "getFullYear", "getUTCFullYear", "getMonth", "getUTCMonth", "getDate", "getUTCDate", "then", "catch", "finally"]);
const HTML_TAGS = new Set(["div", "span", "p", "table", "figure", "form", "input", "button", "select", "label", "section", "article", "a", "pre", "ul", "ol", "li"]);

class Scope {
  constructor(parent) { this.parent = parent; this.bindings = new Map(); this.functionRoot = parent?.functionRoot ?? this; }
  find(name) { return this.bindings.get(name) ?? this.parent?.find(name); }
  set(name, value) { this.bindings.set(name, { value }); }
}

/** Parse one compiled notebook and conservatively inspect only chart's dependency closure. */
export function analyseNotebook(moduleText, profile = RUNNER_PROFILE) {
  const flags = new Set(), uncertain = new Set(), blockers = [], evidence = [], returnTraces = [], imports = [];
  const closure = new Set(), externalNames = new Set(), activeCells = new Set(), cellValues = new Map();
  const activeFunctions = new Set();
  let context = { cell: "chart", path: ["chart"] }, graphComplete = true;
  const at = node => node?.loc?.start.line ?? 1;
  const record = (fields, node) => evidence.push({ ...fields, cell: context.cell, line: at(node), path: [...context.path] });
  const flag = (name, node) => { flags.add(name); record({ flag: name }, node); };
  const doubt = reason => uncertain.add(reason);
  const graphDoubt = reason => { graphComplete = false; doubt(reason); };
  const block = (kind, detail, node) => { blockers.push({ kind, ...detail }); record({ blocker: kind, ...detail }, node); };
  const stableUnique = list => [...new Map(list.map(x => [JSON.stringify(x), x])).values()].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const finish = label => ({ label, flags: [...flags].sort(), blockers: stableUnique(blockers), uncertain: [...uncertain].sort(), closure: [...closure].sort(), evidence: stableUnique(evidence), returnTraces: stableUnique(returnTraces), graphComplete, externalNames: [...externalNames].sort(), imports: stableUnique(imports) });
  let program;
  try { program = parse(moduleText, { ecmaVersion: "latest", sourceType: "module", allowHashBang: true, locations: true, preserveParens: true }); }
  catch { graphDoubt("parse-failure"); return finish("unknown"); }

  // Lexical declarations are lazy. Unreferenced module helpers and documentation do not contribute.
  function patternNames(pattern) {
    if (!pattern) return [];
    if (pattern.type === "Identifier") return [pattern.name];
    if (pattern.type === "RestElement") return patternNames(pattern.argument);
    if (pattern.type === "AssignmentPattern") return patternNames(pattern.left);
    return (pattern.type === "ObjectPattern" ? pattern.properties.map(p => p.value ?? p.argument) : pattern.elements ?? []).flatMap(patternNames);
  }
  function prepare(statements, scope) {
    for (const statement of statements) {
      const n = statement.type === "ExportDefaultDeclaration" || statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
      if (n?.type === "FunctionDeclaration") scope.set(n.id.name, { kind: "function", node: n, scope });
      if (n?.type === "VariableDeclaration") for (const d of n.declarations) {
        const target = n.kind === "var" ? scope.functionRoot : scope;
        const binding = { node: d, scope, target, busy: false, done: false };
        for (const name of patternNames(d.id)) target.bindings.set(name, { lazy: binding, name });
      }
      if (n?.type === "ClassDeclaration") scope.set(n.id.name, UNKNOWN);
    }
  }
  const lexical = new Scope();
  prepare(program.body, lexical);
  const exported = program.body.find(n => n.type === "ExportDefaultDeclaration")?.declaration;
  const definition = exported?.type === "Identifier" ? lexical.find(exported.name)?.value?.node : exported;
  if (!FUNCTION.has(definition?.type) || definition.body.type !== "BlockStatement") {
    graphDoubt("unresolved-registration"); return finish("unknown");
  }
  const registrationScope = new Scope(lexical);
  prepare(definition.body.body, registrationScope);
  const runtimeName = definition.params[0]?.name;
  const modules = new Map();
  for (const s of definition.body.body) if (s.type === "VariableDeclaration") for (const d of s.declarations) {
    if (d.id.type === "Identifier" && d.init?.type === "CallExpression" && prop(d.init.callee) === "module" && d.init.callee.object.name === runtimeName && d.init.arguments.length === 0) {
      modules.set(d.id.name, { definitions: new Map(), builtins: new Map() });
    }
  }
  const returnedModules = definition.body.body.filter(n => n.type === "ReturnStatement").map(n => n.argument?.name);
  const owner = returnedModules.length === 1 && modules.has(returnedModules[0]) ? returnedModules[0] : undefined;
  if (!owner) graphDoubt("unresolved-module");
  function resolveFunction(node, seen = new Set()) {
    if (node?.type === "ParenthesizedExpression") return resolveFunction(node.expression, seen);
    if (node?.type !== "Identifier") return node;
    if (seen.has(node.name)) return undefined;
    seen.add(node.name);
    const binding = registrationScope.find(node.name);
    return resolveFunction(binding?.value?.node ?? binding?.lazy?.node.init, seen);
  }
  function register(node) {
    if (node.type !== "CallExpression" || node.callee.type !== "MemberExpression") return false;
    const method = prop(node.callee);
    let object = node.callee.object;
    if (object.type === "CallExpression" && prop(object.callee) === "variable") object = object.callee.object;
    const target = modules.get(object.name);
    if (!target) return false;
    if (!["define", "builtin", "import"].includes(method)) { graphDoubt("unresolved-registration"); return true; }
    const args = [...node.arguments];
    if (method === "import") {
      const imported = str(args[0]), local = args.length === 3 ? str(args[1]) : imported;
      if (!imported || !local) { graphDoubt("unresolved-registration"); return true; }
      add(target.definitions, local, { node, directImport: true });
      return true;
    }
    const name = str(args[0]);
    if (name !== undefined) args.shift();
    if (method === "builtin") {
      if (name === undefined || args.length !== 1) graphDoubt("unresolved-registration");
      else add(target.builtins, name, { node, value: args[0], builtin: true });
      return true;
    }
    let deps = [];
    if (args[0]?.type === "ArrayExpression") {
      deps = args.shift().elements.map(str);
      if (deps.some(d => d === undefined)) { graphDoubt("unresolved-registration"); return true; }
    }
    if (args.length !== 1 || (name === undefined && node.arguments.length > 1 && node.arguments[0]?.type !== "ArrayExpression")) {
      graphDoubt("unresolved-registration"); return true;
    }
    const fn = resolveFunction(args[0]);
    const key = name ?? `anonymous:${node.start}`;
    add(target.definitions, key, { node, fn, deps, owner: object.name, name: key });
    return true;
  }
  function add(map, name, cell) {
    if (map.has(name)) graphDoubt("duplicate-definition");
    else map.set(name, cell);
  }
  for (const statement of definition.body.body) {
    if (statement.type === "ExpressionStatement") {
      if (!register(statement.expression)) graphDoubt("unresolved-registration");
    } else if (statement.type === "VariableDeclaration") {
      // A call hidden in an initializer may register a dynamic cell. It cannot prove absence.
      for (const d of statement.declarations) walk(d.init, n => {
        if (n.type === "Identifier" && modules.has(n.name)) graphDoubt("unresolved-registration");
      });
    } else if (!["ReturnStatement", "FunctionDeclaration", "EmptyStatement"].includes(statement.type)) graphDoubt("unresolved-registration");
  }
  const graph = modules.get(owner) ?? { definitions: new Map(), builtins: new Map() };
  if (graphComplete) record({ graph: "complete" }, definition);
  if (!graph.definitions.has("chart") && !graph.builtins.has("chart")) return finish(graphComplete ? "no-chart" : "unknown");

  function provider(name, node, external = true) {
    if (external) externalNames.add(name);
    const namedFlag = { Plot: "plot", Inputs: "inputs", html: "html", svg: "svg", FileAttachment: "resources", require: "resources", Generators: "interactive", invalidation: "interactive", visibility: "interactive" }[name];
    if (namedFlag) flag(namedFlag, node);
    if (!profile.providedNames.includes(name) && !profile.runtimeBuiltins.includes(name)) block("needs-unavailable", { provider: name }, node);
    return { kind: "provider", name };
  }
  function visitCell(name, node) {
    const cell = graph.definitions.get(name) ?? graph.builtins.get(name);
    if (!cell) return provider(name, node);
    if (activeCells.has(name)) { doubt("dependency-cycle"); return UNKNOWN; }
    if (cellValues.has(name)) return cellValues.get(name);
    closure.add(name);
    const saved = context;
    context = { cell: name, path: name === "chart" ? ["chart"] : [...saved.path, name] };
    activeCells.add(name);
    let value = UNKNOWN;
    if (cell.builtin) {
      if (name === "FileAttachment" && cell.value?.type === "CallExpression" && prop(cell.value.callee) === "fileAttachments" && cell.value.callee.object.name === runtimeName) value = provider(name, cell.node);
      else value = evaluate(cell.value, registrationScope);
    } else {
      const importNodes = [];
      walk(cell.fn, n => { if (n.type === "ImportExpression") importNodes.push(n); });
      const importCalls = [];
      walk(cell.fn, n => { if (n.type === "CallExpression" && prop(n.callee) === "import") importCalls.push(n); });
      if (importNodes.length && /^module [0-9]+$/.test(name) && cell.fn?.async && cell.deps.length === 0) {
        const source = importNodes.length === 1 ? str(importNodes[0].source) : undefined;
        const helper = parseHelperSpecifier(source);
        value = { kind: "import", source, helper: HELPER_POLICY.includes(helper) ? helper : undefined };
        if (!value.helper) doubt("unresolved-import");
      } else if (cell.directImport) doubt("unresolved-import");
      else if (importCalls.length) {
        const call = importCalls.length === 1 ? importCalls[0] : undefined;
        const variableIndex = cell.deps.indexOf("@variable");
        const sourceParam = call?.arguments.at(-1);
        const sourceIndex = cell.fn?.params.findIndex(p => p.type === "Identifier" && p.name === sourceParam?.name);
        const imported = call && str(call.arguments[0]);
        const local = call?.arguments.length === 3 ? str(call.arguments[1]) : name;
        if (!call || call.callee.object.name !== cell.fn.params[variableIndex]?.name || sourceIndex < 0 || !imported || local !== name) doubt("unresolved-import");
        const inputs = cell.deps.map(d => visitCell(d, cell.node));
        const source = inputs[sourceIndex];
        if (source?.kind === "import" && source.helper) {
          imports.push({ owner: cell.owner, local: name, imported, source: source.source, helper: source.helper });
          block("needs-helper", { helper: source.helper }, cell.node);
        } else doubt("unresolved-import");
      } else {
        const inputs = cell.deps.map(d => visitCell(d, cell.node));
        if (FUNCTION.has(cell.fn?.type)) value = callFunction({ kind: "function", node: cell.fn, scope: registrationScope }, inputs, true);
        else if (cell.fn) value = evaluate(cell.fn, registrationScope);
        else doubt("unresolved-cell-function");
      }
    }
    activeCells.delete(name);
    cellValues.set(name, value);
    context = saved;
    return value;
  }

  function bind(pattern, value, scope) {
    if (!pattern) return;
    if (pattern.type === "Identifier") scope.set(pattern.name, value);
    else if (pattern.type === "AssignmentPattern") bind(pattern.left, union([value, evaluate(pattern.right, scope)]), scope);
    else if (pattern.type === "ObjectPattern") for (const p of pattern.properties) {
      if (p.type === "RestElement") bind(p.argument, UNKNOWN, scope);
      else bind(p.value, member(value, p.computed ? str(p.key) : p.key.name ?? p.key.value, p), scope);
    }
    else if (pattern.type === "ArrayPattern") pattern.elements.forEach((p, i) => bind(p, value.kind === "array" ? value.items[i] ?? UNKNOWN : UNKNOWN, scope));
    else if (pattern.type === "RestElement") bind(pattern.argument, UNKNOWN, scope);
  }
  function identifier(node, scope) {
    const binding = scope.find(node.name);
    if (binding) {
      if (binding.lazy) {
        const lazy = binding.lazy;
        if (lazy.busy) { doubt("lexical-cycle"); return UNKNOWN; }
        if (!lazy.done) {
          lazy.busy = true;
          bind(lazy.node.id, evaluate(lazy.node.init, lazy.scope), lazy.target);
          lazy.busy = false; lazy.done = true;
        }
        return lazy.target.find(binding.name)?.value ?? UNKNOWN;
      }
      return binding.value;
    }
    if (JS_GLOBALS.has(node.name)) return { kind: "global", name: node.name };
    if (SCHEDULERS.has(node.name)) return { kind: "scheduler", name: node.name };
    // Lexical references do not silently become Observable inputs. Unknown ambient capability is unavailable.
    return provider(node.name, node, false);
  }
  function member(value, key, node) {
    if (value.kind === "union") return union(value.values.map(v => member(v, key, node)));
    if (key === undefined) {
      if (["provider", "selection", "element", "attachment"].includes(value.kind)) doubt("unresolved-access");
      return UNKNOWN;
    }
    if (value.kind === "object") return value.fields.get(key) ?? UNKNOWN;
    if (value.kind === "array" && Number.isInteger(+key)) return value.items[+key] ?? UNKNOWN;
    if (value.kind === "provider" && value.name === "d3" && D3_INTERACTIVE.has(key)) flag("interactive", node);
    if (value.kind === "provider" && value.name === "DOM" && key === "context2d") flag("canvas", node);
    if (value.kind === "attachment" && !profile.fileAttachmentMethods.includes(key)) block("needs-unavailable", { provider: "FileAttachment", operation: key }, node);
    if (value.kind === "element" && key === "canvas" && value.root.type === "canvas") return value;
    if (["provider", "selection", "element", "attachment", "global", "d3-api"].includes(value.kind)) return { kind: "member", object: value, key };
    return { kind: "member", object: value, key };
  }
  function visual(tag, selection, node) {
    if (typeof tag !== "string") { doubt("unresolved-construction"); return UNKNOWN; }
    const clean = tag.replace(/^svg:/, "");
    const type = clean === "canvas" ? "canvas" : clean === "svg" ? "svg" : HTML_TAGS.has(clean) || clean.startsWith("xhtml:") ? "html" : "fragment";
    flag(type === "fragment" ? "svg" : type, node);
    return { kind: selection ? "selection" : "element", root: { type, html: type === "html" }, rootElement: true };
  }
  function inspectCallback(value, args = []) {
    for (const v of alternatives(value)) if (v.kind === "function") callFunction(v, args, false);
  }
  function invoke(callee, args, node) {
    if (callee.kind === "union") return union(callee.values.map(c => invoke(c, args, node)));
    if (callee.kind === "function") { if (callee.node.generator) flag("interactive", node); return callFunction(callee, args, false); }
    if (callee.kind === "scheduler") { flag("interactive", node); args.forEach(v => inspectCallback(v)); return DATA; }
    if (callee.kind === "provider") {
      if (callee.name === "FileAttachment") {
        flag("resources", node);
        if (args[0]?.kind !== "literal" || typeof args[0].value !== "string") doubt("unresolved-resource");
        return { kind: "attachment" };
      }
      if (callee.name === "require") {
        flag("resources", node);
        const name = args[0]?.kind === "literal" ? args[0].value : undefined;
        if (typeof name !== "string") doubt("unresolved-resource");
        else if (!profile.requireAllowlist.includes(name)) block("needs-unavailable", { provider: "require", operation: name }, node);
        else return { kind: "provider", name: "d3" };
      }
      args.forEach(v => inspectCallback(v));
      return UNKNOWN;
    }
    if (callee.kind === "member") {
      const { object, key } = callee;
      if (object.kind === "provider") {
        if (object.name === "d3") {
          if (D3_INTERACTIVE.has(key)) flag("interactive", node);
          if (key === "create") return visual(args[0]?.value, true, node);
          if (key === "select" || key === "selectAll") {
            const selected = args[0];
            if (selected?.kind === "element") return { ...selected, kind: "selection" };
            return { kind: "d3-api" };
          }
          if (["csv", "tsv", "json", "text", "xml", "html", "image"].includes(key)) { flag("resources", node); doubt("unresolved-resource"); }
          args.forEach(v => inspectCallback(v));
          return { kind: "d3-api" };
        }
        if (object.name === "Plot") { flag("plot", node); return { kind: "plot" }; }
        if (object.name === "DOM" && ["context2d", "canvas"].includes(key)) return visual("canvas", false, node);
        if (object.name === "DOM" && key === "svg") return visual("svg", false, node);
        if (object.name === "document" && ["createElement", "createElementNS"].includes(key)) return visual(args.at(-1)?.value, false, node);
      }
      if (object.kind === "attachment") { args.forEach(v => inspectCallback(v)); return DATA; }
      if (["selection", "element", "d3-api"].includes(object.kind)) {
        if (key === "getContext") { flag("canvas", node); return { kind: "element", root: {type: "canvas", html: false}, rootElement: true }; }
        if (key === "on" && args.length > 1 && !(args[1].kind === "literal" && args[1].value === null)) flag("interactive", node);
        if (key === "transition") flag("interactive", node);
        if (key === "html" && args.length) { flag("html", node); if (object.root) object.root.html = true; }
        if (key === "node") return object.root ? { ...object, kind: "element" } : UNKNOWN;
        if (["append", "insert", "join"].includes(key) && object.root) {
          const tag = args[0]?.value;
          if (tag === "foreignObject" || (typeof tag === "string" && (HTML_TAGS.has(tag) || tag.startsWith("xhtml:")))) { flag("html", node); object.root.html = true; }
          if (args[0]?.kind === "function") {
            const inserted = alternatives(callFunction(args[0], [object], false));
            if (inserted.some(v => v.kind !== "element")) doubt("unresolved-construction");
            if (inserted.some(v => v.root?.html)) { flag("html", node); object.root.html = true; }
          } else if (typeof tag !== "string") doubt("unresolved-construction");
          args.slice(1).forEach(v => inspectCallback(v, [object]));
          return { ...object, rootElement: false };
        }
        if (key === "call") { if (args[0]) inspectCallback(args[0], [object, ...args.slice(1)]); }
        else args.forEach(v => inspectCallback(v));
        if (["attr", "style", "property", "classed", "on"].includes(key) && args.length < 2) return UNKNOWN;
        if (["text", "html", "datum"].includes(key) && args.length === 0) return UNKNOWN;
        if (SELECTION_KEEP.has(key)) return object;
        if (["select", "selectAll", "enter", "exit"].includes(key)) return { ...object, rootElement: false };
        return object.kind === "d3-api" ? object : UNKNOWN;
      }
      if (object.kind === "global" && object.name === "Object" && key === "assign") return args[0] ?? UNKNOWN;
      args.forEach(v => inspectCallback(v));
      if (object.kind !== "global" && !DATA_METHODS.has(key)) doubt("unresolved-call");
      return DATA_METHODS.has(key) ? DATA : UNKNOWN;
    }
    args.forEach(v => inspectCallback(v));
    if (!["global", "d3-api"].includes(callee.kind)) doubt("unresolved-call");
    return UNKNOWN;
  }
  function evaluate(node, scope) {
    if (!node) return literal(undefined);
    if (FUNCTION.has(node.type)) return { kind: "function", node, scope };
    switch (node.type) {
      case "ParenthesizedExpression": case "AwaitExpression": case "ChainExpression": return evaluate(node.expression ?? node.argument, scope);
      case "Identifier": return identifier(node, scope);
      case "Literal": return literal(node.value);
      case "ThisExpression": return UNKNOWN;
      case "MemberExpression": {
        const value = evaluate(node.object, scope);
        const key = node.computed ? evaluate(node.property, scope) : literal(node.property.name);
        return member(value, key.kind === "literal" ? key.value : undefined, node);
      }
      case "CallExpression": case "NewExpression": return invoke(evaluate(node.callee, scope), node.arguments.map(n => evaluate(n.type === "SpreadElement" ? n.argument : n, scope)), node);
      case "ObjectExpression": {
        const fields = new Map();
        for (const p of node.properties) {
          if (p.type === "SpreadElement") { evaluate(p.argument, scope); continue; }
          const key = p.computed ? evaluate(p.key, scope).value : p.key.name ?? p.key.value;
          fields.set(key, evaluate(p.value, scope));
        }
        return { kind: "object", fields };
      }
      case "ArrayExpression": return { kind: "array", items: node.elements.map(n => evaluate(n, scope)) };
      case "ConditionalExpression": evaluate(node.test, scope); return union([evaluate(node.consequent, scope), evaluate(node.alternate, scope)]);
      case "LogicalExpression": return union([evaluate(node.left, scope), evaluate(node.right, scope)]);
      case "SequenceExpression": { let result; for (const n of node.expressions) result = evaluate(n, scope); return result; }
      case "AssignmentExpression": {
        const value = evaluate(node.right, scope);
        if (node.left.type === "Identifier") {
          const b = scope.find(node.left.name);
          if (b) { const previous = identifier(node.left, scope); b.value = union([previous, value]); delete b.lazy; }
          else doubt("unresolved-assignment");
        } else if (node.left.type === "MemberExpression") {
          const object = evaluate(node.left.object, scope), key = prop(node.left);
          if (["innerHTML", "outerHTML"].includes(key) && object.root) { flag("html", node); object.root.html = true; }
          else if (object.kind === "object" && key !== undefined) object.fields.set(key, union([object.fields.get(key) ?? UNKNOWN, value]));
          else if (key === undefined && ["selection", "element", "provider"].includes(object.kind)) doubt("unresolved-access");
        }
        else bind(node.left, value, scope);
        return value;
      }
      case "TaggedTemplateExpression": {
        const tag = evaluate(node.tag, scope);
        node.quasi.expressions.forEach(n => evaluate(n, scope));
        if (tag.kind === "provider" && ["html", "svg"].includes(tag.name)) {
          flag(tag.name, node);
          if (tag.name === "html") return visual("div", false, node);
          const text = node.quasi.quasis.map(q => q.value.cooked ?? "").join("");
          if (/^\s*<svg(?:\s|>)/.test(text)) {
            const result = visual("svg", false, node);
            if (/<(?:foreignObject|(?:xhtml:)?div)(?:\s|>)/.test(text)) result.root.html = true;
            return result;
          }
          doubt("unresolved-construction");
        }
        return UNKNOWN;
      }
      case "TemplateLiteral": node.expressions.forEach(n => evaluate(n, scope)); return node.expressions.length ? DATA : literal(node.quasis[0].value.cooked);
      case "UnaryExpression": case "UpdateExpression": evaluate(node.argument, scope); return DATA;
      case "BinaryExpression": evaluate(node.left, scope); evaluate(node.right, scope); return DATA;
      case "YieldExpression": return evaluate(node.argument, scope);
      case "ImportExpression": doubt("unresolved-import"); return UNKNOWN;
      default: doubt("unsupported-expression"); return UNKNOWN;
    }
  }
  function callFunction(fn, args, cellResult) {
    if (activeFunctions.has(fn.node)) { doubt("lexical-cycle"); return UNKNOWN; }
    activeFunctions.add(fn.node);
    const scope = new Scope(fn.scope);
    scope.functionRoot = scope;
    function hoistVars(node) {
      if (FUNCTION.has(node.type)) return;
      if (node.type === "VariableDeclaration" && node.kind === "var") for (const d of node.declarations) for (const name of patternNames(d.id)) scope.set(name, UNKNOWN);
      for (const child of children(node)) hoistVars(child);
    }
    hoistVars(fn.node.body);
    if (fn.node.id) scope.set(fn.node.id.name, fn);
    fn.node.params.forEach((p, i) => bind(p, args[i] ?? UNKNOWN, scope));
    const returns = [], yields = [];
    if (fn.node.generator && cellResult) flag("interactive", fn.node);
    const addReturn = (value, node, target) => target.push({ value, node, cell: context.cell, path: [...context.path] });
    function statement(node, env) {
      if (!node) return false;
      switch (node.type) {
        case "BlockStatement": {
          const inner = new Scope(env); prepare(node.body, inner);
          // var has function scope, including when declared under a branch.
          let exits = false;
          for (const n of node.body) { const exit = statement(n, inner); exits ||= exit; }
          return exits;
        }
        case "ReturnStatement": addReturn(evaluate(node.argument, env), node, returns); return true;
        case "ExpressionStatement":
          if (node.expression.type === "YieldExpression") addReturn(evaluate(node.expression.argument, env), node, yields);
          else evaluate(node.expression, env);
          return false;
        case "VariableDeclaration":
          for (const d of node.declarations) {
            // Resolve the prepared binding once; destructuring shares its initializer.
            const name = patternNames(d.id)[0];
            if (name && env.find(name)?.lazy) identifier({ name }, env);
            else bind(d.id, evaluate(d.init, env), env);
          }
          return false;
        case "FunctionDeclaration": case "EmptyStatement": return false;
        case "IfStatement": {
          evaluate(node.test, env);
          const a = statement(node.consequent, env), b = statement(node.alternate, env);
          return a && b;
        }
        case "ForStatement": case "ForOfStatement": case "ForInStatement": case "WhileStatement": case "DoWhileStatement": {
          const loop = new Scope(env);
          const init = node.init ?? node.left;
          if (init?.type === "VariableDeclaration") { prepare([init], loop); statement(init, loop); } else if (init) evaluate(init, loop);
          if (node.right) evaluate(node.right, loop);
          if (node.test) evaluate(node.test, loop);
          statement(node.body, loop);
          if (node.update) evaluate(node.update, loop);
          return false;
        }
        case "ThrowStatement": evaluate(node.argument, env); doubt("possible-throw"); return true;
        case "TryStatement": {
          statement(node.block, env);
          if (node.handler) { const inner = new Scope(env); bind(node.handler.param, UNKNOWN, inner); statement(node.handler.body, inner); }
          if (node.finalizer) statement(node.finalizer, env);
          doubt("unresolved-control-flow"); return false;
        }
        case "SwitchStatement":
          evaluate(node.discriminant, env);
          for (const c of node.cases) { if (c.test) evaluate(c.test, env); for (const s of c.consequent) statement(s, env); }
          doubt("unresolved-control-flow"); return false;
        case "BreakStatement": case "ContinueStatement": return false;
        case "LabeledStatement": return statement(node.body, env);
        default: doubt("unsupported-statement"); return false;
      }
    }
    if (fn.node.body.type === "BlockStatement") {
      if (!statement(fn.node.body, scope) && !fn.node.generator) addReturn(literal(undefined), fn.node, returns);
    } else addReturn(evaluate(fn.node.body, scope), fn.node.body, returns);
    const outputs = fn.node.generator ? yields : returns;
    if (cellResult && context.cell === "chart") for (const output of outputs) {
      for (const value of alternatives(output.value)) returnTraces.push({ cell: output.cell, line: at(output.node), path: output.path, kind: outputKind(value) });
    }
    activeFunctions.delete(fn.node);
    return union(outputs.map(r => r.value));
  }
  function outputKind(value) {
    if (value.kind === "element" && value.rootElement) return value.root.html ? "html" : value.root.type;
    if (value.kind === "plot") return "plot";
    return "unknown";
  }
  const result = visitCell("chart", graph.definitions.get("chart")?.node);
  const outputs = alternatives(result).map(outputKind);
  if (outputs.includes("unknown") || outputs.includes("fragment") || (outputs.includes("canvas") && new Set(outputs).size > 1)) doubt("unresolved-output");
  if (!returnTraces.length) doubt("unresolved-output");
  const label = blockers.some(b => b.kind === "needs-helper") ? "needs-helper"
    : blockers.some(b => b.kind === "needs-unavailable") ? "needs-unavailable"
    : uncertain.size ? "unknown"
    : flags.has("interactive") ? "interactive"
    : flags.has("canvas") ? "canvas"
    : flags.has("plot") ? "plot"
    : outputs.every(k => k === "svg" || k === "html") && outputs.includes("html") ? "static-html-candidate"
    : outputs.every(k => k === "svg") && returnTraces.length ? "static-svg-candidate"
    : "unknown";
  return finish(label);
}
