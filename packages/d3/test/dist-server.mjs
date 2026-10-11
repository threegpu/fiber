// Serve apps/example/dist (from `expo export -p web`) on an OS-assigned port, with SPA fallback.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../../../apps/example/dist/", import.meta.url));
const types = { ".js": "application/javascript", ".png": "image/png", ".json": "application/json", ".html": "text/html", ".ttf": "font/ttf", ".css": "text/css" };

export async function startDistServer() {
  const server = createServer(async (request, response) => {
    const path = new URL(request.url, "http://localhost").pathname;
    let data, type;
    try { data = await readFile(join(dist, path)); type = types[extname(path)] ?? "application/octet-stream"; }
    catch { data = await readFile(join(dist, "index.html")); type = "text/html"; }
    response.setHeader("Content-Type", type); response.end(data);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((done) => server.close(done)) };
}
