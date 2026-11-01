import {
  Component,
  useCallback,
  useEffect,
  useState,
  type ReactNode,
} from "react";

export class DemoBoundary extends Component<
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
export function useLiveDemo(autoload: boolean) {
  const [status, setStatus] = useState("idle");
  const [enabled, setEnabled] = useState(false);
  const start = useCallback(() => {
    if (!(navigator as Navigator & { gpu?: unknown }).gpu) {
      setStatus("unsupported");
      return;
    }
    setStatus("loading");
    setEnabled(true);
  }, []);
  // Canvas is client-only, after static HTML hydration.
  useEffect(() => {
    if (autoload) start();
  }, [autoload, start]);
  const ready = useCallback(() => setStatus("live"), []);
  const failed = useCallback(() => {
    setEnabled(false);
    setStatus("failed");
  }, []);
  return { status, enabled, start, ready, failed };
}
export function DemoFallback({
  status,
  start,
}: {
  status: string;
  start: () => void;
}) {
  return (
    <div className="sg-demo-fallback">
      <span className="sg-orbit-icon" aria-hidden="true">
        ✧
      </span>
      <strong>
        {status === "idle"
          ? "Explore it on your GPU."
          : status === "loading"
            ? "Preparing your canvas…"
            : status === "unsupported"
              ? "WebGPU is unavailable here."
              : "The live canvas could not start."}
      </strong>
      <p>
        {status === "idle"
          ? "Launch the example when you’re ready."
          : status === "loading"
            ? "The scene is starting."
            : "Read the explanation and copy the source below."}
      </p>
      {status === "idle" && (
        <button className="sg-button sg-button-primary" onClick={start}>
          Launch live example ↗
        </button>
      )}
    </div>
  );
}
