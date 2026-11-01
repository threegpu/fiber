import { CHART_WIDTH, WORLD_WIDTH } from "./chart";

/** CSS bounds, camera, D3 viewBox and visibility use the same measured overhang. */
export const STAGE_PADDING = { top: 64, bottom: 144, side: 0.05 } as const;
export function stageViewport(canvas: { width: number; height: number }) {
  const width = canvas.width / (1 + 2 * STAGE_PADDING.side);
  const zoom = width / WORLD_WIDTH;
  return {
    width,
    height: canvas.height - STAGE_PADDING.top - STAGE_PADDING.bottom,
    zoom,
    cameraY: (STAGE_PADDING.top - STAGE_PADDING.bottom) / 2 / zoom,
    viewBox: [
      -CHART_WIDTH * STAGE_PADDING.side,
      (-STAGE_PADDING.top * CHART_WIDTH) / width,
      CHART_WIDTH * (1 + 2 * STAGE_PADDING.side),
      (canvas.height * CHART_WIDTH) / width,
    ],
  };
}
