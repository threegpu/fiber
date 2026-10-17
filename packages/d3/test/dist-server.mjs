// Serve an example export on a loopback, OS-assigned port.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../../../apps/example/dist/", import.meta.url));
const types = { ".js": "application/javascript", ".png": "image/png", ".json": "application/json", ".html": "text/html", ".ttf": "font/ttf", ".css": "text/css" };

export function resolveDistFile(root, urlPath) {
  root = resolve(root);
  const fallback = join(root, "index.html");
  let path;
  try { path = decodeURIComponent(urlPath); } catch { return fallback; }
  if (path.includes("\0")) return fallback;
  const file = resolve(root, `./${path}`);
  if (!file.startsWith(root + sep)) return fallback;
  return [file, `${file}.html`, join(file, "index.html")]
    .find((candidate) => existsSync(candidate) && statSync(candidate).isFile()) ?? fallback;
}

export async function startDistServer(root = dist) {
  const server = createServer(async (request, response) => {
    try {
      const path = new URL(request.url, "http://localhost").pathname;
      const file = resolveDistFile(root, path);
      const data = await readFile(file);
      response.setHeader("Content-Type", types[extname(file)] ?? "application/octet-stream");
      response.end(data);
    } catch (error) {
      response.statusCode = 500;
      response.end(String(error));
    }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((done) => server.close(done)) };
}
