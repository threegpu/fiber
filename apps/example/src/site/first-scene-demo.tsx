import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { DemoBoundary, DemoFallback, useLiveDemo } from "./live-demo";
import type { SceneControl } from "./first-scene-model";
const Scene = lazy(() => import("./first-scene-canvas"));
export function FirstSceneDemo({ autoload = true }: { autoload?: boolean }) {
  const demo = useLiveDemo(autoload);
  const [settings, setSettings] = useState<SceneControl>({
    color: "#59d7f5",
    rotating: false,
    angle: 25,
  });
  const control = useRef(settings);
  // Respect reduced motion at first load. Rotation also has a visible pause control.
  useEffect(() => {
    const rotating = !matchMedia("(prefers-reduced-motion: reduce)").matches;
    control.current.rotating = rotating;
    setSettings({ ...control.current });
  }, []);
  const change = (next: SceneControl) => {
    Object.assign(control.current, next);
    setSettings(next);
  };
  return (
    <section
      className="sg-demo"
      aria-label="Interactive first 3D scene"
      data-demo-status={demo.status}
    >
      <div className="sg-demo-top">
        <span>
          <i className={demo.status === "live" ? "is-live" : ""} />
          {demo.status === "live" ? "LIVE ON YOUR GPU" : "THREE.JS + WEBGPU"}
        </span>
        <span>YOUR FIRST SCENE</span>
      </div>
      <div className="sg-demo-stage">
        {demo.enabled && (
          <div
            className={`sg-demo-canvas ${demo.status === "live" ? "is-ready" : ""}`}
            aria-hidden="true"
          >
            <DemoBoundary onError={demo.failed}>
              <Suspense fallback={null}>
                <Scene control={control.current} onReady={demo.ready} />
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
          Material
          <select
            aria-label="Material color"
            value={settings.color}
            onChange={(e) => change({ ...settings, color: e.target.value })}
          >
            <option value="#59d7f5">Glacier</option>
            <option value="#a48aff">Violet</option>
            <option value="#ff8a70">Coral</option>
          </select>
        </label>
        <label>
          Turn
          <input
            aria-label="Scene angle"
            type="range"
            min="0"
            max="360"
            value={settings.angle}
            onChange={(e) =>
              change({ ...settings, angle: Number(e.target.value) })
            }
          />
        </label>
        <label className="sg-checkbox">
          <input
            type="checkbox"
            checked={settings.rotating}
            onChange={(e) =>
              change({ ...settings, rotating: e.target.checked })
            }
          />{" "}
          Auto rotate
        </label>
        <button
          className="sg-reset"
          onClick={() =>
            change({ color: "#59d7f5", angle: 25, rotating: false })
          }
        >
          Reset ↺
        </button>
      </div>
      <p className="sg-demo-note">
        A mesh, material, camera and lights. The same scene component is used by
        the native example.
      </p>
    </section>
  );
}
