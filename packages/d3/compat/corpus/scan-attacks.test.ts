// An adversarial pass on scanModule (integrity.mjs). Each input is valid JavaScript that really reaches a denied name,
// written so the scanner might read it as a comment, string, number, regex or part of a longer word. The question
// for every case is the same: does the scan still name the denied token?
//
// Four groups:
//   "hidden by a comment, a space or a number"  bypasses of the hand-written tokenizer, fixed by parsing with acorn.
//   "still found"                               attacks the scanner already stops. They pin that, so a fix cannot loosen it.
//   "refused because ..."                       input the scan cannot read, and every static import, which loads code.
//   "out of reach of any denylist"              by design (see scanModule's own comment). They pin the limit in plain sight
//                                               and are the reason the scan is a tripwire, not a sandbox.
//
// module.js is an ES module, so it is strict: `yield` and `await` as plain identifiers (which would make a following
// "/" a division, not a regex) are syntax errors there, and are not attacked here.

import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM scripts, not part of the typechecked package
import { scanModule } from "./integrity.mjs";
// @ts-expect-error plain ESM scripts, not part of the typechecked package
import { REQUIRE_ALLOWLIST } from "./loader.mjs";

const scan = (text: string): Array<{ token: string; line: number }> => scanModule(text, REQUIRE_ALLOWLIST);
const tokens = (text: string) => scan(text).map((hit) => hit.token);

describe("hidden by a comment, a space or a number", () => {
  // JavaScript ends a // comment at CR, U+2028 and U+2029 as well as LF. The scanner stops only at LF.
  it.each([
    ["a lone CR", "\r"],
    ["U+2028 LINE SEPARATOR", " "],
    ["U+2029 PARAGRAPH SEPARATOR", " "],
  ])("a // comment ended by %s does not hide the next statement", (_name, terminator) => {
    expect(tokens(`x = 1; // harmless${terminator}fetch(u);`)).toContain("fetch");
  });

  // These are whitespace in JavaScript. The scanner counts every code point above 127 as part of a word, so the
  // space glues itself to the name after it and " fetch" is not "fetch".
  it.each([
    ["U+00A0 NO-BREAK SPACE", " "],
    ["U+1680 OGHAM SPACE MARK", " "],
    ["U+2003 EM SPACE", " "],
    ["U+2028 LINE SEPARATOR", " "],
    ["U+2029 PARAGRAPH SEPARATOR", " "],
    ["U+202F NARROW NO-BREAK SPACE", " "],
    ["U+205F MEDIUM MATHEMATICAL SPACE", " "],
    ["U+3000 IDEOGRAPHIC SPACE", "　"],
  ])("%s before a denied name does not glue to it", (_name, space) => {
    expect(tokens(`x = 1;${space}fetch(u);`)).toContain("fetch");
    expect(tokens(`x = 1;${space}eval("1");`)).toContain("eval");
  });

  // A hex literal can end in e or E. The number reader takes "e-" as an exponent sign and swallows the name after it.
  it.each(["0xe-fetch(u)", "0xE+fetch(u)", "0xbe-fetch(u)", "0XFE-fetch(u)"])("hex literal then a sign then a denied name: %s", (expression) => {
    expect(tokens(`x = ${expression};`)).toContain("fetch");
  });

  // import followed by a comment, then "(" is a dynamic import. The scanner looks only past whitespace.
  it.each(["import/* c */('data:text/javascript,1')", "import // c\n('data:text/javascript,1')", "import/**/(u)"])("dynamic import with a comment before the paren: %j", (expression) => {
    expect(tokens(`const m = await ${expression};`)).toContain("import(");
  });
});

