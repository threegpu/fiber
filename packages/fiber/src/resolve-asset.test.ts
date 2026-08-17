import { describe, it, expect } from "vitest";

// resolveAsset imports react-native (Image.resolveAssetSource), which can't
// run in Node. Test the pure logic inline — the same three branches.
function resolveAssetPure(source: string | number | { uri: string }): string {
  if (typeof source === "string") return source;
  if (typeof source === "object") {
    if (source?.uri) return source.uri;
    throw new Error("[@react-native-three/fiber] Asset object has no uri.");
  }
  throw new Error("[@react-native-three/fiber] Metro registry id requires a native runtime.");
}

describe("resolveAsset (pure logic)", () => {
  it("passes through a URL string", () => {
    expect(resolveAssetPure("https://example.com/model.glb")).toBe(
      "https://example.com/model.glb",
    );
  });

  it("passes through a relative path string", () => {
    expect(resolveAssetPure("/assets/model.glb")).toBe("/assets/model.glb");
  });

  it("extracts uri from an object", () => {
    expect(resolveAssetPure({ uri: "file:///model.glb" })).toBe(
      "file:///model.glb",
    );
  });

  it("throws on an object with no uri", () => {
    expect(() => resolveAssetPure({} as any)).toThrow("no uri");
  });

  it("throws on a number (Metro registry id, needs native)", () => {
    expect(() => resolveAssetPure(42 as any)).toThrow("native runtime");
  });
});
