// The /drei route loads these with import() and shows a message when they are absent, so the
// example does not declare them. Without a declaration, tsc fails on the unresolved specifiers.
// Untyped on purpose: whoever installs them gets a working route, and the route reads them as any.
declare module "@react-three/drei";
declare module "koota";
declare module "maath/easing";
