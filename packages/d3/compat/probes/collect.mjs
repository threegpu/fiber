// Receive one probe run from an app on this machine and save it as runs/<platform>.json.
//   node compat/probes/collect.mjs         listens on 127.0.0.1:9412 until one result arrives
// Loopback only. The Android emulator reaches it as 10.0.2.2. Never a 808x port.

import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PORT = Number(process.env.COLLECT_PORT ?? 9412);
if (PORT >= 8080 && PORT <= 8089) throw new Error("ports 8080-8089 are reserved for other projects");
const PLATFORMS = ["web", "ios", "android"];
const MAX_BYTES = 5_000_000;
const runs = join(dirname(fileURLToPath(import.meta.url)), "runs");
const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type", "access-control-allow-methods": "POST, GET, OPTIONS" };

const server = createServer((req, res) => {
  if (req.method === "OPTIONS") return res.writeHead(204, cors).end();
  if (req.method === "GET") return res.writeHead(200, cors).end("ok");
  if (req.method !== "POST") return res.writeHead(405, cors).end();
  const chunks = [];
  let size = 0;
  req.on("data", (c) => {
    size += c.length;
    if (size > MAX_BYTES) req.destroy();
    else chunks.push(c);
  });
  req.on("end", () => {
    try {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (!PLATFORMS.includes(body.platform) || typeof body.engine !== "string" || typeof body.results !== "object") throw new Error("bad run");
      mkdirSync(runs, { recursive: true });
      writeFileSync(join(runs, `${body.platform}.json`), `${JSON.stringify(body, null, 2)}\n`);
      res.writeHead(200, { ...cors, connection: "close" }).end("saved");
      console.log(`saved runs/${body.platform}.json (${body.engine}, ${Object.keys(body.results).length} modules)`);
      // One result is all we wait for. A browser's keep-alive connection must not hold the process open.
      res.on("finish", () => {
        server.closeAllConnections();
        server.close();
        setTimeout(() => process.exit(0), 200).unref();
      });
    } catch (e) {
      res.writeHead(400, cors).end(String(e.message));
    }
  });
});
server.listen(PORT, "127.0.0.1", () => console.log(`waiting for one probe run on 127.0.0.1:${PORT}`));
setTimeout(() => {
  console.error("no probe run received in 15 minutes");
  process.exit(1);
}, 15 * 60 * 1000).unref();
