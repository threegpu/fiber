// Serve the real Metro export and run the canonical harness without a detached server.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const dist = process.argv.find((arg) => arg.startsWith("--dist="))?.slice(7) ?? join(repo, "apps/example/dist");
const types = { ".js": "application/javascript", ".png": "image/png", ".json": "application/json", ".html": "text/html", ".ttf": "font/ttf" };
const server = createServer(async (request, response) => {
  try {
    const path = new URL(request.url, "http://localhost").pathname;
    let data;
    try { data = await readFile(join(dist, path)); } catch { data = await readFile(join(dist, "index.html")); }
    response.setHeader("Content-Type", types[extname(path)] ?? "text/html");
    response.end(data);
  } catch (error) { response.statusCode = 500; response.end(String(error)); }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
try {
  const child = spawn(process.execPath, [fileURLToPath(new URL("twin.browser.mjs", import.meta.url)), `--url=http://127.0.0.1:${server.address().port}`, ...process.argv.slice(2)], { stdio: "inherit" });
  const timeout = setTimeout(() => child.kill("SIGTERM"), 240_000);
  process.exitCode = await new Promise((done) => child.on("exit", (code) => done(code ?? 1)));
  clearTimeout(timeout);
} finally { await new Promise((done) => server.close(done)); }
