// G5 arithmetic/topology check. Reports original trajectory failures as well.
// Solver usefulness and all public claims remain separate gates.
process.argv.push("--link-kernel");
await import("./force-integrator.browser.mjs");
