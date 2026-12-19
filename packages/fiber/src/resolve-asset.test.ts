import { beforeEach, describe, expect, it, vi } from "vitest";

// The real resolveAsset, with only what cannot load in Node replaced. `image` stands for react-native's Image:
// native has resolveAssetSource, react-native-web does not.
const image = vi.hoisted(() => ({}) as { resolveAssetSource?: (id: number) => { uri?: string } | null });
vi.mock("react-native", () => ({ Image: image }));
vi.mock("@react-three/fiber", () => ({ useLoader: Object.assign(() => {}, { preload() {}, clear() {} }) }));
vi.mock("three/addons/loaders/GLTFLoader.js", () => ({ GLTFLoader: class {} }));
vi.mock("./polyfills", () => ({}));
vi.mock("./draco", () => ({ getDRACOLoader: () => null }));
vi.mock("./ktx2", () => ({ getKTX2Loader: () => null }));

import { resolveAsset } from "./loaders";

describe("resolveAsset", () => {
  beforeEach(() => {
    delete image.resolveAssetSource;
  });

  it("returns a URL or path string unchanged", () => {
    expect(resolveAsset("https://example.com/model.glb")).toBe("https://example.com/model.glb");
    expect(resolveAsset("/assets/model.glb")).toBe("/assets/model.glb");
  });

  it("takes uri from an object", () => {
    expect(resolveAsset({ uri: "file:///model.glb" })).toBe("file:///model.glb");
  });

  it("takes the default export of a module object, as Vite gives for require() of an asset", () => {
    expect(resolveAsset({ default: "/assets/font.png" })).toBe("/assets/font.png");
  });

  it("resolves a numeric id through react-native's registry, also inside a module object", () => {
    image.resolveAssetSource = (id) => ({ uri: `asset://${id}` });
    expect(resolveAsset(42)).toBe("asset://42");
    expect(resolveAsset({ default: 42 })).toBe("asset://42");
  });

  it("refuses an object with neither, and an id the registry does not know", () => {
    expect(() => resolveAsset({} as never)).toThrow("no uri");
    image.resolveAssetSource = () => null;
    expect(() => resolveAsset(7)).toThrow("Could not resolve asset");
  });
});
