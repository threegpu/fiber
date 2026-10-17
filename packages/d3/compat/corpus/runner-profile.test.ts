import { expect, it } from "vitest";
import * as d3 from "d3";
import { GpuDocument } from "../../src/gpu-document";
// @ts-expect-error standalone registry
import { RUNNER_PROFILE, profileFingerprint, fingerprintProfile, KNOWN_UNAVAILABLE_NAMES } from "./runner-profile.mjs";
// @ts-expect-error standalone runner
import { runNotebook, REQUIRE_ALLOWLIST } from "./loader.mjs";

it("runner profile conforms to the real runtime, including absent standard library names", async () => {
  const unavailable = ["Inputs", "Plot", "Generators", "html", "DOM", "svg", "Mutable", "topojson", "now"];
  expect(KNOWN_UNAVAILABLE_NAMES).toEqual(unavailable);
  const probes: Record<string, (value: any) => unknown> = {
    d3: value => value.range(3),
    width: value => value + 1,
    md: value => value`hello`,
    require: async value => (await value("d3")).range(2),
    FileAttachment: async value => {
      const file = value("a.csv");
      return {
        methods: RUNNER_PROFILE.fileAttachmentMethods.map((name: string) => [name, typeof file[name]]),
        absent: ["image", "blob", "stream", "xml", "html", "zip"].map(name => [name, typeof file[name]]),
        text: await file.text(), csv: await file.csv({typed: true}), tsv: await file.tsv(),
        url: await file.url(), bytes: new Uint8Array(await file.arrayBuffer()).length,
        json: await value("a.json").json(),
      };
    },
    "@variable": value => typeof value.import,
    invalidation: value => typeof value.then,
    visibility: value => typeof value,
  };
  const define = (runtime: any, observer: any) => {
    const main = runtime.module();
    main.builtin("FileAttachment", runtime.fileAttachments(() => undefined));
    for (const [name, probe] of Object.entries(probes)) main.variable(observer(name)).define(name + "-probe", [name], probe);
    for (const name of unavailable) main.variable(observer(name)).define(name + "-probe", [name], (value: any) => value.__profileProbe);
    main.variable(observer("denied")).define("denied", ["require"], (require: any) => require("topojson-client"));
    return main;
  };
  expect(RUNNER_PROFILE.requireAllowlist).toBe(REQUIRE_ALLOWLIST);
  expect([...RUNNER_PROFILE.providedNames, ...RUNNER_PROFILE.runtimeBuiltins].sort()).toEqual(Object.keys(probes).sort());
  const result = await runNotebook({define, document: new GpuDocument(), d3, files: new Map([["a.csv", Buffer.from("a,b\n1,2")], ["a.json", Buffer.from('{"ok":true}')]]), observe: [...Object.keys(probes), ...unavailable, "denied"]});
  expect([...result.errors.keys()].sort()).toEqual([...unavailable, "denied"].sort());
  for (const name of unavailable) expect(result.errors.get(name).message).toContain("undefined");
  expect(result.errors.get("denied").message).toContain("allowlist");
  expect(result.values.get("d3")).toEqual([0, 1, 2]);
  expect(result.values.get("width")).toBe(641);
  expect(result.values.get("md")).toEqual({kind: "md", text: "hello"});
  expect(result.values.get("require")).toEqual([0, 1]);
  const file = result.values.get("FileAttachment");
  expect(file.methods).toEqual(RUNNER_PROFILE.fileAttachmentMethods.map((name: string) => [name, "function"]));
  expect(file.absent).toEqual(["image", "blob", "stream", "xml", "html", "zip"].map(name => [name, "undefined"]));
  expect(file.csv[0]).toEqual({a: 1, b: 2});
  expect(file.tsv[0]).toEqual({"a,b": "1,2"});
  expect(file).toMatchObject({text: "a,b\n1,2", url: "vendored:a.csv", bytes: 7, json: {ok: true}});
  for (const name of RUNNER_PROFILE.runtimeBuiltins) expect(result.values.get(name)).toBe("function");
});

it("profile fingerprint covers every capability field and is deterministic", () => {
  expect(fingerprintProfile(RUNNER_PROFILE)).toBe(profileFingerprint);
  for (const key of ["providedNames", "runtimeBuiltins", "fileAttachmentMethods", "requireAllowlist"]) {
    expect(fingerprintProfile({...RUNNER_PROFILE, [key]: [...RUNNER_PROFILE[key], "changed"]})).not.toBe(profileFingerprint);
  }
});