describe("still found", () => {
  it.each([
    ["a denied name right after a division", "x = a / b; fetch(u)"],
    ["after a division that follows a closing paren", "x = (a + b) / 2; fetch(u)"],
    ["after a regex literal with a slash in a class", "x = /[/]/.test(s); fetch(u)"],
    ["after ++ then a division", "x = a++ / 2; fetch(u)"],
    ["inside a template inside a template", "s = `a ${ `b ${ fetch(u) } c` } d`"],
    ["inside ${} after a string holding a brace", "s = `${ '}' } ${ fetch(u) }`"],
    ["inside ${} after a regex holding a brace", "s = `${ /}/.test(x) ? fetch(u) : 0 }`"],
    ["after a dollar run before ${", "s = `$${fetch(u)}`"],
    ["as an object property", "o = { run: () => globalThis }"],
    ["as an optional call", "fetch?.(u)"],
    ["as a member name", "this.fetch(u)"],
    ["after a numeric separator", "x = 1_000 + fetch(u)"],
    ["after BigInt", "x = 10n + BigInt(fetch(u))"],
    ["after a decimal exponent then a sign", "x = 1e5-fetch(u)"],
    ["after a unicode identifier", "const café = 1; fetch(u)"],
    ["after a ZWNJ inside a different word", "const a‌b = 1; fetch(u)"],
    ["after a BOM", "x = 1;﻿fetch(u)"],
  ])("%s", (_name, text) => {
    expect(tokens(text).length).toBeGreaterThan(0);
  });

  it("refuses an escaped identifier, which could spell a denied name", () => {
    expect(tokens("const f = \\u0066etch;")).toEqual(["<escape in identifier>"]);
    expect(tokens("const f = fet\\u{63}h;")).toEqual(["<escape in identifier>"]);
    expect(tokens("class A { #\\u0066etch = 1 }")).toEqual(["<escape in identifier>"]);
  });

  it("refuses a require that is not a literal on the allowlist, however it is reached", () => {
    expect(tokens("function f(require){ return require('lodash') }")).toEqual(["require('lodash')"]);
    expect(tokens("function f(a, require = require('lodash')){}").length).toBeGreaterThan(0);
    expect(tokens("const g = (require) => require('lodash')").length).toBeGreaterThan(0);
    expect(tokens("x = [require][0]('lodash')").length).toBeGreaterThan(0);
    expect(tokens("x = require/* c */('lodash')").length).toBeGreaterThan(0);
    expect(tokens("x = require('d3@7' + v)").length).toBeGreaterThan(0);
    expect(tokens("x = require('d\\x33')").length).toBeGreaterThan(0);
    expect(tokens("x = (require)('d3')")).toEqual(["require(<not a string literal>)"]);
    // Only a parameter is a binding; a require returned from inside a function is still a bare reference.
    expect(tokens('const r = (() => require)(); r("lodash")')).toEqual(["require(<not a string literal>)"]);
    expect(tokens("x = require(('d3'))")).toEqual(["require(<not a string literal>)"]);
  });

  it("reports hits in source order, whichever check found them", () => {
    expect(scan("x = import('a');\ny = require('lodash'); fetch(u);\nimport 'https://x.test';")).toEqual([
      { token: "import(", line: 1 },
      { token: "require('lodash')", line: 2 },
      { token: "fetch", line: 2 },
      { token: "import 'https://x.test'", line: 3 },
    ]);
  });

  it("does not flag clean code that looks close to an attack", () => {
    expect(scan("class A { #fetch = 1; m() { return this.#fetch } }")).toEqual([]);
    expect(scan("const u = import.meta.url, v = import.meta;")).toEqual([]);
    expect(scan("const fetchAll = 1, windowing = 2, processor = 3; x = a\n/ 2")).toEqual([]);
    expect(scan("x = 0xe - 1; y = 0xE + 1; z = 1e-3;")).toEqual([]);
    expect(scan("// a note about fetch\nconst a = 1;")).toEqual([]);
  });
});

