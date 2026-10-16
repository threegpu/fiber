// Capabilities of loader.mjs, checked against the real Observable runtime in runner-profile.test.ts.
import { createHash } from "node:crypto";
import { REQUIRE_ALLOWLIST } from "./loader.mjs";

export const KNOWN_UNAVAILABLE_NAMES = Object.freeze(["Inputs", "Plot", "Generators", "html", "DOM", "svg", "Mutable", "topojson", "now"]);
export const RUNNER_PROFILE = Object.freeze({
  providedNames: Object.freeze(["d3", "width", "md", "require", "FileAttachment"]),
  runtimeBuiltins: Object.freeze(["@variable", "invalidation", "visibility"]),
  fileAttachmentMethods: Object.freeze(["url", "arrayBuffer", "text", "json", "csv", "tsv"]),
  requireAllowlist: REQUIRE_ALLOWLIST,
});

export function fingerprintProfile(profile) {
  return createHash("sha256").update(JSON.stringify({
    providedNames: profile.providedNames,
    runtimeBuiltins: profile.runtimeBuiltins,
    fileAttachmentMethods: profile.fileAttachmentMethods,
    requireAllowlist: profile.requireAllowlist,
  })).digest("hex");
}
export const profileFingerprint = fingerprintProfile(RUNNER_PROFILE);
