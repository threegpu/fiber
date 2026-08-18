import { describe, it, expect, beforeAll } from "vitest";
import { createElement, useState } from "react";
import { create, act } from "react-test-renderer";
import { definePlugin, PluginScope, Plugin, useChannel, type ChannelValue } from "./plugin";

beforeAll(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
});

const terrainDef = definePlugin({
  name: "terrain",
  provides: { height: { cpu: "fn" } },
});

function ChannelReader({ token }: { token: string }) {
  const channel = useChannel(token);
  return createElement("text", null, channel ? `provider:${channel.provider}` : "null");
}

describe("useChannel re-render", () => {
  it("re-renders when a provider mounts", () => {
    const heightFn = (x: number, z: number) => x + z;
    let setValues: ((v: Record<string, ChannelValue> | null) => void) | undefined;

    function Controller() {
      const [values, _setValues] = useState<Record<string, ChannelValue> | null>(null);
      setValues = _setValues;
      return createElement(
        PluginScope,
        null,
        values
          ? createElement(Plugin, { def: terrainDef, values })
          : null,
        createElement(ChannelReader, { token: "height" }),
      );
    }

    let root: ReturnType<typeof create>;
    act(() => {
      root = create(createElement(Controller));
    });

    const before = root!.root.findByType("text" as any);
    expect(before.children).toEqual(["null"]);

    act(() => {
      setValues!({ height: { cpu: heightFn } });
    });

    const after = root!.root.findByType("text" as any);
    expect(after.children).toEqual(["provider:terrain"]);
  });

  it("re-renders when a provider unmounts", () => {
    const heightFn = () => 0;
    let setShow: ((v: boolean) => void) | undefined;

    function Controller() {
      const [show, _setShow] = useState(true);
      setShow = _setShow;
      return createElement(
        PluginScope,
        null,
        show
          ? createElement(Plugin, { def: terrainDef, values: { height: { cpu: heightFn } } })
          : null,
        createElement(ChannelReader, { token: "height" }),
      );
    }

    let root: ReturnType<typeof create>;
    act(() => {
      root = create(createElement(Controller));
    });

    const before = root!.root.findByType("text" as any);
    expect(before.children).toEqual(["provider:terrain"]);

    act(() => {
      setShow!(false);
    });

    const after = root!.root.findByType("text" as any);
    expect(after.children).toEqual(["null"]);
  });
});
