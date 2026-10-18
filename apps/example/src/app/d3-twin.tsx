import { Suspense, useEffect, useRef, type CSSProperties } from "react";
import { useLocalSearchParams } from "expo-router";
import { Platform, Text } from "react-native";
import { ClientOnly } from "../components/client-only";
import { useFrame } from "@react-three/fiber";
import { Canvas, useTexture } from "@react-native-three/fiber";
import { D3 } from "@react-native-three/d3";
import { defaultFont } from "../../../../packages/d3/src/default-font";
import { scatterplotFont } from "../lib/d3-scatterplot-font";
import { gpuTextBounds, svgTextBounds, isolateTwinLayer, type TwinLayer, type TwinTextBounds } from "../lib/d3-twin-text";
import {
  drawTwinFixture,
  exampleSize,
  TWIN_HEIGHT,
  TWIN_WIDTH,
  twinFixture,
  type TwinFixtureName,
} from "../lib/d3-twin-fixtures";
import { isNotebookFixture, notebookNeedsArrowFont, runNotebookFixture, publishNotebookResult, notebookFailure, type NotebookRun } from "../lib/d3-notebook-fixture";

type TwinTarget = "svg" | "gpu";
// The scatterplot labels include "\u2192", which needs the symbols face. A notebook says so itself (its recorded glyphs).
const needsArrowFont = (fixture: string) => fixture === "scatterplot" || notebookNeedsArrowFont(fixture);
// While a notebook is still running, frames must not count toward readiness.
let notebookPending = false;
let notebookRun: NotebookRun | undefined;
type TwinFontProof = { family: string; faces: { source: string; sha256: string; status: string; unicodeRange: string }[]; textFamilies: string[] };

