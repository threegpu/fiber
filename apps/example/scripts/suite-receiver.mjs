// Receives ONE thread-stall suite report from the phone, saves it, prints a summary, and exits.
//
// The "Run suite" button on /thread-stall POSTs its whole report (summaries and raw frame intervals for
// panels A, B and C) to EXPO_PUBLIC_SUITE_URL. Device samples are evidence for the plan, never repo
// content, so the file goes to a threegpu-measurements folder beside the repo checkout.
//
// Run:  node scripts/suite-receiver.mjs [--port 7777] [--timeout 600] [--out DIR]
// It listens on every interface until ONE valid POST /suite arrives (or the timeout), so run it only
// while you are about to press the button. No auth: it accepts a single bounded JSON body, never reads
// a path from the request, and writes one fixed-pattern file name.
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : fallback;
};
const port = Number(arg("port", 7777));
const timeoutS = Number(arg("timeout", 600));
const outDir = resolve(arg("out", join(dirname(fileURLToPath(import.meta.url)), "../../../../threegpu-measurements")));
const MAX_BYTES = 20 * 1024 * 1024;

const rank = (xs, p) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.max(0, Math.ceil(p * xs.length) - 1)] : null);
const f = (x) => (x === null ? "   -  " : x.toFixed(1).padStart(6));

/** One row per panel and mode, from the raw intervals (not the app's own summary). */
function table(payload) {
  const rows = [];
  for (const [label, key] of [["A  JS-thread Canvas", "panelA"], ["B  UI-runtime raw", "panelB"], ["C  dedicated three.js", "panelC"]]) {
    const raw = payload[key]?.raw;
    if (!raw) { rows.push(`${label}: not in the report`); continue; }
    for (const mode of ["off", "on"]) {
      const xs = raw[mode] ?? [];
      rows.push(`${label.padEnd(22)} stall ${mode.padEnd(3)} n ${String(xs.length).padStart(5)}  p50${f(rank(xs, 0.5))}  p95${f(rank(xs, 0.95))}  max${f(xs.length ? Math.max(...xs) : null)} ms  >=50ms: ${xs.filter((x) => x >= 50).length}`);
    }
  }
  return rows.join("\n");
}

function summarize(payload, file) {
  const s = payload.suite ?? {};
  const lines = [
    `saved ${file}`,
    `suite v${s.version} on ${payload.panelA?.meta?.platform} ${payload.panelA?.meta?.version}, dev=${payload.panelA?.meta?.dev}, bundleMode=${s.bundleMode}, backend=${payload.panelA?.meta?.backend}`,
    `backgrounded during run: ${s.backgrounded}${s.backgrounded ? "   <-- INVALID RUN, repeat it" : ""}`,
    `phases: ${(s.phases ?? []).map((p) => `${p.name} @${((p.at - s.phases[0].at) / 1000).toFixed(0)}s`).join(" | ")}`,
    `stalls of 200 ms that ran: ${payload.panelA?.stallMs?.length ?? "?"}`,
    "",
    table(payload),
  ];
  const ladder = payload.panelCLadder?.lines;
  if (ladder) lines.push("", "panel C ladder:", ...ladder.map((l) => `  ${l.step}: ${l.pass ? "PASS" : "FAIL"} ${l.value}`));
  return lines.join("\n");
}

const server = createServer((req, res) => {
  if (req.method !== "POST" || req.url?.split("?")[0] !== "/suite") {
    res.writeHead(404).end("POST /suite only");
    return;
  }
  const chunks = [];
  let size = 0;
  req.on("data", (c) => {
    size += c.length;
    if (size > MAX_BYTES) { res.writeHead(413).end("too large"); req.destroy(); return; }
    chunks.push(c);
  });
  req.on("end", () => {
    let payload;
    try { payload = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { res.writeHead(400).end("not JSON"); return; }
    if (typeof payload !== "object" || payload === null || !payload.panelA) { res.writeHead(400).end("not a suite report"); return; }
    mkdirSync(outDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-");
    const file = join(outDir, `gpu-motion-suite-${stamp}.json`);
    writeFileSync(file, JSON.stringify(payload));
    res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
    console.log(summarize(payload, file));
    server.close(() => process.exit(0));
    server.closeAllConnections();
  });
});

server.listen(port, "0.0.0.0", () => {
  const ips = Object.values(networkInterfaces()).flat().filter((i) => i && i.family === "IPv4" && !i.internal).map((i) => i.address);
  console.log(`waiting for one suite report: ${ips.map((ip) => `http://${ip}:${port}/suite`).join("  or  ")}`);
  console.log(`saving to ${outDir}; gives up in ${timeoutS} s`);
});
setTimeout(() => { console.error("timed out with no report"); process.exit(1); }, timeoutS * 1000).unref();
