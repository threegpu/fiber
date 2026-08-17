/**
 * The most recently initialized renderer. KTX2Loader needs a renderer to
 * pick a transcode target the GPU accepts; useGLTF has no renderer in scope,
 * but Canvas always initializes one before children render (configure is
 * awaited before the R3F root renders), so this is safe to read from loaders.
 */
let lastRenderer: unknown = null;

export function setLastRenderer(renderer: unknown) {
  lastRenderer = renderer;
}

export function getLastRenderer(): unknown {
  return lastRenderer;
}
