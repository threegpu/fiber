import { record } from "./helper-stub-count.mjs";

export function stubFor(id) {
  return function define(runtime) {
    record(runtime, id);
    throw new Error(`helper not vendored: ${id}`);
  };
}

export default stubFor("@d3/color-legend");
