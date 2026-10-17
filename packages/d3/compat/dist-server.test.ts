import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { resolveDistFile, startDistServer } from "../test/dist-server.mjs";

let parent: string;
let root: string;
let sibling: string;
beforeEach(() => {
  parent = mkdtempSync(join(tmpdir(), "d3-dist-server-"));
  root = join(parent, "dist");
  sibling = `${root}-evil`;
  mkdirSync(root);
  mkdirSync(sibling);
  writeFileSync(join(root, "index.html"), "menu");
  writeFileSync(join(root, "water.html"), "water");
  writeFileSync(join(root, "entry.js"), "script");
  mkdirSync(join(root, "nested"));
  writeFileSync(join(root, "nested", "index.html"), "nested");
  writeFileSync(join(sibling, "outside.html"), "outside");
});
afterEach(() => rmSync(parent, { recursive: true, force: true }));

describe("resolveDistFile", () => {
  it("serves an exact file before either static route form", () => {
    writeFileSync(join(root, "water"), "exact");
    expect(resolveDistFile(root, "/water")).toBe(join(root, "water"));
    expect(resolveDistFile(root, "/entry.js")).toBe(join(root, "entry.js"));
  });
  it("resolves an extensionless route to its HTML file", () => {
    expect(resolveDistFile(root, "/water")).toBe(join(root, "water.html"));
  });
  it("resolves directory routes to their index", () => {
    expect(resolveDistFile(root, "/nested")).toBe(join(root, "nested", "index.html"));
    expect(resolveDistFile(root, "/nested/")).toBe(join(root, "nested", "index.html"));
  });
  it("prefers route.html before route/index.html", () => {
    writeFileSync(join(root, "nested.html"), "flat");
    expect(resolveDistFile(root, "/nested")).toBe(join(root, "nested.html"));
  });
  it("falls back to the menu for unknown routes and the root", () => {
    expect(resolveDistFile(root, "/unknown")).toBe(join(root, "index.html"));
    expect(resolveDistFile(root, "/")).toBe(join(root, "index.html"));
  });
  it.each(["../", "..%2f", "%2e%2e%2f"])("refuses %s traversal to a real sibling file", (up) => {
    expect(resolveDistFile(root, `/${up}${basename(sibling)}/outside.html`)).toBe(join(root, "index.html"));
  });
  it.each(["/water\0", "/water%00", "/%zz"])("falls back on malformed path %j", (path) => {
    expect(resolveDistFile(root, path)).toBe(join(root, "index.html"));
  });
});

describe("startDistServer", () => {
  it.each([
    ["/missing", "ENOENT"],
    ["//", "TypeError: Invalid URL"],
  ])("returns 500 for %s and still serves the next request", async (path, errorMessage) => {
    rmSync(join(root, "index.html"));
    const server = await startDistServer(root);
    const request = (path: string) => new Promise<{ status: number | undefined; body: string }>((done, reject) => {
      const url = new URL(server.url);
      // Pass the raw path to HTTP: URL resolution would normalize the malformed // request.
      const req = get({ hostname: url.hostname, port: url.port, path, agent: false }, (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => { body += chunk; });
        response.on("end", () => done({ status: response.statusCode, body }));
        response.on("error", reject);
      });
      req.setTimeout(2000, () => req.destroy(new Error(`HTTP request timed out: ${path}`)));
      req.on("error", reject);
    });
    try {
      const failed = await request(path);
      expect(failed.status).toBe(500);
      expect(failed.body).toContain(errorMessage);
      expect(await request("/entry.js")).toEqual({ status: 200, body: "script" });
    } finally {
      await server.close();
    }
  });
});
