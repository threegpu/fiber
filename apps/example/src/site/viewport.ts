import { WORLD_WIDTH } from "./chart";

export type StageRegion = {
  left: number;
  top: number;
  width: number;
  height: number;
};

/** Keep scene coordinates aligned with an HTML stage inside a fixed viewport canvas. */
export function stagePlacement(
  region: StageRegion,
  viewport: { width: number; height: number },
) {
  const unit = WORLD_WIDTH / viewport.width;
  return {
    x: (region.left + region.width / 2 - viewport.width / 2) * unit,
    y: (viewport.height / 2 - region.top - region.height / 2) * unit,
    scale: region.width / viewport.width,
  };
}
