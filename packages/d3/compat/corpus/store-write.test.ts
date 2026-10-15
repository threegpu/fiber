// storeLargeFile when the disk fails mid-write: the temporary file was created, then the write fails (ENOSPC). It
// must not be left behind. node:fs is mocked in this file only: a write to an open descriptor fails, as it would
// on a full disk; every other call is the real one.
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
// @ts-expect-error plain ESM scripts, not part of the typechecked package
import { storeLargeFile } from "./ingest.mjs";
// @ts-expect-error plain ESM scripts, not part of the typechecked package
import { largeFilePath } from "./integrity.mjs";

vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs")>();
  const writeFileSync = (target: unknown, ...rest: unknown[]) => {
    if (typeof target === "number") throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
    return (real.writeFileSync as (...a: unknown[]) => void)(target, ...rest);
  };
  return { ...real, default: { ...real, writeFileSync }, writeFileSync };
});

describe("storeLargeFile on a failing disk", () => {
  it("removes the temporary file it created when the write fails", () => {
    const body = Buffer.from("x".repeat(131073));
    const file = { name: "over.csv", bytes: body.length, sha256: createHash("sha256").update(body).digest("hex") };
    const dir = mkdtempSync(join(tmpdir(), "corpus-store-write-"));
    expect(() => storeLargeFile(dir, file, body)).toThrow(/ENOSPC/);
    expect(readdirSync(join(dir, ".cache", "files"))).toEqual([]);
    expect(existsSync(largeFilePath(dir, file.sha256))).toBe(false);
  });
});
