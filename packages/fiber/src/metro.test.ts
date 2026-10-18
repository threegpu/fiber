import { describe, expect, it } from "vitest";
// @ts-expect-error CommonJS Metro helper without type declarations
import { withThreeFiber } from "../metro.js";

const threeCompat = decodeURIComponent(new URL("../three-compat.js", import.meta.url).pathname);

// An isolated install (pnpm) where the app depends on `threegpu` only: the app's own
// context cannot see the nested @threegpu/fiber, but can resolve absolute paths.
function isolatedApp() {
  const asked: string[] = [];
  const resolveRequest = (_ctx: unknown, name: string) => {
    asked.push(name);
    if (name.startsWith("/")) return { type: "sourceFile", filePath: name };
    throw new Error(`Unable to resolve ${name} from the app`);
  };
  return { asked, context: { resolveRequest } };
}

describe("withThreeFiber resolver", () => {
  it("resolves `three` to fiber's own three-compat.js even when the app cannot see @threegpu/fiber", () => {
    const config = withThreeFiber({ resolver: { assetExts: [] } });
    const app = isolatedApp();
    expect(config.resolver.resolveRequest(app.context, "three", "ios")).toEqual({ type: "sourceFile", filePath: threeCompat });
  });

  it("still sends the request through a resolver configured before it", () => {
    const app = isolatedApp();
    const config = withThreeFiber({ resolver: { assetExts: [], resolveRequest: app.context.resolveRequest } });
    config.resolver.resolveRequest({}, "three", "web");
    expect(app.asked).toEqual([threeCompat]);
  });
});
