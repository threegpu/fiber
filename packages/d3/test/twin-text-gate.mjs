// Serve the real Metro export and run the canonical harness without a detached server.
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { startDistServer } from "./dist-server.mjs";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const dist = process.argv.find((arg) => arg.startsWith("--dist="))?.slice(7) ?? join(repo, "apps/example/dist");
const server = await startDistServer(dist);
try {
  const child = spawn(process.execPath, [fileURLToPath(new URL("twin.browser.mjs", import.meta.url)), `--url=${server.url}`, ...process.argv.slice(2)], { stdio: "inherit" });
  const timeout = setTimeout(() => child.kill("SIGTERM"), 240_000);
  process.exitCode = await new Promise((done) => child.on("exit", (code) => done(code ?? 1)));
  clearTimeout(timeout);
} finally { await server.close(); }