// Use the same source bytes as D11, with the explicit scatter atlas's arrow source.
async function loadReferenceFont(fixture: TwinFixtureName): Promise<TwinFontProof> {
  const sources = [
    { source: "Roboto-Regular.ttf", url: require("../../../../packages/d3/test/fonts/Roboto-Regular.ttf") as string,
      sha256: "56a45233d29f11b4dfb86d248e921939d115778f87325e7ae8cc108383d6664d", unicodeRange: "U+0-10FFFF" },
    ...(needsArrowFont(fixture) ? [{ source: "NotoSansSymbols-Regular.ttf", url: require("../../../../packages/d3/test/scatterplot-font/NotoSansSymbols-Regular.ttf") as string,
      sha256: "8f02f31959bbdf6061547a188248e13f84dc5fdd940326ec494675f453f072bb", unicodeRange: "U+2192" }] : []),
  ];
  const faces = await Promise.all(sources.map(async ({ source, url, sha256, unicodeRange }) => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${source}: HTTP ${response.status}`);
    const bytes = await response.arrayBuffer();
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (value) => value.toString(16).padStart(2, "0")).join("");
    if (digest !== sha256) throw new Error(`${source}: source bytes differ from the pinned atlas source`);
    const face = new FontFace("D3Proof", bytes, { unicodeRange });
    await face.load(); document.fonts.add(face);
    return { source, sha256: digest, status: face.status, unicodeRange };
  }));
  return { family: "D3Proof", faces, textFamilies: [] };
}

// One line per page load, logged right after the trusted publish. The twin collector folds these, not the
// globals: page code can reset a global before it is read, but it cannot take back a logged line.
function announceTwin(fixture: string, target: TwinTarget, layer: TwinLayer, ok: boolean, error: string | undefined, helperStubs: string[]) {
  console.log(`D3TWIN ${JSON.stringify({ fixture, target, layer, ok, ...(error === undefined ? {} : { error }), helperStubs })}`);
}

function readTarget(value: string | string[] | undefined): TwinTarget {
  return value === "svg" ? "svg" : "gpu";
}

function SvgTwin({ fixture, layer }: { fixture: TwinFixtureName; layer: TwinLayer }) {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = host.current;
    if (!container) return;
    let cancelled = false;
    let run: NotebookRun | undefined;
    window.__d3TwinReady = false;
    window.__d3TwinFontProof = undefined;
    window.__d3TwinFontError = undefined;
    window.__d3TwinHelperStubs = [];
    const render = async () => {
      const fontProof = await loadReferenceFont(fixture);
      if (cancelled) return;
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("width", String(TWIN_WIDTH));
      svg.setAttribute("height", String(TWIN_HEIGHT));
      svg.setAttribute("viewBox", `0 0 ${TWIN_WIDTH} ${TWIN_HEIGHT}`);
      svg.style.display = "block";
      svg.style.background = "white";
      container.replaceChildren(svg);
      if (isNotebookFixture(fixture)) {
        run = await runNotebookFixture(fixture, svg, document);
        if (cancelled) { run.dispose(); return; }
      } else drawTwinFixture(fixture, svg);
      // Draws may set root dimensions or height:auto. Both surfaces use the capture viewport.
      svg.setAttribute("width", String(TWIN_WIDTH));
      svg.setAttribute("height", String(TWIN_HEIGHT));
      svg.style.width = `${TWIN_WIDTH}px`;
      svg.style.height = `${TWIN_HEIGHT}px`;
      // d3-axis sets sans-serif on each axis group; root inheritance alone cannot
      // pin those labels. Set the proof family after the unmodified chart draws.
      for (const text of svg.querySelectorAll("text")) text.style.fontFamily = fontProof.family;
      await document.fonts.load(`10px ${fontProof.family}`, needsArrowFont(fixture) ? "0123456789→" : "0123456789↑");
      if (cancelled) return;
      fontProof.textFamilies = Array.from(svg.querySelectorAll("text"), (text) => getComputedStyle(text).fontFamily);
      window.__d3TwinFontProof = fontProof;
      window.__d3TwinTextBounds = svgTextBounds(svg, container);
      isolateTwinLayer(svg, layer);
      publishNotebookResult(run, (result) => {
        window.__d3TwinHelperStubs = result.helperStubs;
        if (result.error) window.__d3TwinFontError = result.error;
        else window.__d3TwinReady = true;
        announceTwin(fixture, "svg", layer, !result.error, result.error, result.helperStubs);
      });
    };
    void render().catch((error: Error) => {
      if (cancelled) return;
      const failure = notebookFailure(error);
      publishNotebookResult(run, (result) => {
        const helperStubs = [...new Set([...failure.helperStubs, ...result.helperStubs])];
        const message = result.error ?? failure.error;
        window.__d3TwinHelperStubs = helperStubs;
        window.__d3TwinFontError = message;
        announceTwin(fixture, "svg", layer, false, message, helperStubs);
      });
    });
    return () => {
      cancelled = true;
      run?.dispose();
      window.__d3TwinReady = false;
      container.replaceChildren();
    };
  }, [fixture, layer]);

  return <div ref={host} style={captureStyle} />;
}

// D3 loads its font atlas behind its own Suspense boundary, so frames keep running
// while glyphs are missing. Hold readiness until the atlas is in the loader cache
// (D3 reads the same source), then count frames for the overlay to register and draw.
function ReadySignal({ font, fixture, layer }: { font: { atlas: Parameters<typeof useTexture>[0] }; fixture: TwinFixtureName; layer: TwinLayer }) {
  useTexture(font.atlas);
  return <FrameCount fixture={fixture} layer={layer} />;
}

function FrameCount({ fixture, layer }: { fixture: TwinFixtureName; layer: TwinLayer }) {
  const frames = useRef(0);

  useFrame(() => {
    if (notebookPending) { frames.current = 0; return; }
    frames.current++;
    if (frames.current > 2 && !window.__d3TwinReady && !window.__d3TwinFontError) {
      publishNotebookResult(notebookRun, (result) => {
        window.__d3TwinHelperStubs = result.helperStubs;
        if (result.error) window.__d3TwinFontError = result.error;
        else window.__d3TwinReady = true;
        announceTwin(fixture, "gpu", layer, !result.error, result.error, result.helperStubs);
      });
    }
  });
  return null;
}

function GpuTwin({ fixture, layer }: { fixture: TwinFixtureName; layer: TwinLayer }) {
  const size = exampleSize(fixture);
  useEffect(() => {
    window.__d3TwinReady = false;
    window.__d3TwinFontError = undefined;
    window.__d3TwinHelperStubs = [];
  }, [fixture]);

  return (
    <Canvas
      flat
      dpr={[1, 1]}
      style={canvasStyle}
    >
      <color attach="background" args={["white"]} />
      <D3 width={size.width} height={size.height} font={needsArrowFont(fixture) ? scatterplotFont : undefined} draw={(svg) => {
        if (isNotebookFixture(fixture)) {
          let cancelled = false;
          let run: NotebookRun | undefined;
          notebookPending = true;
          notebookRun = undefined;
          const fontKind = needsArrowFont(fixture) ? "scatterplot" : "bar-chart";
          runNotebookFixture(fixture, svg, svg.ownerDocument).then((finished) => {
            if (cancelled) { finished.dispose(); return; }
            run = finished;
            notebookRun = finished;
            window.__d3TwinTextBounds = gpuTextBounds(svg, fontKind, TWIN_WIDTH, TWIN_HEIGHT);
            isolateTwinLayer(svg, layer);
            notebookPending = false;
          }).catch((error: Error) => {
            if (cancelled) return;
            const failure = notebookFailure(error);
            publishNotebookResult(run, (result) => {
              const helperStubs = [...new Set([...failure.helperStubs, ...result.helperStubs])];
              const message = result.error ?? failure.error;
              window.__d3TwinHelperStubs = helperStubs;
              window.__d3TwinFontError = message;
              announceTwin(fixture, "gpu", layer, false, message, helperStubs);
            });
          });
          return () => { cancelled = true; notebookPending = false; if (notebookRun === run) notebookRun = undefined; run?.dispose(); };
        }
        notebookRun = undefined;
        drawTwinFixture(fixture, svg);
        window.__d3TwinTextBounds = gpuTextBounds(svg, fixture, TWIN_WIDTH, TWIN_HEIGHT);
        isolateTwinLayer(svg, layer);
      }} />
      <Suspense fallback={null}><ReadySignal font={needsArrowFont(fixture) ? scatterplotFont : defaultFont()} fixture={fixture} layer={layer} /></Suspense>
    </Canvas>
  );
}

const captureStyle: CSSProperties = { width: TWIN_WIDTH, height: TWIN_HEIGHT, minWidth: TWIN_WIDTH, minHeight: TWIN_HEIGHT, display: "block", background: "white" };
const canvasStyle = { width: TWIN_WIDTH, height: TWIN_HEIGHT, backgroundColor: "white" } as const;

declare global {
  interface Window {
    __d3TwinReady?: boolean;
    __d3TwinTextBounds?: TwinTextBounds[];
    __d3TwinFontProof?: TwinFontProof;
    __d3TwinFontError?: string;
    __d3TwinHelperStubs?: string[];
  }
}

export default function D3TwinRoute() {
  return <ClientOnly fallback={null}><D3TwinContent /></ClientOnly>;
}

function D3TwinContent() {
  const { fixture: fixtureParameter, target: targetParameter, layer: layerParameter } = useLocalSearchParams<{
    fixture?: string | string[];
    target?: string | string[];
    layer?: string;
  }>();
  const fixture = twinFixture(Array.isArray(fixtureParameter) ? fixtureParameter[0] : fixtureParameter);
  const target = readTarget(targetParameter);
  const layer: TwinLayer = layerParameter === "text" || layerParameter === "geometry" ? layerParameter : "all";

  if (Platform.OS !== "web") return <Text>D3 twin rendering is web-only.</Text>;

  return (
    <div id="d3-twin-capture" style={captureStyle}>
      {target === "svg" ? <SvgTwin fixture={fixture} layer={layer} /> : <GpuTwin fixture={fixture} layer={layer} />}
    </div>
  );
}
