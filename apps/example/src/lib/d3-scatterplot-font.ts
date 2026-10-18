import type { FontSource } from "@threegpu/fiber";

/** Example-only Roboto + Noto Symbols atlas. D3's bundled default stays unchanged. */
export const scatterplotFont: FontSource = {
  data: require("./fonts/Scatterplot.json"),
  atlas: require("./fonts/Scatterplot-msdf.png"),
  negate: false,
};
