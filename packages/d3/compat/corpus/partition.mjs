// Static analysis only. Notebook source is data: never evaluate it or load its imports.
// Scope: the first observed chart result and its dependency closure; merely stored update methods are unobserved.
// A candidate is eligible for a scoring attempt, not evidence of execution or correctness.
import { parse, version as acornVersion } from "acorn";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { RUNNER_PROFILE, fingerprintProfile } from "./runner-profile.mjs";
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
const JS_GLOBALS = new Set(["Math", "Array", "Object", "Number", "String", "Boolean", "BigInt", "Symbol", "Date", "RegExp", "Map", "Set", "WeakMap", "WeakSet", "Promise", "JSON", "Reflect", "Error", "TypeError", "RangeError", "Intl", "ArrayBuffer", "DataView", "Uint8Array", "Uint8ClampedArray", "Uint16Array", "Uint32Array", "Int8Array", "Int16Array", "Int32Array", "Float32Array", "Float64Array", "parseInt", "parseFloat", "isNaN", "isFinite", "Infinity", "NaN", "undefined", "console", "decodeURIComponent", "encodeURIComponent"]);
const SCHEDULERS = new Set(["setTimeout", "setInterval", "requestAnimationFrame"]);
const D3_INTERACTIVE = new Set(["drag", "zoom", "brush", "brushX", "brushY", "transition", "timer", "timeout", "interval", "forceSimulation"]);
const SELECTION_KEEP = new Set(["attr", "style", "property", "classed", "text", "html", "datum", "data", "on", "call", "each", "order", "sort", "raise", "lower", "filter", "merge", "transition", "duration", "delay", "ease", "selection", "interrupt", "remove", "dispatch", "attrTween", "styleTween", "textTween", "tween"]);
const DATA_METHODS = new Set(["map", "flatMap", "filter", "reduce", "reduceRight", "forEach", "find", "findIndex", "some", "every", "slice", "splice", "sort", "reverse", "concat", "flat", "fill", "push", "pop", "shift", "unshift", "join", "includes", "indexOf", "lastIndexOf", "at", "get", "set", "has", "add", "delete", "clear", "keys", "values", "entries", "split", "substring", "substr", "charAt", "charCodeAt", "replace", "replaceAll", "match", "test", "trim", "padStart", "padEnd", "startsWith", "endsWith", "toString", "toFixed", "toPrecision", "toLocaleString", "toLowerCase", "toUpperCase", "getTime", "getFullYear", "getUTCFullYear", "getMonth", "getUTCMonth", "getDate", "getUTCDate", "getDay", "getUTCDay", "getHours", "getUTCHours", "getMinutes", "getUTCMinutes", "getSeconds", "getUTCSeconds", "getMilliseconds", "getUTCMilliseconds", "toISOString", "toUTCString", "then", "catch", "finally"]);
const HTML_TAGS = new Set(["div", "span", "p", "table", "figure", "form", "input", "button", "select", "label", "section", "article", "a", "pre", "ul", "ol", "li"]);

// Member checks and mutation collisions share these tables. Added metadata is stored separately.
const TRACED_MEMBER = Object.freeze({
  call: "call",
  canvas: "canvas",
  clone: "clone",
  context: "context",
  context2d: "context2d",
  create: "create",
  data: "data",
  datum: "datum",
  end: "end",
  getContext: "getContext",
  hierarchy: "hierarchy",
  html: "html",
  join: "join",
  map: "map",
  node: "node",
  on: "on",
  prototype: "prototype",
  range: "range",
  select: "select",
  selectAll: "selectAll",
  svg: "svg",
  then: "then",
  transform: "transform",
  transition: "transition",
});
const VALUE_MEMBER = Object.freeze({
  concat: "concat",
  fill: "fill",
  flatMap: "flatMap",
  from: "from",
  length: "length",
  of: "of",
  parse: "parse",
  raw: "raw",
  toPrimitive: "toPrimitive",
});
const MEMBER = {...TRACED_MEMBER, ...VALUE_MEMBER};
const TRACED_MEMBER_GROUPS = Object.freeze({
  eventControl: ["preventDefault", "stopPropagation", "stopImmediatePropagation"],
  accessors: ["__defineGetter__", "__defineSetter__"],
  resources: ["csv", "tsv", "json", "text", "xml", "html", "image"],
  d3Order: ["shuffle", "sort", "filter", "reverse"],
  d3Groups: ["groups", "group", "rollups", "rollup"],
  canvas: ["context2d", "canvas"],
  constructors: ["createElement", "createElementNS"],
  scroll: ["scrollBy", "scrollTo"],
  elementRead: ["getAttribute", "getAttributeNS", "hasAttribute", "getBBox", "getBoundingClientRect"],
  insert: ["append", "insert", "join"],
  selectionRead: ["empty", "size", "nodes"],
  tweens: ["tween", "attrTween", "styleTween", "textTween"],
  selectionGetters: ["attr", "style", "property", "classed", "on"],
  contentGetters: ["text", "html", "datum"],
  subselection: ["select", "selectAll", "enter", "exit"],
  htmlProperties: ["innerHTML", "outerHTML"],
  coercion: ["toString", "valueOf", "toJSON"],
  unsupportedDOM: ["appendChild", "setAttribute", "addEventListener", "dispatchEvent"],
  prototype: ["prototype", "__proto__"],
});
const VALUE_MEMBER_GROUPS = Object.freeze({
  propertyDefinitions: ["defineProperty", "defineProperties"],
  objectMutation: ["assign", "setPrototypeOf"],
  intl: ["format", "formatToParts", "formatRange", "formatRangeToParts", "resolvedOptions", "compare"],
  dataOrder: ["reverse", "filter", "slice", "sort"],
  dataElement: ["at", "pop", "shift"],
});
const MEMBER_GROUPS = {...TRACED_MEMBER_GROUPS, ...VALUE_MEMBER_GROUPS};
const MODELLED_MEMBERS = new Set([...SELECTION_KEEP, ...D3_INTERACTIVE,
  ...Object.values(TRACED_MEMBER), ...Object.values(TRACED_MEMBER_GROUPS).flat()]);
