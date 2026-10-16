// Permission comes only from this REVIEWED LIST and parseHelperSpecifier’s strict literal grammar.
// A notebook supplies a candidate literal; nothing generated can add to HELPER_POLICY.
export const HELPER_POLICY = Object.freeze(["@d3/color-legend"]);

export function parseHelperSpecifier(spec) {
  if (typeof spec !== "string") return undefined;
  // Unlike $, this end assertion also refuses a final line terminator.
  const match = /^\/(@[a-z0-9]+(?:-[a-z0-9]+)*\/[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[1-9][0-9]*)?)\.js\?v=4&resolutions=[0-9a-f]+@[1-9][0-9]*(?![\s\S])/.exec(spec);
  return match?.[1];
}

export function helperFor(map, spec) {
  if (!Object.hasOwn(map, spec)) return undefined;
  const name = map[spec];
  return parseHelperSpecifier(spec) === name && HELPER_POLICY.includes(name) ? name : undefined;
}
