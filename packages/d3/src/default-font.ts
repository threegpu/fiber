import type { FontSource } from "@react-native-three/fiber";

/** Metro only evaluates these assets when a D3 document contains text. */
let cached: FontSource | undefined;
export function defaultFont(): FontSource {
  return cached ??= {
    data: require("./fonts/Roboto-Regular.json"),
    atlas: require("./fonts/Roboto-msdf.png"),
    negate: false,
  };
}