const VALUE_MEMBERS = new Set([...DATA_METHODS, ...Object.values(VALUE_MEMBER),
  ...Object.values(VALUE_MEMBER_GROUPS).flat(), ...MEMBER_GROUPS.coercion, ...MEMBER_GROUPS.prototype]);

class Scope {
  constructor(parent) { this.parent = parent; this.bindings = new Map(); this.functionRoot = parent?.functionRoot ?? this; this.thisValue = parent?.thisValue ?? UNKNOWN; }
  find(name) { return this.bindings.get(name) ?? this.parent?.find(name); }
  set(name, value) { this.bindings.set(name, { value }); }
}

/** Parse one compiled notebook and conservatively inspect only chart's dependency closure. */
export function analyseNotebook(moduleText, profile = RUNNER_PROFILE) {
  const flags = new Set(), uncertain = new Set(), blockers = [], evidence = [], returnTraces = [], imports = [];
  const closure = new Set(), externalNames = new Set(), activeCells = new Set(), cellValues = new Map();
  const activeFunctions = new Set();
  const deferredSeen = new Set(), pendingCallbacks = [], chartReturns = [];
  const rootIds = new WeakMap(); let nextRootId = 0;
  const uncertaintyEvidence = [];
  let context = { cell: "chart", path: ["chart"] }, graphComplete = true;
  const at = node => node?.loc?.start.line ?? 1;
  const record = (fields, node) => evidence.push({ ...fields, cell: context.cell, line: at(node), path: [...context.path] });
  const flag = (name, node) => { flags.add(name); record({ flag: name }, node); };
  const doubt = (reason, node) => { uncertain.add(reason); uncertaintyEvidence.push({reason, cell: context.cell, line: at(node), path: [...context.path], column: node?.loc?.start.column ?? 0, construct: node?.type ?? "graph"}); };
  const graphDoubt = reason => { graphComplete = false; doubt(reason); };
  const block = (kind, detail, node) => { blockers.push({ kind, ...detail }); record({ blocker: kind, ...detail }, node); };
  const stableUnique = list => [...new Map(list.map(x => [JSON.stringify(x), x])).values()].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const finish = label => ({ label, flags: [...flags].sort(), blockers: stableUnique(blockers), uncertain: [...uncertain].sort(), closure: [...closure].sort(), evidence: stableUnique(evidence), returnTraces: stableUnique(returnTraces), graphComplete, externalNames: [...externalNames].sort(), imports: stableUnique(imports), uncertaintyEvidence: stableUnique(uncertaintyEvidence) });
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
      if (n?.type === "ClassDeclaration") scope.set(n.id.name, {kind: "unmodelled-class", node: n});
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
  function registrationValue(node, seen = new Set()) {
    if (node?.type === "ParenthesizedExpression") return registrationValue(node.expression, seen);
    if (node?.type !== "Identifier") return node;
    if (seen.has(node.name)) return undefined;
    seen.add(node.name);
    const binding = registrationScope.find(node.name);
    return registrationValue(binding?.value?.node ?? binding?.lazy?.node.init, seen);
  }
  function validObserver(variable) {
    if (variable.arguments.length > 1) return false;
    const observer = variable.arguments[0];
    if (!observer) return true;
    if (observer.type !== "CallExpression" || observer.callee.name !== definition.params[1]?.name || observer.arguments.length > 1) return false;
    return observer.arguments.every(arg => str(registrationValue(arg)) !== undefined);
  }
  function register(node) {
    if (node.type !== "CallExpression" || node.callee.type !== "MemberExpression") return false;
    const method = prop(node.callee);
    let object = node.callee.object;
    if (object.type === "CallExpression" && prop(object.callee) === "variable") {
      if (!validObserver(object)) graphDoubt("unresolved-registration");
      object = object.callee.object;
    }
    const target = modules.get(object.name);
    if (!target) return false;
    if (!["define", "builtin", "import"].includes(method)) { graphDoubt("unresolved-registration"); return true; }
    const args = node.arguments.map(arg => registrationValue(arg));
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
    if (!FUNCTION.has(fn?.type) && fn?.type !== "Literal") graphDoubt("unresolved-registration");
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
    if (SCHEDULERS.has(name)) flag("interactive", node);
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
    // Observable consumes a generator result at every cell boundary, including dependencies.
    value = union(alternatives(value).flatMap(v => {
      if (v.kind !== "iterator") return [v];
      flag("interactive", cell.node); return v.items;
    }));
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
    else if (pattern.type === "ArrayPattern") pattern.elements.forEach((p, i) => bind(p, value.kind === "array" ? value.items[i] ?? UNKNOWN : elementOf(value), scope));
    else if (pattern.type === "RestElement") bind(pattern.argument, UNKNOWN, scope);
  }
  function identifier(node, scope) {
    const binding = scope.find(node.name);
    if (binding) {
      if (binding.lazy) {
        const lazy = binding.lazy;
        if (lazy.busy) { doubt("lexical-initializer-cycle", lazy.node); return UNKNOWN; }
        if (!lazy.done) {
          lazy.busy = true;
          bind(lazy.node.id, evaluate(lazy.node.init, lazy.scope), lazy.target);
          lazy.busy = false; lazy.done = true;
        }
        return lazy.target.find(binding.name)?.value ?? UNKNOWN;
      }
      if (binding.value?.kind === "unmodelled-class") return refuseClass(binding.value.node, scope);
      return binding.value;
    }
    if (JS_GLOBALS.has(node.name)) return { kind: "global", name: node.name };
    if (SCHEDULERS.has(node.name)) return { kind: "scheduler", name: node.name };
    // Lexical references do not silently become Observable inputs. Unknown ambient capability is unavailable.
    return provider(node.name, node, false);
  }
  function member(value, key, node) {
    if (value.invalidated || value.root?.invalidated) return UNKNOWN;
    if (value.kind === "union") return union(value.values.map(v => member(v, key, node)));
    if (key === undefined && value.kind === "array") return union(value.items);
    if (key === undefined && ["data", "builtin"].includes(value.kind)) return DATA;
    if (key === undefined) {
      if (["provider", "selection", "element", "attachment", "global"].includes(value.kind)) doubt("unresolved-access", node);
      return UNKNOWN;
    }
    if (value.kind === "event") {
      if (key === MEMBER.transform) return {kind: "d3-api"};
      if (MEMBER_GROUPS.eventControl.includes(key)) return {kind: "member", object: value, key};
      return DATA;
    }
    if (MEMBER_GROUPS.accessors.includes(key)) return {kind: "member", object: value, key};
    const assigned = value.kind === "element" ? value.root?.assigned : value.assigned;
    if (assigned?.has(key)) return assigned.get(key);
    if (value.kind === "object") return value.fields.get(key) ?? UNKNOWN;
    if (value.kind === "data" && !DATA_METHODS.has(key)) return DATA;
    if (value.kind === "array" && key === MEMBER.length) return DATA;
    if (value.kind === "array" && Number.isInteger(+key)) return value.items[+key] ?? UNKNOWN;
    if (value.kind === "provider" && value.name === "d3" && D3_INTERACTIVE.has(key)) flag("interactive", node);
    if (value.kind === "provider" && value.name === "DOM" && key === MEMBER.context2d) flag("canvas", node);
    if (value.kind === "attachment" && !profile.fileAttachmentMethods.includes(key)) block("needs-unavailable", { provider: "FileAttachment", operation: key }, node);
    if (value.kind === "element" && key === MEMBER.canvas && value.root.type === "canvas") return value;
    if (value.kind === "member" && d3Member(value)) return {kind: "d3-api"};
    if (value.kind === "member" && builtinMember(value)) return {kind: "member", object: {kind: "builtin"}, key};
    if (["provider", "selection", "element", "attachment", "global", "d3-api"].includes(value.kind)) return { kind: "member", object: value, key };
    return { kind: "member", object: value, key };
  }
  function visual(tag, selection, node) {
    if (typeof tag !== "string") { doubt("unresolved-construction", node); return UNKNOWN; }
    const clean = tag.replace(/^svg:/, "");
    const type = clean === "canvas" ? "canvas" : clean === "svg" ? "svg" : HTML_TAGS.has(clean) || clean.startsWith("xhtml:") ? "html" : "fragment";
    flag(type === "fragment" ? "svg" : type, node);
    return { kind: selection ? "selection" : "element", root: { type, html: type === "html" }, rootElement: true };
  }
  function d3Member(value) {
    return value?.kind === "member" && ((value.object.kind === "provider" && value.object.name === "d3") || value.object.kind === "d3-api" || d3Member(value.object));
  }
  function builtinMember(value) {
    return value?.kind === "member" && (["global", "builtin"].includes(value.object.kind) || builtinMember(value.object));
  }
  function elementOf(value) {
    if (value.kind === "union") return union(value.values.map(elementOf));
    if (["array", "iterator"].includes(value.kind)) return union(value.items);
    if (d3Member(value)) return {kind: "d3-api"};
    return ["data", "d3-api", "builtin"].includes(value.kind) ? value : UNKNOWN;
  }
  // Ordinary values can contain functions. An unmodelled data transform must not launder those
  // functions into a trusted D3/builtin result whose later invocation escapes capability scanning.
  function containsCallable(value, seen = new Set()) {
    if (seen.has(value)) return false;
    seen.add(value);
    if (["function", "scheduler"].includes(value.kind)) return true;
    if (value.kind === "array") return value.items.some(v => containsCallable(v, seen));
    if (value.kind === "object") return [...value.fields.values()].some(v => containsCallable(v, seen));
    if (value.kind === "union") return value.values.some(v => containsCallable(v, seen));
    return false;
  }
  function inspectCallableData(value, seen = new Set()) {
    if (seen.has(value)) return;
    seen.add(value);
    inspectCallback(value);
    if (value.kind === "array") value.items.forEach(v => inspectCallableData(v, seen));
    if (value.kind === "object") for (const v of value.fields.values()) inspectCallableData(v, seen);
    if (value.kind === "union") value.values.forEach(v => inspectCallableData(v, seen));
  }
  function checkCallableData(args, node) {
    if (args.some(v => ["array", "object"].includes(v.kind) && containsCallable(v))) doubt("unresolved-callable-data", node);
  }
  function inspectCallback(value, args = [], thisValue = UNKNOWN) {
    const results = [];
    for (const v of alternatives(value)) {
      if (v.kind === "function") results.push(callFunction(v, args, false, thisValue));
    }
    return results.length ? union(results) : UNKNOWN;
  }
  // Deferred handlers are scanned after initializers settle. The key includes abstract argument shapes,
  // so revisiting one callback with a different callable datum does not hide that datum's effects.
  function shape(value, seen = new Set()) {
    if (seen.has(value)) return "cycle";
    seen.add(value);
    if (value.kind === "function") return `function:${value.node.start}`;
    if (value.kind === "object") return [...value.fields].map(([key, v]) => [key, shape(v, new Set(seen))]);
    if (value.kind === "array") return value.items.map(v => shape(v, new Set(seen)));
    if (value.kind === "union") return value.values.map(v => shape(v, new Set(seen)));
    if (value.root) { if (!rootIds.has(value.root)) rootIds.set(value.root, nextRootId++); return [value.kind, rootIds.get(value.root), value.root.type, shape(value.datum ?? UNKNOWN, seen)]; }
    return [value.kind, value.name ?? ""];
  }
  function deferCallback(value, args = [], thisValue = UNKNOWN) {
    for (const fn of alternatives(value)) if (fn.kind === "function") {
      const key = JSON.stringify([fn.node.start, args.map(v => shape(v)), shape(thisValue)]);
      if (!deferredSeen.has(key)) { deferredSeen.add(key); pendingCallbacks.push({fn, args, thisValue, context}); }
    }
  }
  function invoke(callee, args, node, thisValue = UNKNOWN) {
    if (callee.kind === "union") return union(callee.values.map(c => invoke(c, args, node, thisValue)));
    if (callee.kind === "function") {
      const result = callFunction(callee, args, false, thisValue);
      return callee.node.generator ? {kind: "iterator", items: alternatives(result)} : result;
    }
    if (callee.kind === "scheduler") { flag("interactive", node); args.forEach(v => deferCallback(v)); return DATA; }
    if (callee.kind === "provider") {
      if (callee.name === "FileAttachment") {
        flag("resources", node);
        if (args[0]?.kind !== "literal" || typeof args[0].value !== "string") doubt("unresolved-resource", node);
        return { kind: "attachment" };
      }
      if (callee.name === "require") {
        flag("resources", node);
        const name = args[0]?.kind === "literal" ? args[0].value : undefined;
        if (typeof name !== "string") doubt("unresolved-resource", node);
        else if (!profile.requireAllowlist.includes(name)) block("needs-unavailable", { provider: "require", operation: name }, node);
        else return { kind: "provider", name: "d3" };
      }
      args.forEach(v => inspectCallback(v));
      return UNKNOWN;
    }
    if (callee.kind === "member") {
      const { object, key } = callee;
      if ((object.kind === "global" && ["Object", "Reflect"].includes(object.name) && MEMBER_GROUPS.propertyDefinitions.includes(key)) || MEMBER_GROUPS.accessors.includes(key)) {
        doubt("accessor", node); invalidate(args[0] ?? object); return UNKNOWN;
      }
      if (object.kind === "event") return DATA;
      if (object.kind === "provider") {
        if (object.name === "d3") {
          const item = elementOf(args[0] ?? DATA);
          args.forEach(v => inspectCallback(v, [item, DATA, args[0] ?? DATA]));
          if (D3_INTERACTIVE.has(key)) flag("interactive", node);
          if (key === MEMBER.hierarchy) { doubt("unmodelled-hierarchy", node); return UNKNOWN; }
          if (key === MEMBER.create) return visual(args[0]?.value, true, node);
          if (key === MEMBER.select || key === MEMBER.selectAll) {
            const selected = args[0];
            if (selected?.kind === "element") return { ...selected, kind: "selection" };
            return { kind: "d3-api" };
          }
          if (MEMBER_GROUPS.resources.includes(key)) { flag("resources", node); doubt("unresolved-resource", node); }
          if (key === MEMBER.map) return {kind: "array", items: [args[1] ? inspectCallback(args[1], [item, DATA]) : item]};
          if (key === MEMBER.range) return {kind: "array", items: [DATA]};
          if (MEMBER_GROUPS.d3Order.includes(key)) return args[0] ?? DATA;
          if (MEMBER_GROUPS.d3Groups.includes(key)) return {kind: "array", items: [{kind: "array", items: [DATA, args[0] ?? DATA]}]};
          checkCallableData(args, node);
          return { kind: "d3-api" };
        }
        if (["invalidation", "visibility"].includes(object.name) && key === MEMBER.then) { args.forEach(v => deferCallback(v)); return {kind: "builtin"}; }
        if (object.name === "Plot") { flag("plot", node); return { kind: "plot" }; }
        if (object.name === "DOM" && MEMBER_GROUPS.canvas.includes(key)) return visual("canvas", false, node);
        if (object.name === "DOM" && key === MEMBER.svg) return visual("svg", false, node);
        if (object.name === "document" && MEMBER_GROUPS.constructors.includes(key)) return visual(args.at(-1)?.value, false, node);
      }
      if (object.kind === "attachment") { args.forEach(v => inspectCallback(v)); return DATA; }
      if (["selection", "element", "d3-api"].includes(object.kind)) {
        const datum = object.datum ?? (object.kind === "d3-api" ? {kind: "d3-api"} : UNKNOWN);
        const element = object.root ? {...object, kind: "element"} : UNKNOWN;
        if (MEMBER_GROUPS.unsupportedDOM.includes(key)) { doubt("unresolved-call", node); return UNKNOWN; }
        if (key === MEMBER.context && object.kind === "d3-api") {
          for (const value of args) for (const method of value.fields?.values() ?? []) if (method.kind === "function") callFunction(method, [DATA, DATA, DATA, DATA, DATA, DATA], false, value);
          return object;
        }
        if (object.kind === "element" && MEMBER_GROUPS.scroll.includes(key)) {
          if (args[0]?.kind === "object") {
            const behavior = args[0].fields.get("behavior");
            if (behavior?.kind === "literal" && behavior.value === "smooth") flag("interactive", node);
            else if (behavior && behavior.value !== "instant") doubt("unresolved-scroll", node);
          }
          return DATA;
        }
        if (object.kind === "element" && MEMBER_GROUPS.elementRead.includes(key)) return DATA;
        if (key === MEMBER.data || key === MEMBER.datum) {
          if (!args.length) return datum;
          const input = args[0].kind === "function" ? inspectCallback(args[0], [datum, DATA], element) : args[0];
          object.datum = key === MEMBER.data ? elementOf(input) : input;
          args.slice(1).forEach(v => inspectCallback(v, [object.datum, DATA], element));
          return object;
        }
        if (MEMBER_GROUPS.insert.includes(key)) {
          if (args[0]?.value === "canvas") flag("canvas", node);
          if (!object.root && args[0]?.kind !== "literal" && args[0]?.kind !== "function") doubt("unresolved-construction", node);
        }
        if (key === MEMBER.getContext) { flag("canvas", node); return { kind: "element", root: {type: "canvas", html: false}, rootElement: true }; }
        if (key === MEMBER.on && args.length > 1 && !(args[1].kind === "literal" && args[1].value === null)) {
          flag("interactive", node); deferCallback(args[1], [{kind: "event"}, datum], element); return object;
        }
        if (object.kind !== "d3-api" && MEMBER_GROUPS.selectionRead.includes(key)) return DATA;
        if (key === MEMBER.end) return {kind: "builtin"};
        if (MEMBER_GROUPS.tweens.includes(key) && args.length > 1) {
          flag("interactive", node);
          const tween = inspectCallback(args[1], [datum, DATA], element);
          inspectCallback(tween, [DATA], element);
          return object;
        }
        if (key === MEMBER.transition) flag("interactive", node);
        if (key === MEMBER.html && args.length) { flag("html", node); if (object.root) object.root.html = true; }
        if (key === MEMBER.node) return object.root ? { ...object, kind: "element" } : UNKNOWN;
        if (key === MEMBER.clone && object.root) return { ...object, root: object.rootElement ? { ...object.root } : object.root };
        if (key === MEMBER.join && object.root && args[0]?.kind === "function") {
          const outputs = args.map(v => inspectCallback(v, [object]));
          if (outputs.slice(0, 2).some(v => alternatives(v).some(r => r.kind !== "selection"))) doubt("unresolved-construction", node);
          return {...object, rootElement: false};
        }
        if (MEMBER_GROUPS.insert.includes(key) && object.root) {
          const tag = args[0]?.value;
          if (tag === "foreignObject" || (typeof tag === "string" && (HTML_TAGS.has(tag) || tag.startsWith("xhtml:")))) { flag("html", node); object.root.html = true; }
          if (args[0]?.kind === "function") {
            const inserted = alternatives(callFunction(args[0], [datum, DATA], false, element));
            if (inserted.some(v => v.kind !== "element")) doubt("unresolved-construction", node);
            if (inserted.some(v => v.root?.html)) { flag("html", node); object.root.html = true; }
          } else if (typeof tag !== "string") doubt("unresolved-construction", node);
          args.slice(1).forEach(v => inspectCallback(v, [object]));
          return { ...object, rootElement: false };
        }
        if (key === MEMBER.call) { if (args[0]) inspectCallback(args[0], [object, ...args.slice(1)]); }
        else args.forEach(v => inspectCallback(v, [datum, DATA], element));
        if (MEMBER_GROUPS.selectionGetters.includes(key) && args.length < 2) return UNKNOWN;
        if (MEMBER_GROUPS.contentGetters.includes(key) && args.length === 0) return UNKNOWN;
        if (SELECTION_KEEP.has(key)) return object;
        if (MEMBER_GROUPS.subselection.includes(key)) return { ...object, rootElement: false };
        if (object.kind === "d3-api") { checkCallableData(args, node); return object; }
        doubt("unresolved-call", node); return UNKNOWN;
      }
      if (object.kind === "global" && ["Object", "Reflect"].includes(object.name) && MEMBER_GROUPS.objectMutation.includes(key)) {
        if (key === "assign" && object.name === "Object") {
          for (const source of args.slice(1)) {
            if (source.kind !== "object" || source.unknownKeys) mutate(args[0] ?? UNKNOWN, undefined, UNKNOWN, node);
            if (source.kind === "object") for (const [key, value] of source.fields) mutate(args[0] ?? UNKNOWN, key, value, node);
          }
          return args[0] ?? UNKNOWN;
        }
        doubt("unresolved-mutation", node); invalidate(args[0]); return UNKNOWN;
      }
      if (["array", "builtin", "data"].includes(object.kind) && key === MEMBER.fill) return {kind: "array", items: [args[0] ?? literal(undefined)]};
      if (object.kind === "global" && object.name === "Array" && key === MEMBER.from) return {kind: "array", items: [args[1]?.kind === "function" ? inspectCallback(args[1], [elementOf(args[0] ?? DATA), DATA]) : elementOf(args[0] ?? DATA)]};
      const callbackResult = union(args.map(v => inspectCallback(v, [elementOf(object), DATA])));
      if (d3Member(callee)) { checkCallableData(args, node); return {kind: "d3-api"}; }
      if (object.kind === "global" && object.name === "JSON" && key === MEMBER.parse) return UNKNOWN;
      if (object.kind === "global" && object.name === "Array" && key === MEMBER.of) return {kind: "array", items: args};
      if (object.kind === "global" || (builtinMember(callee) && MEMBER_GROUPS.intl.includes(key))) return {kind: "builtin"};
      if (["data", "literal", "array", "builtin"].includes(object.kind) && DATA_METHODS.has(key)) {
        if (key === MEMBER.concat) return {kind: "array", items: [elementOf(object), ...args.map(v => v.kind === "array" ? elementOf(v) : v)]};
        if (MEMBER_GROUPS.dataOrder.includes(key)) return object;
        if (MEMBER_GROUPS.dataElement.includes(key)) return elementOf(object);
        if (key === MEMBER.map || key === MEMBER.flatMap) return {kind: "array", items: [callbackResult]};
        return DATA;
      }
      doubt("unresolved-call", node);
      return UNKNOWN;
    }
    args.forEach(v => inspectCallback(v, callee.kind === "d3-api" ? [{kind: "d3-api"}, DATA] : []));
    if (callee.kind === "d3-api") { checkCallableData(args, node); return callee; }
    if (callee.kind === "global") return {kind: "builtin", name: callee.name};
    doubt("unresolved-call", node);
    return UNKNOWN;
  }
  function mutate(target, key, value, node) {
    for (const object of alternatives(target)) {
      const traced = ["selection", "element", "provider", "d3-api", "array", "builtin", "data"].includes(object.kind);
      const collision = (["array", "builtin", "data"].includes(object.kind) ? VALUE_MEMBERS : MODELLED_MEMBERS).has(key);
      if (key === undefined || (traced ? collision : object.kind !== "object" || containsCallable(object))) {
        doubt("unresolved-mutation", node); invalidate(object); continue;
      }
      if (traced && object !== DATA) {
        const owner = object.kind === "element" ? object.root : object;
        const fields = owner.assigned ??= new Map();
        fields.set(key, fields.has(key) ? union([fields.get(key), value]) : value);
      } else if (object.kind === "object") object.fields.set(key, value);
    }
  }
  // Unsupported mutations invalidate aliases too; no later method can borrow its old provenance.
  function invalidate(value) {
    for (const v of alternatives(value)) {
      if (v === UNKNOWN || v === DATA) continue;
      v.invalidated = true;
      if (v.root) v.root.invalidated = true;
    }
  }
  function propertyHazards(property, scope) {
    if (["get", "set"].includes(property.kind)) doubt("accessor", property);
    const key = property.computed ? evaluate(property.key, scope) : literal(property.key?.name ?? property.key?.value);
    if (MEMBER_GROUPS.coercion.includes(key.value) || (key.kind === "member" && key.object.kind === "global" && key.object.name === "Symbol" && key.key === MEMBER.toPrimitive)) doubt("coercion-hook", property);
    return key.value;
  }
  function refuseClass(node, scope) {
    doubt("unmodelled-class", node);
    for (const property of node.body.body) if (property.key) propertyHazards(property, scope);
    return UNKNOWN;
  }
  function evaluate(node, scope) {
    if (!node) return literal(undefined);
    if (FUNCTION.has(node.type)) return { kind: "function", node, scope };
    switch (node.type) {
      case "ParenthesizedExpression": case "AwaitExpression": case "ChainExpression": return evaluate(node.expression ?? node.argument, scope);
      case "Identifier": return identifier(node, scope);
      case "Literal": return literal(node.value);
      case "ThisExpression": return scope.thisValue;
      case "ClassExpression": return refuseClass(node, scope);
      case "MemberExpression": {
        const value = evaluate(node.object, scope);
        const key = node.computed ? evaluate(node.property, scope) : literal(node.property.name);
        return member(value, key.kind === "literal" ? key.value : undefined, node);
      }
      case "CallExpression": case "NewExpression": {
        let callee, receiver = UNKNOWN;
        if (node.callee.type === "MemberExpression") {
          receiver = evaluate(node.callee.object, scope);
          const key = node.callee.computed ? evaluate(node.callee.property, scope) : literal(node.callee.property.name);
          callee = member(receiver, key.kind === "literal" ? key.value : undefined, node.callee);
        } else callee = evaluate(node.callee, scope);
        return invoke(callee, node.arguments.map(n => evaluate(n.type === "SpreadElement" ? n.argument : n, scope)), node, receiver);
      }
      case "ObjectExpression": {
        const fields = new Map(); let unknownKeys = false;
        for (const p of node.properties) {
          if (p.type === "SpreadElement") { evaluate(p.argument, scope); unknownKeys = true; continue; }
          const key = propertyHazards(p, scope);
          if (key === undefined) unknownKeys = true;
          fields.set(key, evaluate(p.value, scope));
        }
        return { kind: "object", fields, unknownKeys };
      }
      case "ArrayExpression": return { kind: "array", items: node.elements.flatMap(n => {
        const value = evaluate(n?.type === "SpreadElement" ? n.argument : n, scope);
        return n?.type === "SpreadElement" ? value.kind === "array" ? value.items : [elementOf(value)] : [value];
      }) };
      case "ConditionalExpression": evaluate(node.test, scope); return union([evaluate(node.consequent, scope), evaluate(node.alternate, scope)]);
      case "LogicalExpression": return union([evaluate(node.left, scope), evaluate(node.right, scope)]);
      case "SequenceExpression": { let result; for (const n of node.expressions) result = evaluate(n, scope); return result; }
      case "AssignmentExpression": {
        const value = evaluate(node.right, scope);
        if (node.left.type === "Identifier") {
          const b = scope.find(node.left.name);
          if (b) { const previous = identifier(node.left, scope); b.value = union([previous, value]); delete b.lazy; }
          else doubt("unresolved-assignment", node);
        } else if (node.left.type === "MemberExpression") {
          const object = evaluate(node.left.object, scope), key = prop(node.left);
          if (MEMBER_GROUPS.htmlProperties.includes(key) && object.root) { flag("html", node); object.root.html = true; }
          if (prop(node.left.object) === "prototype") { doubt("unresolved-mutation", node); invalidate(object); }
          else if (["selection", "element", "provider", "global", "d3-api", "object"].includes(object.kind) || containsCallable(object) || key === MEMBER.prototype) mutate(object, key, value, node);
        }
        else bind(node.left, value, scope);
        return value;
      }
      case "TaggedTemplateExpression": {
        const tag = evaluate(node.tag, scope);
        const substitutions = node.quasi.expressions.map(n => evaluate(n, scope));
        if (tag.kind === "provider" && ["html", "svg"].includes(tag.name)) {
          flag(tag.name, node);
          if (tag.name === "html") return visual("div", false, node);
          const text = node.quasi.quasis.map(q => q.value.cooked ?? "").join("");
          if (/^\s*<svg(?:\s|>)/.test(text)) {
            const result = visual("svg", false, node);
            if (/<(?:foreignObject|(?:xhtml:)?div)(?:\s|>)/.test(text)) result.root.html = true;
            return result;
          }
          doubt("unresolved-construction", node);
          return UNKNOWN;
        }
        if (tag.kind === "member" && tag.object.kind === "global" && tag.object.name === "String" && tag.key === MEMBER.raw) return DATA;
        return invoke(tag, [{kind: "array", items: [DATA]}, ...substitutions], node);
      }
      case "TemplateLiteral": node.expressions.forEach(n => evaluate(n, scope)); return node.expressions.length ? DATA : literal(node.quasis[0].value.cooked);
      case "UnaryExpression": case "UpdateExpression": evaluate(node.argument, scope); return DATA;
      case "BinaryExpression": evaluate(node.left, scope); evaluate(node.right, scope); return DATA;
      case "YieldExpression": return evaluate(node.argument, scope);
      case "ImportExpression": doubt("unresolved-import"); return UNKNOWN;
      default: doubt("unsupported-expression", node); return UNKNOWN;
    }
  }
  function callFunction(fn, args, cellResult, thisValue = UNKNOWN) {
    if (activeFunctions.has(fn.node)) {
      args.forEach(v => inspectCallableData(v));
      doubt("unmodelled-recursion", fn.node); return UNKNOWN;
    }
    activeFunctions.add(fn.node);
    const scope = new Scope(fn.scope);
    scope.functionRoot = scope;
    scope.thisValue = fn.node.type === "ArrowFunctionExpression" ? fn.scope.thisValue : thisValue;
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
        case "ClassDeclaration":
          refuseClass(node, env);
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
          const iterated = node.right ? elementOf(evaluate(node.right, loop)) : undefined;
          if (init?.type === "VariableDeclaration") {
            prepare([init], loop);
            if (iterated) for (const d of init.declarations) bind(d.id, iterated, loop);
            else statement(init, loop);
          } else if (init && ["ArrayPattern", "ObjectPattern", "Identifier"].includes(init.type) && iterated) bind(init, iterated, loop);
          else if (init) evaluate(init, loop);
          if (node.test) evaluate(node.test, loop);
          statement(node.body, loop);
          if (node.update) evaluate(node.update, loop);
          return false;
        }
        case "ThrowStatement": evaluate(node.argument, env); return true;
        case "TryStatement": {
          statement(node.block, env);
          if (node.handler) { const inner = new Scope(env); bind(node.handler.param, UNKNOWN, inner); statement(node.handler.body, inner); }
          if (node.finalizer) statement(node.finalizer, env);
          doubt("unresolved-control-flow", node); return false;
        }
        case "SwitchStatement": {
          evaluate(node.discriminant, env);
          let allExit = node.cases.some(c => c.test === null);
          for (const c of node.cases) {
            if (c.test) evaluate(c.test, env);
            let exits = false;
            for (const s of c.consequent) exits = statement(s, env) || exits;
            allExit &&= exits;
          }
          return allExit;
        }
        case "BreakStatement": case "ContinueStatement": return false;
        case "LabeledStatement": return statement(node.body, env);
        default: doubt("unsupported-statement", node); return false;
      }
    }
    if (fn.node.body.type === "BlockStatement") {
      if (!statement(fn.node.body, scope) && !fn.node.generator) addReturn(literal(undefined), fn.node, returns);
    } else addReturn(evaluate(fn.node.body, scope), fn.node.body, returns);
    const outputs = fn.node.generator ? yields : returns;
    if (cellResult && context.cell === "chart") chartReturns.push(...outputs);
    activeFunctions.delete(fn.node);
    const result = union(outputs.map(r => r.value));
    return result;
  }
  function outputKind(value) {
    if (value.kind === "element" && value.rootElement) return value.root.html ? "html" : value.root.type;
    if (value.kind === "plot") return "plot";
    return "unknown";
  }
  function resolved(value, seen = new Set()) {
    if (value.kind === "union") return value.values.flatMap(v => resolved(v, new Set(seen)));
    if (value.kind === "iterator") { flag("interactive"); return value.items.flatMap(v => resolved(v, new Set(seen))); }
    return [value];
  }
  const result = visitCell("chart", graph.definitions.get("chart")?.node);
  for (let index = 0; index < pendingCallbacks.length; index++) {
    if (index === 1000) { doubt("unresolved-callback-expansion"); break; }
    const next = pendingCallbacks[index]; context = next.context;
    callFunction(next.fn, next.args, false, next.thisValue);
  }
  context = {cell: "chart", path: ["chart"]};
  for (const output of chartReturns) for (const value of resolved(output.value)) returnTraces.push({cell: output.cell, line: at(output.node), path: output.path, kind: outputKind(value)});
  const values = resolved(result);
  const outputs = (values.length ? values : [UNKNOWN]).map(outputKind);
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