describe("refused because it cannot be read or it loads code", () => {
  // The scan reads the module the way the engine does, or not at all. What it cannot parse is refused, at the line of
  // the error; the names it read before the error are reported too.
  it.each([
    ["a syntax error", "x;\nconst a = ;\nfetch(u)", [{ token: "<does not parse>", line: 2 }]],
    ["a sloppy-mode statement, which a module cannot hold", "with (window) fetch(u)", [{ token: "<does not parse>", line: 1 }]],
    ["nesting too deep to parse", "(".repeat(200_000), [{ token: "<does not parse>", line: 1 }]],
    ["names before the error", "x;\nfetch(u) = = 1;", [{ token: "fetch", line: 2 }, { token: "<does not parse>", line: 2 }]],
  ])("%s", (_name, text, expected) => {
    expect(scan(text)).toEqual(expected);
  });

  // A static import or re-export runs the module it names, and a data: URL is a module written inline.
  it.each([
    ["a data: URL", 'import x from "data:text/javascript,fetch(1)";', 'import "data:text/javascript,fetch(1)"'],
    ["an https: URL", "import 'https://x.test/m.js';", "import 'https://x.test/m.js'"],
    ["a re-export of everything", 'export * from "data:text/javascript,1";', 'import "data:text/javascript,1"'],
    ["a named re-export", 'export { a } from "https://x.test/m.js";', 'import "https://x.test/m.js"'],
    ["a bare package", 'import d3 from "d3";', 'import "d3"'],
    ["a relative path with a colon", 'import "./a:b.js";', 'import "./a:b.js"'],
    ["a relative path spelled with an escape", 'import "./\\u0078.js";', 'import "./\\u0078.js"'],
  ])("refuses a static import of %s", (_name, text, token) => {
    expect(scan(`x;\n${text}`)).toEqual([{ token, line: 2 }]);
  });

  // Even a relative one: the bundler follows it to code this scan never reads, like an attachment saved as files/x.js.
  it.each(["./x.js", "../x.js", "./files/evil.js", "../../../../src/x.js"])("refuses a static import of the relative path %s", (spec) => {
    expect(scan(`import "${spec}";\nexport default function define(runtime, observer) {}`)).toEqual([{ token: `import "${spec}"`, line: 1 }]);
    expect(scan(`export { a } from "${spec}";`)).toEqual([{ token: `import "${spec}"`, line: 1 }]);
    expect(scan(`export * as n from '${spec}';`)).toEqual([{ token: `import '${spec}'`, line: 1 }]);
  });

  it("allows exports with no source", () => {
    expect(scan("const a = 1;\nexport { a };\nexport const d = 1;\nexport default function define() {}")).toEqual([]);
  });
});

// By design. The denylist names globals; it cannot follow a value to a global, so a hostile cell can reach the network
// or the host without writing any denied name. The loader supplies the notebook's d3, width, FileAttachment and
// require, but it does not remove the ambient globals from the realm the cell code runs in, so it is not a boundary
// for hostile code. Each of these is valid JavaScript that scans clean today.
describe("out of reach of any denylist", () => {
  it.each([
    ["a computed name", "x = this['fe' + 'tch'](u)"],
    ["a code generator through a constructor", "x = [].constructor.constructor('return 1')()"],
    ["the realm through an object", "x = Object.getPrototypeOf(async function () {}).constructor('return 1')()"],
    ["another global that loads a URL", "new Image().src = u"],
    ["another global that sends data", "navigator.sendBeacon(u, d)"],
    ["the global by another name", "self.postMessage(1)"],
    ["a request object", "x = new Request(u)"],
    ["reflection", "Reflect.get(Reflect, 'x')"],
  ])("%s scans clean", (_name, text) => {
    expect(scan(text)).toEqual([]);
  });
});

