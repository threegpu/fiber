/**
 * The `three` module the rest of the ecosystem sees when this library's Metro
 * helper is active: three's WebGPU build, plus the WebGL-era helpers that
 * build dropped but that three-stdlib (and therefore much of drei) still
 * references at module scope. Without them, importing the drei barrel throws
 * `Cannot read properties of undefined (reading 'clone')` from
 * three-stdlib/objects/Sky.js before a single component renders.
 *
 * UniformsUtils is renderer-agnostic — it deep-copies uniform definition
 * objects — so it is reimplemented here by duck-typing instead of importing
 * three/src internals (which would duplicate module state like
 * ColorManagement into the bundle a second time).
 */
export * from "three/webgpu";

function cloneUniformValue(value) {
  if (value === null || typeof value !== "object") return value;
  if (typeof value.clone === "function") return value.clone();
  if (Array.isArray(value)) return value.map(cloneUniformValue);
  return { ...value };
}

export function cloneUniforms(src) {
  const dst = {};
  for (const u in src) {
    dst[u] = {};
    for (const p in src[u]) {
      dst[u][p] = cloneUniformValue(src[u][p]);
    }
  }
  return dst;
}

export function mergeUniforms(uniforms) {
  const merged = {};
  for (let i = 0; i < uniforms.length; i++) {
    const cloned = cloneUniforms(uniforms[i]);
    for (const key in cloned) merged[key] = cloned[key];
  }
  return merged;
}

export const UniformsUtils = {
  clone: cloneUniforms,
  merge: mergeUniforms,
};
