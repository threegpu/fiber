// Subpath entry: @react-native-three/fiber/detmath
// Deterministic, cross-engine sim math (fsin/fcos/ftan/fatan/fatan2 + seeded
// RNG) built from only +-*/ and floor — the F1 fix, bit-identical on
// node/V8, Hermes, and JSC. No three, no react, no DOM — safe to import from
// node (headless verify), workers, and worklet runtimes.
export * from "./src/detmath";
