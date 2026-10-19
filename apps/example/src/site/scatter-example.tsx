import { WebAnchor } from "./link";
import { Link } from "expo-router";
import { SiteShell } from "./shell";
import { ScatterDemo } from "./scatter-demo";
import { SourcePanel } from "./source-panel";

export default function ScatterplotPage() {
  return (
    <SiteShell
      active="examples"
      title="Scatterplot"
      description="Explore a live D3 scatterplot on WebGPU. Change its data, inspect the source and learn how it works."
    >
      <div className="sg-breadcrumb">
        <Link href="/examples" asChild>
          <WebAnchor>Examples</WebAnchor>
        </Link>
        <span>/</span>
        <span>Data visualization</span>
      </div>
      <div className="sg-example-heading">
        <div>
          <p className="sg-kicker">D3, IN A DIFFERENT DIMENSION</p>
          <h1>
            Same D3.
            <br />
            <span>A new canvas.</span>
          </h1>
          <p className="sg-lede">
            Scales, selections, axes and data joins.
            <br />
            Drawn on your GPU, ready for React Native.
          </p>
        </div>
        <div className="sg-example-facts">
          <span>
            RENDERER <b>WebGPU</b>
          </span>
          <span>
            LIBRARY <b>@threegpu/d3</b>
          </span>
          <span>
            DATA <b>Synthetic</b>
          </span>
        </div>
      </div>
      <ScatterDemo />
      <div className="sg-example-about">
        <div>
          <p className="sg-kicker">WHAT YOU’RE SEEING</p>
          <h2>
            A familiar chart.
            <br />A different path to the screen.
          </h2>
        </div>
        <div>
          <p>
            The chart uses Mike Bostock’s published Scatterplot example. The SVG
            root is supplied by ThreeGPU. Its chart body keeps the same scales,
            axes and joins.
          </p>
          <p>
            These controls change the data supplied to the chart. The original
            four-point version remains available in the{" "}
            <a href="/d3-scatterplot">Lab</a>.
          </p>
          <p className="sg-attribution">
            Adapted from{" "}
            <a href="https://observablehq.com/@d3/scatterplot/2">
              Observable’s Scatterplot
            </a>
            . ISC licensed; copyright Observable, Inc.
          </p>
        </div>
      </div>
      <SourcePanel />
      <div className="sg-next-grid">
        <Link href="/docs/d3-guide" asChild>
          <WebAnchor className="sg-next">
            <span>UNDERSTAND THE TECHNIQUE</span>
            <strong>D3 on the GPU ↗</strong>
            <p>How selections become marks in a ThreeGPU canvas.</p>
          </WebAnchor>
        </Link>
        <Link href="/docs/d3-api" asChild>
          <WebAnchor className="sg-next">
            <span>EXPLORE THE API</span>
            <strong>Marks, paint and limits ↗</strong>
            <p>Read the supported surface before porting your chart.</p>
          </WebAnchor>
        </Link>
      </div>
    </SiteShell>
  );
}
