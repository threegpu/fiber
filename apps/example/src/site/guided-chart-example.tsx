import { Link } from "expo-router";
import { WebAnchor } from "./link";
import { SiteShell } from "./shell";
import { SourcePanel } from "./source-panel";
import { GuidedChartDemo } from "./guided-chart-demo";
import type { ChartKind } from "./guided-chart-data";
export default function GuidedChartPage({ kind }: { kind: ChartKind }) {
  const bars = kind === "bar-chart";
  const title = bars ? "Bar chart" : "Line chart";
  return (
    <SiteShell
      active="examples"
      title={title}
      description={`Explore a live D3 ${title.toLowerCase()} on WebGPU. Change the data and inspect the running source.`}
    >
      <div className="sg-breadcrumb">
        <Link href="/examples?path=data" asChild>
          <WebAnchor>Examples</WebAnchor>
        </Link>
        <span>/</span>
        <span>Charts & Data</span>
      </div>
      <div className="sg-example-heading">
        <div>
          <p className="sg-kicker">@THREEGPU/D3</p>
          <h1>
            {bars ? "Compare" : "Follow"}
            <br />
            <span>{bars ? "the categories." : "the change."}</span>
          </h1>
          <p className="sg-lede">
            {bars
              ? "Band scales, axes and rectangles."
              : "Time scales, axes and a line."}
            <br />
            Familiar D3. Drawn on your GPU.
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
      <GuidedChartDemo key={kind} kind={kind} />
      <div className="sg-example-about">
        <div>
          <p className="sg-kicker">WHAT YOU’RE SEEING</p>
          <h2>
            {bars ? "Categories become" : "Values become"}
            <br />
            {bars ? "GPU geometry." : "a continuous path."}
          </h2>
        </div>
        <div>
          <p>
            {bars
              ? "A band scale positions the categories. A linear scale maps each frequency to a rectangle’s height. The chart sorts the categories by frequency."
              : "A UTC time scale positions each day. A linear scale sets its height. D3’s line generator connects the values."}
          </p>
          <p>
            The controls supply synthetic data to the same chart function used
            by the{" "}
            <a href={bars ? "/d3-bar-chart" : "/d3-line-chart"}>
              original Lab scene
            </a>
            . These are immediate updates; they do not demonstrate animated
            transitions.
          </p>
          <p className="sg-attribution">
            Adapted from{" "}
            <a href={`https://observablehq.com/@d3/${kind}/2`}>
              Mike Bostock’s Observable {title}
            </a>
            . ISC licensed; copyright Observable, Inc.
          </p>
        </div>
      </div>
      <SourcePanel key={kind} group={kind} />
      <div className="sg-next-grid">
        <Link href="/docs/d3-charts" asChild>
          <WebAnchor className="sg-next">
            <span>UNDERSTAND THE TECHNIQUE</span>
            <strong>Bar and line charts ↗</strong>
            <p>Read the scales, marks and update lifecycle.</p>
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