const HERE = dirname(fileURLToPath(import.meta.url));

// The independent import-graph test requires this list to cover every local dependency.
// Hash the full loader source rather than maintaining a separate extraction of its allowlist.
export const FINGERPRINT_FILES = Object.freeze([
  "helper-stub-count.mjs",
  "helper-stubs.mjs",
  "loader.mjs",
  "partition.mjs",
  "runner-profile.mjs",
]);

/** Exact transitive local source bytes plus parser version, independent of timestamps or git. */
export function fingerprintAnalyser({
  analyserBytes = readFileSync(fileURLToPath(import.meta.url)),
  profileBytes = readFileSync(join(HERE, "runner-profile.mjs")),
  localModuleBytes = {},
  acornVersion: parserVersion = acornVersion,
} = {}) {
  const overrides = { "partition.mjs": analyserBytes, "runner-profile.mjs": profileBytes, ...localModuleBytes };
  const hash = createHash("sha256");
  for (const file of FINGERPRINT_FILES) {
    const bytes = Buffer.from(overrides[file] ?? readFileSync(join(HERE, file)));
    hash.update(JSON.stringify([file, bytes.length])).update(bytes);
  }
  return hash.update(parserVersion).digest("hex");
}

/** The reader supplies bytes; all hashes are checked before any notebook is analysed. */
export function analyseCorpus(manifest, readModule, profile = RUNNER_PROFILE) {
  const modules = [...manifest.notebooks].sort((a, b) => a.name.localeCompare(b.name)).map(notebook => {
    const bytes = readModule(notebook.name);
    if (createHash("sha256").update(bytes).digest("hex") !== notebook.moduleSha256) {
      throw new Error(`${notebook.name}: module.js does not match its sha256`);
    }
    return [notebook.name, bytes];
  });
  return Object.fromEntries(modules.map(([name, bytes]) => [name, analyseNotebook(Buffer.from(bytes).toString("utf8"), profile)]));
}

