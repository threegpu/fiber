import { getConsoleFunction, setConsoleFunction } from "three/webgpu";

type ThreeConsole = (
  type: "log" | "warn" | "error",
  message: string,
  ...params: unknown[]
) => void;

let installed = false;

/**
 * three r183 deprecated THREE.Clock in favour of THREE.Timer and warns once
 * per construction (three/src/core/Clock.js). @react-three/fiber builds a
 * Clock per root, so every <Canvas> mount logs the deprecation. Migrating R3F
 * to Timer is upstream's call and premature for its supported three range
 * (Timer only became a core export in r183; R3F peers three >=0.156), so we
 * silence that one benign line here through three's own console hook. Every
 * other three log/warn/error is passed straight through, chaining to any
 * handler already installed.
 *
 * Opt-in and idempotent: call once at app startup, before the first Canvas.
 */
export function silenceDeprecatedThreeWarnings(): void {
  if (installed) return;
  installed = true;

  // getConsoleFunction is typed non-null but defaults to null at runtime.
  const previous = getConsoleFunction() as ThreeConsole | null;

  setConsoleFunction((type, message, ...params) => {
    if (
      type === "warn" &&
      typeof message === "string" &&
      message.includes("Clock: This module has been deprecated")
    ) {
      return;
    }

    if (previous) {
      previous(type, message, ...params);
      return;
    }

    const method =
      type === "warn" ? console.warn : type === "error" ? console.error : console.log;
    method(message, ...params);
  });
}
