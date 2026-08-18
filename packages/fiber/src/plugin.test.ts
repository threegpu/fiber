import { describe, it, expect } from "vitest";
import { definePlugin, PluginRegistry } from "./plugin";

describe("definePlugin", () => {
  it("returns a PluginDef with name and channel declarations", () => {
    const def = definePlugin({
      name: "terrain",
      provides: {
        height: { cpu: "(x, z) => number", required: true },
        normal: { cpu: "(x, z) => Vector3" },
      },
      consumes: { wind: { optional: true } },
      renderPass: "opaque",
      renderOrder: 2,
    });

    expect(def.name).toBe("terrain");
    expect(def.provides.height.required).toBe(true);
    expect(def.provides.normal.required).toBeUndefined();
    expect(def.consumes.wind.optional).toBe(true);
    expect(def.renderPass).toBe("opaque");
    expect(def.renderOrder).toBe(2);
  });

  it("normalizes boolean consumes to ConsumeDeclaration", () => {
    const def = definePlugin({
      name: "grass",
      provides: {},
      consumes: { height: true, wind: false },
    });

    expect(def.consumes.height.optional).toBe(false);
    expect(def.consumes.wind.optional).toBe(true);
  });

  it("defaults renderOrder to 0", () => {
    const def = definePlugin({ name: "test", provides: {} });
    expect(def.renderOrder).toBe(0);
  });

  it("bind() returns an instance with def and values", () => {
    const heightFn = (x: number, z: number) => x + z;
    const def = definePlugin({
      name: "terrain",
      provides: { height: { cpu: "fn" } },
    });

    const instance = def.bind({ height: { cpu: heightFn } });

    expect(instance.def).toBe(def);
    expect(instance.values.height.cpu).toBe(heightFn);
  });
});

