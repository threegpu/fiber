// Vite's ?raw import: a module's own source as a string, for the source-guard tests.
// Used instead of node:fs so the library typecheck needs no Node types.
declare module "*?raw" {
  const source: string;
  export default source;
}
