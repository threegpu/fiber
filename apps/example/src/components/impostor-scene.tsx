import { useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import * as THREE from "three/webgpu";
import { positionGeometry, texture, uv, vec4, uniform } from "three/tsl";
import { useFrame, useThree } from "@react-three/fiber";
import { Canvas, Sky } from "@react-native-three/fiber";
import { branchingPlant, barkMaterial, foliageAlphaTexture } from "@react-native-three/fiber/scatter";
import { bakeImpostorAtlas, impostorMaterial, type ImpostorAtlas } from "@react-native-three/fiber/impostor";
import { PerformanceHud, StatsProbe } from "./performance-hud";
import { ControlPanel, Group, Slider, Toggle } from "./control-panel";

const SUN: [number, number, number] = [30, 50, 20];
const SPACING = 5;
const FIELD_SIDE = 10;
const FIELD_SPACING = 7;
interface Controls { showAtlas: boolean; showDepth: boolean; elevation: number; parallax: number; blend: boolean }

function Rig({ controls }: { controls: Controls }) {
  useFrame(({ camera, clock }) => {
    const angle = Math.PI / 2 + clock.elapsedTime * 0.06;
    const elevation = controls.elevation * Math.PI / 180;
    camera.position.set(Math.cos(angle) * 110 * Math.cos(elevation), 4 + 110 * Math.sin(elevation), -38 + Math.sin(angle) * 110 * Math.cos(elevation));
    camera.lookAt(0, 4, -38);
  });
  return null;
}

/** Clip-space quad: no DOM/canvas texture and no second renderer pass. */
function AtlasPreview({ atlas, controls }: { atlas: ImpostorAtlas; controls: Controls }) {
  const mesh = useRef<THREE.Mesh>(null);
  const size = useThree((state) => state.size);
  const aspect = useMemo(() => uniform(new THREE.Vector2(1, 1)), []);
  const material = useMemo(() => {
    const result = new THREE.MeshBasicNodeMaterial({ map: atlas.color, depthTest: false, depthWrite: false, toneMapped: false });
    const showDepth = uniform(0);
    result.colorNode = showDepth.equal(1).select(texture(atlas.depth, uv().flipY()), texture(atlas.color, uv().flipY()));
    // A square in screen pixels, centred above the ground comparison. Keep
    // the full atlas visible on both portrait phones and landscape browsers.
    result.vertexNode = vec4(positionGeometry.xy.mul(1.6).mul(aspect), 0, 1);
    return Object.assign(result, { showDepth });
  }, [atlas, aspect]);
  useFrame(() => {
    const width = Math.max(1, size.width), height = Math.max(1, size.height);
    const shortSide = Math.min(width, height);
    aspect.value.set(shortSide / width, shortSide / height);
    material.showDepth.value = controls.showDepth ? 1 : 0;
    if (mesh.current) mesh.current.visible = controls.showAtlas;
  });
  useEffect(() => () => material.dispose(), [material]);
  return <mesh ref={mesh} material={material} frustumCulled={false} renderOrder={1000} visible={false}>
    <planeGeometry args={[1, 1]} />
  </mesh>;
}

interface Ready {
  tree: THREE.Mesh; atlas: ImpostorAtlas; material: ReturnType<typeof impostorMaterial>;
  plane: THREE.PlaneGeometry; instances: THREE.InstancedMesh;
}

function Specimens({ controls, onStatus }: { controls: Controls; onStatus: (message: string) => void }) {
  const renderer = useThree((state) => state.gl) as unknown as THREE.WebGPURenderer;
  const [ready, setReady] = useState<Ready | null>(null);
  useFrame(() => {
    if (!ready) return;
    ready.material.uniforms.parallaxScale.value = controls.parallax;
    ready.material.uniforms.blendMode.value = controls.blend ? 1 : 0;
  });
  useEffect(() => {
    let cancelled = false;
    let dispose: (() => void) | undefined;
    // Defer allocation by one microtask: StrictMode's discarded mount does no
    // GPU work. All later state is local to this child, never the Canvas owner.
    void Promise.resolve().then(async () => {
      if (cancelled) return;
      const geometry = branchingPlant({ seed: 0, splits: 3, crook: 0.4 });
      const bark = barkMaterial({ color: "#5d4037" });
      const leaves = foliageAlphaTexture("leaves", 1, 128, "broadleaf");
      const leaf = new THREE.MeshStandardMaterial({
        color: "#3a6b22", roughness: 0.9, side: THREE.DoubleSide, map: leaves, alphaTest: 0.4,
      });
      const tree = new THREE.Mesh(geometry, [bark, leaf]);
      const plane = new THREE.PlaneGeometry(1, 1);
      let atlas: ImpostorAtlas | undefined;
      let material: ReturnType<typeof impostorMaterial> | undefined;
      let instancedMaterial: ReturnType<typeof impostorMaterial> | undefined;
      let instances: THREE.InstancedMesh | undefined;
      const release = () => {
        instances?.dispose(); instancedMaterial?.dispose();
        material?.dispose(); atlas?.dispose(); geometry.dispose(); plane.dispose(); bark.dispose(); leaf.dispose(); leaves.dispose();
      };
      try {
        atlas = await bakeImpostorAtlas(renderer, tree);
        if (cancelled) { release(); return; }
        material = impostorMaterial(atlas);
        instancedMaterial = impostorMaterial(atlas, { instanced: true });
        instances = new THREE.InstancedMesh(plane, instancedMaterial, FIELD_SIDE * FIELD_SIDE);
        // Plane bounds before billboarding cannot describe every camera-facing
        // card. Keep the whole comparison visible while orbiting the field.
        instances.frustumCulled = false;
        const transform = new THREE.Object3D();
        const extent = atlas.meta.halfExtent * 2;
        for (let z = 0; z < FIELD_SIDE; z++) for (let x = 0; x < FIELD_SIDE; x++) {
          const index = z * FIELD_SIDE + x;
          const scale = 0.65 + ((index * 37) % 101) / 100 * 0.7;
          transform.position.set((x - (FIELD_SIDE - 1) / 2) * FIELD_SPACING, atlas.meta.centre.y * scale, -12 - z * FIELD_SPACING);
          transform.rotation.set(0, index * 2.399963229728653, 0);
          transform.scale.setScalar(extent * scale);
          transform.updateMatrix();
          instances.setMatrixAt(index, transform.matrix);
        }
        instances.instanceMatrix.needsUpdate = true;
        // Both centres lie on the same z plane. Keep the real roots at y=0;
        // the card's centre/scale reproduce the bake's padded square exactly.
        tree.position.set(-SPACING - atlas.meta.centre.x, 0, -atlas.meta.centre.z);
        dispose = release;
        setReady({ tree, atlas, material, plane, instances });
        onStatus("Front: mesh left · single impostor right · 100 instanced trees behind");
      } catch (error) {
        release();
        if (!cancelled) onStatus(`Bake failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
    return () => { cancelled = true; dispose?.(); };
  }, [renderer, onStatus]);
  if (!ready) return null;
  const { tree, atlas, material, plane, instances } = ready;
  const extent = atlas.meta.halfExtent * 2;
  return <>
    <primitive object={tree} dispose={null} />
    <mesh geometry={plane} material={material} position={[SPACING, atlas.meta.centre.y, 0]} scale={[extent, extent, 1]} frustumCulled={false} dispose={null} />
    <primitive object={instances} dispose={null} />
    <AtlasPreview atlas={atlas} controls={controls} />
  </>;
}

function Settings({ controls }: { controls: Controls }) {
  const [showAtlas, setShowAtlas] = useState(false);
  const [elevation, setElevation] = useState(15);
  const [showDepth, setShowDepth] = useState(false);
  const [parallax, setParallax] = useState(0);
  const [blend, setBlend] = useState(false);
  return <ControlPanel title="IMPOSTOR">
    <Group title="Compare">
      <Toggle label="Show atlas" value={showAtlas} onChange={(v) => { controls.showAtlas = v; setShowAtlas(v); }} />
      <Toggle label="Depth atlas" value={showDepth} onChange={(v) => { controls.showDepth = v; setShowDepth(v); }} />
      <Slider label="Elevation" value={elevation} min={1} max={89} step={1} digits={0}
        onChange={(v) => { controls.elevation = v; setElevation(v); }} />
      <Slider label="Single parallax (research)" value={parallax} min={0} max={1} step={0.01} digits={2}
        onChange={(v) => { controls.parallax = v; setParallax(v); }} />
      <Toggle label="Single blend (research)" value={blend} onChange={(v) => { controls.blend = v; setBlend(v); }} />
    </Group>
  </ControlPanel>;
}

function Status({ message }: { message: string }) {
  return <View pointerEvents="none" style={{ position: "absolute", top: 55, left: 16, right: 16 }}>
    <Text style={{ color: "#fff", textAlign: "center", backgroundColor: "#0008", padding: 6 }}>{message}</Text>
  </View>;
}

// Bake/status updates live below this stable Canvas owner. A small child holds
// the status text so the async init path is never re-entered by our setState.
function Comparison({ controls }: { controls: Controls }) {
  const [message, setMessage] = useState("Baking 64 views…");
  const canvas = useMemo(() => <Canvas camera={{ position: [0, 32, 68], fov: 50, near: 0.5, far: 300 }}>
    <StatsProbe />
    <color attach="background" args={["#aac4d6"]} />
    <Sky sunPosition={SUN} environment />
    <directionalLight position={SUN} intensity={3} />
    <hemisphereLight args={["#d8ecff", "#26351f", 1]} />
    <Rig controls={controls} />
    <mesh position={[0, 0, -38]} rotation={[-Math.PI / 2, 0, 0]}>
      <planeGeometry args={[180, 180]} />
      <meshStandardMaterial color="#6b6141" roughness={1} />
    </mesh>
    <Specimens controls={controls} onStatus={setMessage} />
  </Canvas>, [controls]);
  return <>{canvas}<Status message={message} /></>;
}

export default function ImpostorScene() {
  // DEFAULT = nearest-cell (parallax 0, blend off): the known-good look. The
  // depth-parallax + cell-blending are PARKED RESEARCH behind the sliders —
  // they don't yet align the taps (parallax shears the trunk, blend erodes thin
  // foliage below the alpha cutout). See impostor.ts and the impostor memory.
  const controls = useMemo<Controls>(() => ({ showAtlas: false, showDepth: false, elevation: 15, parallax: 0, blend: false }), []);
  return <PerformanceHud>
    <Comparison controls={controls} />
    <Settings controls={controls} />
  </PerformanceHud>;
}