describe("PluginRegistry", () => {
  const terrainDef = definePlugin({
    name: "terrain",
    provides: {
      height: { cpu: "fn", required: true },
      normal: { cpu: "fn" },
    },
  });

  const windDef = definePlugin({
    name: "wind",
    provides: { wind: { cpu: "fn", node: "Node" } },
  });

  const heightFn = (x: number, z: number) => x * 0.1 + z * 0.2;
  const normalFn = () => ({ x: 0, y: 1, z: 0 });
  const windCpu = () => ({ direction: [1, 0], strength: 0.5 });
  const windNode = { type: "tsl-node" };

  function makeTerrain() {
    return terrainDef.bind({
      height: { cpu: heightFn },
      normal: { cpu: normalFn },
    });
  }

  function makeWind() {
    return windDef.bind({
      wind: { cpu: windCpu, node: windNode },
    });
  }

  it("registers a plugin and resolves its channels", () => {
    const registry = new PluginRegistry();
    registry.register(makeTerrain());

    const height = registry.resolve("height");
    expect(height).not.toBeNull();
    expect(height!.cpu).toBe(heightFn);
    expect(height!.provider).toBe("terrain");
  });

  it("resolves channels with both cpu and node views", () => {
    const registry = new PluginRegistry();
    registry.register(makeWind());

    const wind = registry.resolve("wind");
    expect(wind).not.toBeNull();
    expect(wind!.cpu).toBe(windCpu);
    expect(wind!.node).toBe(windNode);
    expect(wind!.provider).toBe("wind");
  });

  it("returns null for unregistered optional channel", () => {
    const registry = new PluginRegistry();
    const result = registry.resolve("height");
    expect(result).toBeNull();
  });

  it("throws for unregistered required channel", () => {
    const registry = new PluginRegistry();
    expect(() => registry.resolve("height", { required: true })).toThrow(
      /Required channel "height" has no provider/,
    );
  });

  it("throws on duplicate token from different plugins", () => {
    const registry = new PluginRegistry();
    registry.register(makeTerrain());

    const planetDef = definePlugin({
      name: "planet",
      provides: { height: { cpu: "fn" } },
    });
    const planet = planetDef.bind({ height: { cpu: () => 0 } });

    expect(() => registry.register(planet)).toThrow(
      /Plugin "planet" provides "height" but "terrain" already provides it/,
    );
  });

  it("allows re-registering same plugin name (replaces)", () => {
    const registry = new PluginRegistry();
    const t1 = makeTerrain();
    registry.register(t1);

    const newHeightFn = () => 99;
    registry.unregister(t1);
    const t2 = terrainDef.bind({
      height: { cpu: newHeightFn },
      normal: { cpu: normalFn },
    });
    registry.register(t2);

    const height = registry.resolve("height");
    expect(height!.cpu).toBe(newHeightFn);
  });

  it("unregister removes channels and allows new provider", () => {
    const registry = new PluginRegistry();
    const terrain = makeTerrain();
    registry.register(terrain);
    registry.unregister(terrain);

    expect(registry.resolve("height")).toBeNull();

    const planetDef = definePlugin({
      name: "planet",
      provides: { height: { cpu: "fn" } },
    });
    const planet = planetDef.bind({ height: { cpu: () => 42 } });
    registry.register(planet);

    const height = registry.resolve("height");
    expect(height!.provider).toBe("planet");
  });

  it("bumps version on register and unregister", () => {
    const registry = new PluginRegistry();
    const v0 = registry.getVersion();

    registry.register(makeTerrain());
    const v1 = registry.getVersion();
    expect(v1).toBeGreaterThan(v0);

    const wind = makeWind();
    registry.register(wind);
    const v2 = registry.getVersion();
    expect(v2).toBeGreaterThan(v1);

    registry.unregister(wind);
    const v3 = registry.getVersion();
    expect(v3).toBeGreaterThan(v2);
  });

  it("from: pin resolves from a specific provider", () => {
    const registry = new PluginRegistry();
    registry.register(makeTerrain());

    const result = registry.resolve("height", { from: "terrain" });
    expect(result).not.toBeNull();
    expect(result!.provider).toBe("terrain");
  });

  it("from: pin returns null when pinned provider is not registered", () => {
    const registry = new PluginRegistry();
    registry.register(makeTerrain());

    const result = registry.resolve("height", { from: "planet" });
    expect(result).toBeNull();
  });

  it("from: pin throws when required and pinned provider missing", () => {
    const registry = new PluginRegistry();
    expect(() =>
      registry.resolve("height", { from: "planet", required: true }),
    ).toThrow(/pinned to "planet" but that plugin is not registered/);
  });

  it("subscribe notifies on register and unregister", () => {
    const registry = new PluginRegistry();
    let count = 0;
    registry.subscribe(() => count++);

    registry.register(makeTerrain());
    expect(count).toBe(1);

    const wind = makeWind();
    registry.register(wind);
    expect(count).toBe(2);

    registry.unregister(wind);
    expect(count).toBe(3);
  });

  it("unsubscribe stops notifications", () => {
    const registry = new PluginRegistry();
    let count = 0;
    const unsub = registry.subscribe(() => count++);

    registry.register(makeTerrain());
    expect(count).toBe(1);

    unsub();
    registry.register(makeWind());
    expect(count).toBe(1);
  });

  it("unregister is a no-op for unknown instance", () => {
    const registry = new PluginRegistry();
    const terrain = makeTerrain();
    const v0 = registry.getVersion();
    registry.unregister(terrain);
    expect(registry.getVersion()).toBe(v0);
  });

  it("throws on same-name concurrent register (F3)", () => {
    const registry = new PluginRegistry();
    registry.register(makeTerrain());

    expect(() => registry.register(makeTerrain())).toThrow(
      /Plugin "terrain" is already registered/,
    );
  });

  it("required throw in subscriber does not halt other listeners (F4)", () => {
    const registry = new PluginRegistry();
    const terrain = makeTerrain();
    registry.register(terrain);

    let listenerACalled = false;
    let listenerBCalled = false;

    registry.subscribe(() => {
      listenerACalled = true;
    });
    registry.subscribe(() => {
      listenerBCalled = true;
    });

    registry.unregister(terrain);
    expect(listenerACalled).toBe(true);
    expect(listenerBCalled).toBe(true);
  });
});
