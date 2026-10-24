import { CHART_WIDTH, WORLD_WIDTH } from "./chart";

/** The stage has 5% horizontal padding and 64 px above and 144 px below it for a fully pried mark. */
export function stageViewport(canvas: { width: number; height: number }) {
  const width = canvas.width / 1.1;
  const zoom = width / WORLD_WIDTH;
  return {
    width,
    height: canvas.height - 208,
    zoom,
    cameraY: -40 / zoom,
    viewBox: [
      -CHART_WIDTH * 0.05,
      (-64 * CHART_WIDTH) / width,
      CHART_WIDTH * 1.1,
      (canvas.height * CHART_WIDTH) / width,
    ],
  };
}