export function readCorpusAnalyses(manifest, corpusDir = HERE, profile = RUNNER_PROFILE) {
  return analyseCorpus(manifest, name => readFileSync(join(corpusDir, "notebooks", name.replace(/^@/, "").replaceAll("/", "__"), "module.js")), profile);
}

/** Exclusive labels and overlapping capabilities describe proposed runs, never verdicts. */
export function summarisePartitions(analyses, { analyserFingerprint, profileFingerprint } = {}) {
  const counts = Object.fromEntries(LABELS.map(label => [label, 0]));
  const flagCounts = Object.fromEntries(FLAGS.map(flag => [flag, 0]));
  for (const analysis of Object.values(analyses)) {
    counts[LABELS.includes(analysis.label) ? analysis.label : "unknown"]++;
    for (const flag of new Set(analysis.flags)) if (FLAGS.includes(flag)) flagCounts[flag]++;
  }
  return {
    scope: "candidate = the observed chart's first render is plain SVG (dependency closure of the chart cell only; stored update methods are unobserved); it is eligible for a scoring attempt and is not a pass",
    counts, flagCounts,
    candidateRunSlots: { svg: 3 * counts["static-svg-candidate"], html: 3 * counts["static-html-candidate"] },
    analyserFingerprint, profileFingerprint,
  };
}

