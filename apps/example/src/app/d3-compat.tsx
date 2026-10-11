import React from "react";
import { Platform, ScrollView, Text } from "react-native";
// Plain ESM, shared with the Node golden run in packages/d3/compat. No types.
// @ts-ignore
import { runProbes } from "../../../../packages/d3/compat/probes/harness.mjs";

// Runs every d3 module probe on this platform and posts the result to the local collector
// (packages/d3/compat/probes/collect.mjs). The android emulator reaches the host as 10.0.2.2.
const COLLECTOR = `http://${Platform.OS === "android" ? "10.0.2.2" : "localhost"}:9412/result`;

function engineName(): string {
  const hermes = (globalThis as { HermesInternal?: { getRuntimeProperties?: () => Record<string, string> } }).HermesInternal;
  const props = hermes?.getRuntimeProperties?.();
  if (props) return `hermes ${props["OSS Release Version"] ?? "?"} ${props.Build ?? ""} (${Platform.OS} ${Platform.Version})`.trim();
  return Platform.OS === "web" ? `${navigator.userAgent}` : `unknown (${Platform.OS})`;
}

let started = false;

export default function D3Compat() {
  const [lines, setLines] = React.useState<string[]>(["starting"]);
  React.useEffect(() => {
    if (started) return;
    started = true;
    const log = (line: string) => setLines((l) => [...l, line]);
    (async () => {
      try {
        const results = await runProbes();
        const modules = Object.keys(results).length;
        const cases = Object.values(results as Record<string, object>).reduce((n, c) => n + Object.keys(c).length, 0);
        const failed = Object.entries(results as Record<string, Record<string, unknown>>).flatMap(([m, c]) =>
          Object.entries(c).filter(([, v]) => v && typeof v === "object" && "error" in v).map(([k, v]) => `${m}/${k}: ${(v as { error: string }).error}`),
        );
        log(`ran ${cases} cases in ${modules} modules; ${failed.length} threw`);
        failed.forEach(log);
        const body = JSON.stringify({ platform: Platform.OS === "ios" || Platform.OS === "android" ? Platform.OS : "web", engine: engineName(), results });
        const res = await fetch(COLLECTOR, { method: "POST", body });
        log(`collector: ${res.status} ${await res.text()}`);
      } catch (e) {
        log(`failed: ${String((e as Error)?.message ?? e)}`);
      }
    })();
  }, []);
  return (
    <ScrollView contentContainerStyle={{ padding: 24, paddingTop: 96 }}>
      <Text testID="d3-compat-status" style={{ fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }), fontSize: 13 }}>
        {lines.join("\n")}
      </Text>
    </ScrollView>
  );
}
