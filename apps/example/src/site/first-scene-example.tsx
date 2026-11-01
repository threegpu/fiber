import { Link } from "expo-router";
import { WebAnchor } from "./link";
import { SiteShell } from "./shell";
import { FirstSceneDemo } from "./first-scene-demo";
import { SourcePanel } from "./source-panel";
export default function FirstScenePage() {
  return (
    <SiteShell
      active="examples"
      title="Your first 3D scene"
      description="Build a Three.js scene with React Three Fiber, rendered through WebGPU on web and native."
    >
      <div className="sg-breadcrumb">
        <Link href="/examples?path=3d" asChild>
          <WebAnchor>Examples</WebAnchor>
        </Link>
        <span>/</span>
        <span>3D & Games</span>
      </div>
      <div className="sg-example-heading">
        <div>
          <p className="sg-kicker">@THREEGPU/FIBER</p>
          <h1>
            Your first
            <br />
            <span>dimension.</span>
          </h1>
          <p className="sg-lede">
            Three.js scenes. React components.
            <br />
            One GPU foundation for web and native.
          </p>
        </div>
        <div className="sg-example-facts">
          <span>
            RENDERER <b>WebGPU</b>
          </span>
          <span>
            LIBRARY <b>@threegpu/fiber</b>
          </span>
          <span>
            START WITH <b>A single mesh</b>
          </span>
        </div>
      </div>
      <FirstSceneDemo />
      <div className="sg-example-about">
        <div>
          <p className="sg-kicker">START SMALL. BUILD FURTHER.</p>
          <h2>
            The scene is
            <br />a React component.
          </h2>
        </div>
        <div>
          <p>
            The cube is a Three.js mesh. Its geometry defines the shape; its
            material responds to the lights. React Three Fiber connects those
            objects to React.
          </p>
          <p>
            ThreeGPU supplies the WebGPU Canvas. Change the material or turn the
            mesh above. The renderer stays mounted while the scene changes.
          </p>
          <p>
            This same scene component is available in the native app. Device
            builds require native setup; this web preview does not prove a
            device run.
          </p>
        </div>
      </div>
      <SourcePanel group="first-scene" />
      <div className="sg-next-grid">
        <Link href="/docs/first-scene" asChild>
          <WebAnchor className="sg-next">
            <span>BUILD IT STEP BY STEP</span>
            <strong>Your first scene ↗</strong>
            <p>Understand the Canvas, mesh, lights and frame loop.</p>
          </WebAnchor>
        </Link>
        <Link href="/docs/fiber-api" asChild>
          <WebAnchor className="sg-next">
            <span>EXPLORE THE API</span>
            <strong>Canvas, models and more ↗</strong>
            <p>Choose the components for your next scene.</p>
          </WebAnchor>
        </Link>
      </div>
    </SiteShell>
  );
}