export function formatPartitionReport(analyses, fingerprints) {
  const summary = summarisePartitions(analyses, fingerprints);
  const total = Object.values(summary.counts).reduce((sum, count) => sum + count, 0);
  const inventory = new Map();
  for (const [name, analysis] of Object.entries(analyses).sort(([a], [b]) => a.localeCompare(b))) {
    for (const reason of new Set(analysis.uncertain)) {
      const entry = inventory.get(reason) ?? { count: 0, examples: [] };
      entry.count++;
      if (entry.examples.length < 3) entry.examples.push(name);
      inventory.set(reason, entry);
    }
  }
  const lines = [
    `Primary counts (sum = ${total})`,
    ...Object.entries(summary.counts).map(([label, count]) => `  ${label}: ${count}`),
    "Overlapping flag counts",
    ...Object.entries(summary.flagCounts).map(([flag, count]) => `  ${flag}: ${count}`),
    `Candidate run slots: svg=${summary.candidateRunSlots.svg} html=${summary.candidateRunSlots.html}`,
    "Candidates are eligible for a planned scoring attempt; they are not execution or correctness evidence.",
    "Scope: first observed chart result and dependency closure; merely stored update methods are unobserved.",
    "Uncertainty inventory (all partitions)",
    ...[...inventory].sort(([a], [b]) => a.localeCompare(b)).map(([reason, entry]) => `  ${reason}: ${entry.count} (${entry.examples.join(", ")})`),
    `Analyser fingerprint: ${summary.analyserFingerprint}`,
    `Profile fingerprint: ${summary.profileFingerprint}`,
  ];
  const svg = summary.counts["static-svg-candidate"];
  if (svg < 40 || svg > 95) lines.push(`WARNING: static-svg-candidate count ${svg} is outside [40, 95]; investigate, never tune rules to hit a number.`);
  return lines.join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const manifest = JSON.parse(readFileSync(join(HERE, "manifest.json"), "utf8"));
  const analyses = readCorpusAnalyses(manifest);
  console.log(formatPartitionReport(analyses, { analyserFingerprint: fingerprintAnalyser(), profileFingerprint: fingerprintProfile(RUNNER_PROFILE) }));
}
