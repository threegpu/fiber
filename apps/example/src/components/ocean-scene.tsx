import { useRef, useMemo, useState } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { Canvas, Sky, Effects, PluginScope, useChannel } from "@react-native-three/fiber";
import { Ocean, TROPICAL, STORM, GOLDEN_HOUR, GLASS } from "@react-native-three/fiber/ocean";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { PerformanceHud, StatsProbe } from "./performance-hud";
import {
  ControlPanel,
  Group,
  Slider,
  Select,
  Toggle,
  Presets,
} from "./control-panel";

type Tier = "full" | "surface" | "choppy" | "simple";

// Which render passes each tier enables — mirrors the library's tier table.
// Switching tier flips the toggles so the effect is visible; the toggles then
// override freely.
const TIER_PASSES: Record<Tier, { underwater: boolean; caustics: boolean }> = {
  full: { underwater: true, caustics: true },
  surface: { underwater: false, caustics: false },
  choppy: { underwater: false, caustics: false },
  simple: { underwater: false, caustics: false },
};

function CameraControls() {
  const { gl, camera } = useThree();
  const controls = useRef<OrbitControls | null>(null);
  if (!controls.current) {
    controls.current = new OrbitControls(camera, gl.domElement);
    controls.current.enableDamping = true;
    controls.current.dampingFactor = 0.1;
    controls.current.maxPolarAngle = Math.PI;
    controls.current.minDistance = 2;
    controls.current.maxDistance = 200;
  }
  useFrame(() => controls.current?.update());
  return null;
}

function sunFromAngles(elev: number, azim: number): [number, number, number] {
  const eRad = (elev * Math.PI) / 180;
  const aRad = (azim * Math.PI) / 180;
  const x = Math.cos(eRad) * Math.sin(aRad);
  const y = Math.sin(eRad);
  const z = Math.cos(eRad) * Math.cos(aRad);
  const len = Math.sqrt(x * x + y * y + z * z);
  return [x / len, y / len, z / len];
}

const PRESETS = {
  Tropical: TROPICAL,
  Storm: STORM,
  "Golden hour": GOLDEN_HOUR,
  Glass: GLASS,
} as Record<string, Record<string, unknown>>;

// Consumes the ocean's waterHeight channel and drives underwater fog on the
// Effects pipeline. Renders inside <PluginScope>. A NaN reading (probe not
// ready, or a poor solve) holds the submerged state — Effects owns the hold.
function UnderwaterEffects() {
  const water = useChannel("waterHeight");
  return (
    <Effects
      bloom={{ strength: 0.15, threshold: 0.9 }}
      underwater={{
        surfaceY: () => {
          if (water === null) return -Infinity;
          const h = water.cpu?.();
          return typeof h === "number" ? h : NaN;
        },
      }}
    />
  );
}

