import { lazy, Suspense, useCallback, useRef, useState } from "react";
import {
  chartData,
  initialChartSettings,
  type ChartKind,
  type ChartSettings,
} from "./guided-chart-data";
import type { ChartControl } from "./guided-chart-scene";
import { DemoBoundary, DemoFallback, useLiveDemo } from "./live-demo";
const Scene = lazy(() => import("./guided-chart-scene"));
export function GuidedChartDemo({
  kind,
  autoload = true,
}: {
  kind: ChartKind;
  autoload?: boolean;
}) {
  const demo = useLiveDemo(autoload);
  const [settings, setSettings] = useState(() => initialChartSettings(kind));
  const [rendered, setRendered] = useState(0);
  const control = useRef<ChartControl>({ settings, revision: 0 });
  const onRendered = useCallback(
    (count: number) => {
      setRendered(count);
      demo.ready();
    },
    [demo.ready],
  );
  const change = (next: ChartSettings) => {
    control.current.settings = next;
    control.current.revision++;
    control.current.invalidate?.();
    setSettings(next);
  };
  const bars = kind === "bar-chart";
  const data = chartData(settings);
  return (
    <section
      className="sg-demo"
      aria-label={bars ? "Interactive bar chart" : "Interactive line chart"}
      data-demo-status={demo.status}
      data-rendered-points={rendered}
    >
      <div className="sg-demo-top">
        <span>
          <i className={demo.status === "live" ? "is-live" : ""} />
          {demo.status === "live" ? "LIVE ON YOUR GPU" : "D3 + WEBGPU"}
        </span>
        <span>{bars ? "BAR CHART" : "LINE CHART"}</span>
      </div>
      <div className="sg-demo-stage">
        {demo.enabled && (
          <div
            className={`sg-demo-canvas ${demo.status === "live" ? "is-ready" : ""}`}
            aria-hidden="true"
          >
            <DemoBoundary onError={demo.failed}>
              <Suspense fallback={null}>
                <Scene control={control.current} onRendered={onRendered} />
              </Suspense>
            </DemoBoundary>
          </div>
        )}
        {demo.status !== "live" && (
          <DemoFallback status={demo.status} start={demo.start} />
        )}
      </div>
      <div className="sg-demo-controls">
        <label>
          {bars ? "Categories" : "Days"}
          <select
            aria-label="Chart size"
            value={settings.count}
            disabled={demo.status === "loading"}
            onChange={(e) =>
              change({ ...settings, count: Number(e.target.value) })
            }
          >
            {(bars ? [4, 8] : [7, 30]).map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <label>
          {bars ? "Dataset" : "Trend"}
          <select
            aria-label="Chart dataset"
            value={settings.variant}
            disabled={demo.status === "loading"}
            onChange={(e) =>
              change({
                ...settings,
                variant: e.target.value as ChartSettings["variant"],
              })
            }
          >
            <option value="baseline">{bars ? "Sample A" : "Rising"}</option>
            <option value="alternate">{bars ? "Sample B" : "Falling"}</option>
          </select>
        </label>
        <button
          className="sg-reset"
          onClick={() => change(initialChartSettings(kind))}
          disabled={demo.status === "loading"}
        >
          Reset ↺
        </button>
      </div>
      <p className="sg-demo-note" aria-live="polite">
        {data.length} synthetic {bars ? "categories" : "daily values"}.{" "}
        {bars
          ? "Frequency values are illustrative."
          : "These are not real stock prices."}
      </p>
      <details className="sg-data">
        <summary>
          Inspect the data <span>{data.length} rows</span>
        </summary>
        <div className="sg-table-scroll">
          <table>
            <caption>
              Synthetic {bars ? "category frequencies" : "daily values"}
            </caption>
            <thead>
              <tr>
                <th scope="col">{bars ? "Category" : "Date (UTC)"}</th>
                <th scope="col">{bars ? "Frequency (%)" : "Demo value"}</th>
              </tr>
            </thead>
            <tbody>
              {data.map((d) => (
                <tr key={d.letter}>
                  <td>{bars ? d.letter : d.date.toISOString().slice(0, 10)}</td>
                  <td>{(bars ? d.frequency * 100 : d.close).toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}
