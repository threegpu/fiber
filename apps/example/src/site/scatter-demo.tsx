import {
  Component,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  DEFAULT_SCATTER_SETTINGS,
  scatterData,
  type ScatterSettings,
} from "./scatter-data";
import type { ScatterControl } from "./scatter-scene";

const Scene = lazy(() => import("./scatter-scene"));
class DemoBoundary extends Component<
  { children: ReactNode; onError: () => void },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onError();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}
export function ScatterDemo({ autoload = true }: { autoload?: boolean }) {
  const [settings, setSettings] = useState<ScatterSettings>(
    DEFAULT_SCATTER_SETTINGS,
  );
  const [status, setStatus] = useState<
    "idle" | "loading" | "live" | "unsupported" | "failed"
  >("idle");
  const [enabled, setEnabled] = useState(false);
  const [rendered, setRendered] = useState(0);
  const control = useRef<ScatterControl>({
    settings: DEFAULT_SCATTER_SETTINGS,
    revision: 0,
  });
  const frame = useRef(0);
  const data = useMemo(() => scatterData(settings), [settings]);
  const start = useCallback(() => {
    if (!(navigator as Navigator & { gpu?: unknown }).gpu) {
      setStatus("unsupported");
      return;
    }
    setStatus("loading");
    frame.current = requestAnimationFrame(() => setEnabled(true));
  }, []);
  useEffect(() => {
    if (autoload) start();
    return () => cancelAnimationFrame(frame.current);
  }, [autoload, start]);
  const onRendered = useCallback((count: number) => {
    setRendered(count);
    setStatus("live");
  }, []);
  const onError = useCallback(() => {
    setEnabled(false);
    setStatus("failed");
  }, []);
  const change = (next: ScatterSettings) => {
    control.current.settings = next;
    control.current.revision++;
    control.current.invalidate?.();
    setSettings(next);
  };
  return (
    <section
      className="sg-demo"
      aria-label="Interactive scatterplot"
      data-demo-status={status}
      data-rendered-points={rendered}
    >
      <div className="sg-demo-top">
        <span>
          <i className={status === "live" ? "is-live" : ""} />{" "}
          {status === "live" ? "LIVE ON YOUR GPU" : "D3 + WEBGPU"}
        </span>
        <span>01 / SCATTERPLOT</span>
      </div>
      <div className="sg-demo-stage">
        {enabled && (
          <div
            className={`sg-demo-canvas ${status === "live" ? "is-ready" : ""}`}
            aria-hidden="true"
          >
            <DemoBoundary onError={onError}>
              <Suspense fallback={null}>
                <Scene control={control.current} onRendered={onRendered} />
              </Suspense>
            </DemoBoundary>
          </div>
        )}
        {status !== "live" && (
          <div className="sg-demo-fallback">
            <span className="sg-orbit-icon" aria-hidden="true">
              ✧
            </span>
            <strong>
              {status === "idle"
                ? "A selection becomes a scene."
                : status === "loading"
                  ? "Preparing your canvas…"
                  : status === "unsupported"
                    ? "WebGPU is unavailable here."
                    : "The live canvas could not start."}
            </strong>
            <p>
              {status === "idle"
                ? "Launch the live chart to explore D3 on your GPU."
                : status === "loading"
                  ? "The chart, axes and text share one renderer."
                  : "You can still inspect the data, read the guide and copy the source."}
            </p>
            {status === "idle" && (
              <button className="sg-button sg-button-primary" onClick={start}>
                Launch live example <span aria-hidden="true">↗</span>
              </button>
            )}
          </div>
        )}
      </div>
      <div className="sg-demo-controls">
        <label>
          Points
          <select
            aria-label="Point count"
            value={settings.count}
            disabled={status === "loading"}
            onChange={(event) =>
              change({ ...settings, count: Number(event.target.value) })
            }
          >
            {[24, 96, 256, 768].map((count) => (
              <option key={count} value={count}>
                {count}
              </option>
            ))}
          </select>
        </label>
        <label>
          Relationship
          <select
            aria-label="Relationship"
            value={settings.relationship}
            disabled={status === "loading"}
            onChange={(event) =>
              change({
                ...settings,
                relationship: event.target
                  .value as ScatterSettings["relationship"],
              })
            }
          >
            <option value="inverse">Inverse</option>
            <option value="direct">Direct</option>
          </select>
        </label>
        <label className="sg-checkbox">
          <input
            type="checkbox"
            checked={settings.labels}
            disabled={status === "loading"}
            onChange={(event) =>
              change({ ...settings, labels: event.target.checked })
            }
          />{" "}
          Show labels
        </label>
        <button
          className="sg-reset"
          disabled={status === "loading"}
          onClick={() => change({ ...DEFAULT_SCATTER_SETTINGS })}
        >
          Reset ↺
        </button>
      </div>
      <p className="sg-demo-note" aria-live="polite">
        {status === "live"
          ? `${rendered} points rendered with D3.`
          : `${data.length} points in the dataset.`}{" "}
        Synthetic demo data.
      </p>
      <details className="sg-data">
        <summary>
          Inspect the data <span>{data.length} points</span>
        </summary>
        <div className="sg-table-scroll">
          <table>
            <caption>
              First {Math.min(12, data.length)} of {data.length} synthetic
              points
            </caption>
            <thead>
              <tr>
                <th scope="col">Point</th>
                <th scope="col">Miles per gallon</th>
                <th scope="col">Horsepower</th>
              </tr>
            </thead>
            <tbody>
              {data.slice(0, 12).map((point, index) => (
                <tr key={index}>
                  <td>{index + 1}</td>
                  <td>{point.mpg.toFixed(1)}</td>
                  <td>{point.hp.toFixed(1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}