export default function OceanScene() {
  // Quality
  const [tier, setTierState] = useState<Tier>("surface");
  const [underwater, setUnderwater] = useState(TIER_PASSES.surface.underwater);
  const [caustics, setCaustics] = useState(TIER_PASSES.surface.caustics);
  const setTier = (t: Tier) => {
    setTierState(t);
    setUnderwater(TIER_PASSES[t].underwater);
    setCaustics(TIER_PASSES[t].caustics);
  };

  // Spectrum
  const [windSpeed, setWindSpeed] = useState(10);
  const [windDirection, setWindDirection] = useState(180);
  const [fetch_, setFetch] = useState(500);
  const [depth, setDepth] = useState(200);
  const [swell, setSwell] = useState(0.3);
  const [swellDirection, setSwellDirection] = useState(220);
  const [directionality, setDirectionality] = useState(0.7);
  const [amplitude, setAmplitude] = useState(1);
  const [choppiness, setChoppiness] = useState(1.5);
  const [timeScale, setTimeScale] = useState(1);

  // Foam
  const [foamThreshold, setFoamThreshold] = useState(0.4);
  const [foamCoverage, setFoamCoverage] = useState(1);
  const [foamDecay, setFoamDecay] = useState(0.1);

  // Shading
  const [subsurface, setSubsurface] = useState(1.5);
  const [detailNoise, setDetailNoise] = useState(0.15);

  // Integration
  const [level, setLevel] = useState(0);

  // Sun
  const [sunElevation, setSunElevation] = useState(28);
  const [sunAzimuth, setSunAzimuth] = useState(135);

  const sunDirection = useMemo(
    () => sunFromAngles(sunElevation, sunAzimuth),
    [sunElevation, sunAzimuth],
  );
  const sunPosition = useMemo<[number, number, number]>(
    () => [sunDirection[0] * 100, sunDirection[1] * 100, sunDirection[2] * 100],
    [sunDirection],
  );

  const applyPreset = (values: Record<string, unknown>) => {
    if (values.windSpeed != null) setWindSpeed(values.windSpeed as number);
    if (values.windDirection != null) setWindDirection(values.windDirection as number);
    if (values.fetch != null) setFetch(values.fetch as number);
    if (values.depth != null) setDepth(values.depth as number);
    if (values.swell != null) setSwell(values.swell as number);
    if (values.swellDirection != null) setSwellDirection(values.swellDirection as number);
    if (values.directionality != null) setDirectionality(values.directionality as number);
    if (values.amplitude != null) setAmplitude(values.amplitude as number);
    if (values.choppiness != null) setChoppiness(values.choppiness as number);
    if (values.timeScale != null) setTimeScale(values.timeScale as number);
    if (values.foamThreshold != null) setFoamThreshold(values.foamThreshold as number);
    if (values.foamCoverage != null) setFoamCoverage(values.foamCoverage as number);
    if (values.foamDecay != null) setFoamDecay(values.foamDecay as number);
    if (values.subsurface != null) setSubsurface(values.subsurface as number);
    if (values.detailNoise != null) setDetailNoise(values.detailNoise as number);
  };

  return (
    <PerformanceHud>
      <Canvas camera={{ position: [0, 8, 20], fov: 55 }}>
        <PluginScope>
        <StatsProbe />
        <CameraControls />
        <Sky sunPosition={sunPosition} environment />
        <directionalLight position={sunPosition} intensity={3} />
        <Ocean
          tier={tier}
          underwater={underwater}
          caustics={caustics}
          windSpeed={windSpeed}
          windDirection={windDirection}
          fetch={fetch_}
          depth={depth}
          swell={swell}
          swellDirection={swellDirection}
          directionality={directionality}
          amplitude={amplitude}
          choppiness={choppiness}
          timeScale={timeScale}
          foamThreshold={foamThreshold}
          foamCoverage={foamCoverage}
          foamDecay={foamDecay}
          subsurface={subsurface}
          detailNoise={detailNoise}
          sunDirection={sunDirection}
          level={level}
        />
        <UnderwaterEffects />
        </PluginScope>
      </Canvas>
      <ControlPanel title="OCEAN">
        <Presets presets={PRESETS} onApply={applyPreset} />
        <Group title="Quality">
          <Select
            label="Tier"
            value={tier}
            options={["full", "surface", "choppy", "simple"]}
            onChange={(v) => setTier(v as Tier)}
          />
        </Group>
        <Group title="Render">
          <Toggle label="Underwater" value={underwater} onChange={setUnderwater} />
          <Toggle label="Caustics" value={caustics} onChange={setCaustics} />
        </Group>
        <Group title="Spectrum" closed>
          <Slider label="Wind speed" value={windSpeed} min={0.5} max={30} step={0.5} unit=" m/s" digits={1} onChange={setWindSpeed} />
          <Slider label="Wind dir" value={windDirection} min={0} max={360} step={1} unit="°" digits={0} onChange={setWindDirection} />
          <Slider label="Fetch" value={fetch_} min={100} max={2000} step={10} unit=" km" digits={0} onChange={setFetch} />
          <Slider label="Depth" value={depth} min={1} max={500} step={1} unit=" m" digits={0} onChange={setDepth} />
          <Slider label="Swell" value={swell} min={0} max={1} step={0.01} onChange={setSwell} />
          <Slider label="Swell dir" value={swellDirection} min={0} max={360} step={1} unit="°" digits={0} onChange={setSwellDirection} />
          <Slider label="Spread" value={directionality} min={0} max={1} step={0.01} onChange={setDirectionality} />
          <Slider label="Amplitude" value={amplitude} min={0} max={2} step={0.01} onChange={setAmplitude} />
          <Slider label="Choppiness" value={choppiness} min={0} max={2.5} step={0.01} onChange={setChoppiness} />
          <Slider label="Time scale" value={timeScale} min={0} max={3} step={0.01} onChange={setTimeScale} />
        </Group>
        <Group title="Foam" closed>
          <Slider label="Threshold" value={foamThreshold} min={-0.5} max={1.5} step={0.01} onChange={setFoamThreshold} />
          <Slider label="Coverage" value={foamCoverage} min={0.2} max={8} step={0.1} onChange={setFoamCoverage} />
          <Slider label="Decay" value={foamDecay} min={0.02} max={1} step={0.01} onChange={setFoamDecay} />
        </Group>
        <Group title="Surface" closed>
          <Slider label="Subsurface" value={subsurface} min={0} max={3} step={0.01} onChange={setSubsurface} />
          <Slider label="Detail noise" value={detailNoise} min={0} max={0.5} step={0.01} onChange={setDetailNoise} />
        </Group>
        <Group title="Position">
          <Slider label="Water Y" value={level} min={-10} max={20} step={0.5} unit=" m" digits={1} onChange={setLevel} />
        </Group>
        <Group title="Sun">
          <Slider label="Elevation" value={sunElevation} min={-10} max={90} step={0.5} unit="°" digits={1} onChange={setSunElevation} />
          <Slider label="Azimuth" value={sunAzimuth} min={0} max={360} step={1} unit="°" digits={0} onChange={setSunAzimuth} />
        </Group>
      </ControlPanel>
    </PerformanceHud>
  );
}
