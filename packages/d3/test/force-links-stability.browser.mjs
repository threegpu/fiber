// Reports the proposed G5a stability experiment. Never replaces the G5 gate.
process.argv.push("--link-stability");
await import("./force-integrator.browser.mjs");
