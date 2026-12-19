import { describe, expect, it } from "vitest";
import { mergeConfig } from "vite";
import { threeFiber } from "../vite.mjs";

// What Vite ends up with: the config hook runs on the app's config, then Vite merges what it returned. Merging
// appends arrays and replaces functions, which is where a plugin can lose the app's settings.
function resolved(app: any, rolldown: boolean): any {
  const returned = threeFiber().config.call({ meta: rolldown ? { rolldownVersion: "1.0.0" } : {} } as never, app);
  return mergeConfig(app, returned);
}
const webFirst = (list: string[]) => {
  const web = Math.max(...[".web.tsx", ".web.ts", ".web.js"].map((extension) => list.indexOf(extension)));
  return list.includes(".web.tsx") && web < list.findIndex((extension) => !extension.startsWith(".web"));
};

describe("threeFiber Vite plugin, beside an app's own settings", () => {
  const own = [".tsx", ".ts", ".js"];

  it.each([["none", undefined], ["its own", own]])("resolves web files first, with %s", (_, extensions) => {
    for (const rolldown of [true, false]) {
      const config = resolved(extensions ? { resolve: { extensions: [...extensions] } } : {}, rolldown);
      expect(webFirst(config.resolve.extensions)).toBe(true);
      const optimizer = rolldown ? config.optimizeDeps.rolldownOptions.resolve.extensions : config.optimizeDeps.esbuildOptions.resolveExtensions;
      expect(webFirst(optimizer)).toBe(true);
    }
  });

  it("puts web files first in the app's own optimizer list, and keeps the app's other optimizer settings", () => {
    const esbuild = resolved({ optimizeDeps: { include: ["a"], esbuildOptions: { target: "esnext", resolveExtensions: [...own] } } }, false);
    expect(esbuild.optimizeDeps.esbuildOptions.resolveExtensions).toEqual([".web.tsx", ".web.ts", ".web.js", ...own]);
    expect(esbuild.optimizeDeps).toMatchObject({ include: ["a"], esbuildOptions: { target: "esnext" } });
    const rolldown = resolved({ optimizeDeps: { rolldownOptions: { resolve: { mainFields: ["module"], extensions: [...own] } } } }, true);
    expect(rolldown.optimizeDeps.rolldownOptions.resolve).toEqual({ mainFields: ["module"], extensions: [".web.tsx", ".web.ts", ".web.js", ...own] });
  });

  it("keeps the app's alias", () => {
    expect(resolved({ resolve: { alias: { "@": "/src" } } }, true).resolve.alias).toMatchObject({ "@": "/src", "react-native": "react-native-web" });
  });

  it.each([
    ["nothing, so Vite's default", undefined, true],
    ["false", false, false],
    ["remove", "remove", "remove"],
    ["a list", ["lodash"], true],
    ["a list without it", ["other"], false],
    ["a function", (id: string) => id !== "lodash", false],
  ])("converts the library's try-wrapped require() and leaves others to the app: %s", (_, ignoreTryCatch, lodash) => {
    const config = resolved(ignoreTryCatch === undefined ? {} : { build: { commonjsOptions: { ignoreTryCatch } } }, false);
    const ignore = config.build.commonjsOptions.ignoreTryCatch;
    expect(ignore("cannon-es")).toBe(false);
    expect(ignore("lodash")).toBe(lodash);
  });
});
