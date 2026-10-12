import { Platform } from "react-native";

// <Canvas>'s native wrapper defaults to flex: 1, so a fixed-size chart canvas
// needs flex: 0 there for width and height to apply. On web the style goes to
// a plain div, where CSS expands flex: 0 to "0 1 0%", and that 0% flex-basis
// beats height: the wrapper is 0px tall and nothing draws. Web has no flex
// default to override.
export const fixedSizeCanvas = Platform.select({ web: {}, default: { flex: 0 } });
