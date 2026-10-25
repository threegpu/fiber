// G5's original trajectory gate. It remains failing until its criteria are met
// or a revised plan is approved. A core integration-only run cannot satisfy it.
process.argv.push("--links");
await import("./force-integrator.browser.mjs");