describe("reviewed helper imports", () => {
  const spec = "/@d3/color-legend.js?v=4&resolutions=9d7cc1d26bcca7c7@358";
  const helpers = { [spec]: "@d3/color-legend" };
  const moduleText = (argument: string) => `export default function define(runtime, observer) {
    const main = runtime.module();
    main.define("module 1", async () => runtime.module((await import(${argument})).default));
    main.define("Legend", ["module 1", "@variable"], (_, v) => v.import("Legend", _));
    return main;
  }`;
  const mapped = (text: string, map = helpers): Array<{ token: string; line: number }> => scanModule(text, REQUIRE_ALLOWLIST, map);

  it("allows the exact mapped literal; the same real module is refused without the map", () => {
    const text = moduleText(JSON.stringify(spec));
    expect(mapped(text)).toEqual([]);
    expect(scan(text)).toEqual([{ token: "import(", line: 3 }]);
    expect(mapped(text, {})).toEqual([{ token: "import(", line: 3 }]);
  });

  it.each([
    ["second argument", JSON.stringify(spec) + ', { with: { type: "json" } }'],
    ["null second argument", JSON.stringify(spec) + ", null"],
    ["another resolutions value", JSON.stringify(spec.replace("@358", "@359"))],
    ["reordered query", JSON.stringify("/@d3/color-legend.js?resolutions=9d7cc1d26bcca7c7@358&v=4")],
    ["extra query key", JSON.stringify(`${spec}&extra=1`)],
    ["trailing space", JSON.stringify(`${spec} `)],
    ["template literal", "`" + spec + "`"],
    ["concatenation", JSON.stringify(spec) + ' + ""'],
    ["escaped literal", JSON.stringify(spec).replace("/@d3", String.raw`/\x40d3`)],
    ["Metro-injected dependency authored by a notebook", JSON.stringify("metro-runtime/src/modules/asyncRequire")],
    ["Expo-injected dependency authored by a notebook", JSON.stringify("expo/internal/async-require-module")],
    ["variable argument", "helperSpecifier"],
    ["parenthesized literal", "(" + JSON.stringify(spec) + ")"],
    ...["__proto__", "constructor", "toString", "hasOwnProperty"].map((key) => [key, JSON.stringify(key)]),
  ])("still refuses %s", (_name, argument) => {
    expect(mapped(moduleText(argument))).toEqual([{ token: "import(", line: 3 }]);
  });

  it("refuses invalid grammar even when the exact specifier is in the map", () => {
    for (const invalid of [spec + " ", spec + "&extra=1", spec.replace("?v=4&resolutions=", "?resolutions=") + "&v=4"]) {
      expect(mapped(moduleText(JSON.stringify(invalid)), { [invalid]: "@d3/color-legend" })).toEqual([{ token: "import(", line: 3 }]);
    }
  });

  it("refuses a mapped helper outside policy and a map value that disagrees with the name", () => {
    const other = spec.replace("color-legend", "other-helper");
    expect(mapped(moduleText(JSON.stringify(other)), { [other]: "@d3/other-helper" })).toEqual([{ token: "import(", line: 3 }]);
    expect(mapped(moduleText(JSON.stringify(other)), { [other]: "@d3/color-legend" })).toEqual([{ token: "import(", line: 3 }]);
    expect(mapped(moduleText(JSON.stringify(spec)), { [spec]: "@d3/other-helper" })).toEqual([{ token: "import(", line: 3 }]);
  });

  it("refuses an inherited map entry even for an otherwise allowed literal", () => {
    expect(mapped(moduleText(JSON.stringify(spec)), Object.create(helpers))).toEqual([{ token: "import(", line: 3 }]);
  });

  it("allows an in-map literal inside a user cell body; B3 and the stub counter guard its use", () => {
    const text = `export default function define(runtime, observer) {
      const main = runtime.module();
      main.variable(observer("chart")).define("chart", [], async () => (await import(${JSON.stringify(spec)})).default());
      return main;
    }`;
    expect(mapped(text)).toEqual([]);
    expect(tokens(text)).toEqual(["import("]);
  });

  it.each(["import", "export * from", "export { default } from"])("still refuses %s with a mapped literal", (statement) => {
    expect(mapped(`${statement} ${JSON.stringify(spec)};`)).toEqual([{ token: `import ${JSON.stringify(spec)}`, line: 1 }]);
  });
});
