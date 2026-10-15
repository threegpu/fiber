let invocations = 0;

export function stubFor(id) {
  return function define() {
    invocations += 1;
    throw new Error(`helper not vendored: ${id}`);
  };
}

export default stubFor("@d3/color-legend");

export function stubInvocations() {
  return invocations;
}

export function resetStubInvocations() {
  invocations = 0;
}
