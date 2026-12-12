/** DOM-only shading. It also runs when motion or WebGPU is unavailable. */
export function readingVeilOpacity(scrollPixels: number, viewportHeight: number) {
  const t = Math.max(0, Math.min(1, scrollPixels / Math.max(1, viewportHeight * 0.32)));
  return 0.9 * t * t * (3 - 2 * t);
}

/** How much of the hero shade the scene needs: none in dark space, all of it once a sun or daylight is up. */
export function sceneShade(scene: { atmosphere: number; planets: number }) {
  return Math.max(scene.atmosphere, scene.planets * 0.96);
}
