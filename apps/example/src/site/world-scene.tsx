import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three/webgpu";
import { positionLocal, sin, vec3 } from "three/tsl";
import type { JourneyControl } from "./experience-scene";
import { animalGeometry, sandGeometry, wingGeometry, worldGeometry } from "./world-geometry";
import { worldMaterials } from "./world-materials";
import { browserWorldClock, evaluateWorld, flockPose, noise, poolPoint, projectFlockShadow, RADIUS, smooth, updateWorldProjection, worldLight } from "./world-state";

type Clock = ReturnType<typeof browserWorldClock>;

/** One persistent world, rebased around the pool to retain precision at microscopic scale. */
export function WorldScene({ control, visit }: { control: JourneyControl; visit: Clock }) {
  const { camera, scene, size } = useThree();
  const sky = useRef<THREE.Mesh>(null), world = useRef<THREE.Group>(null), micro = useRef<THREE.Group>(null);
  const sun = useRef<THREE.DirectionalLight>(null), ambient = useRef<THREE.AmbientLight>(null);
  const birds = useRef<THREE.Group>(null), shadows = useRef<THREE.Group>(null), animal = useRef<THREE.Group>(null);
  const resources = useMemo(() => {
    const m = worldMaterials(visit.seed), terrain = worldGeometry(visit.seed, poolPoint(visit.seed)), wing = wingGeometry();
    m.land.transparent = true;
    const wingMat = new THREE.MeshStandardNodeMaterial({ color: "#272938", roughness: 0.9, side: THREE.DoubleSide });
    const shadowMat = new THREE.MeshBasicNodeMaterial({ color: "#02050a", transparent: true, opacity: 0.44, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    const sand = m.sand;
    const organs = new THREE.MeshBasicNodeMaterial({ color: "#8aa7a9", transparent: true, opacity: 0.18 });
    const particles = new THREE.BufferGeometry();
    const positions = new Float32Array(900 * 3);
    for (let i = 0; i < positions.length; i++) positions[i] = (noise(visit.seed, i) - 0.5) * 0.0018;
    particles.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    const silt = new THREE.PointsNodeMaterial({ color: "#a1c7c8", transparent: true, opacity: 0.45, size: 1.8, sizeAttenuation: false, depthWrite: false });
    const shaft = positionLocal.x.add(positionLocal.z.mul(0.6)).sub(0.00015).abs().mul(-8500).exp();
    silt.colorNode = vec3(0.12, 0.18, 0.25).add(vec3(0.35, 0.65, 0.62).mul(shaft));
    silt.opacityNode = shaft.mul(0.55).add(0.18);
    // The same nested sine curl as the opening wisp, now flowing around a sand grain.
    const curl = sin(positionLocal.z.mul(18000).add(m.time.mul(0.02))).mul(0.000035);
    silt.positionNode = positionLocal.add(vec3(curl, sin(positionLocal.x.mul(9000).add(m.time.mul(0.01))).mul(0.000025), 0));
    const body = animalGeometry();
    const floor = sandGeometry(visit.seed);
    const grain = new THREE.IcosahedronGeometry(0.0004, 3);
    const grainPos = grain.getAttribute("position");
    for (let i = 0; i < grainPos.count; i++) {
      const x = grainPos.getX(i), y = grainPos.getY(i), z = grainPos.getZ(i);
      const roughness = 0.96 + Math.sin(x * 32000 + z * 21000 + y * 47000) * 0.04;
      grainPos.setXYZ(i, x * roughness, y * 0.7 * roughness, z * roughness);
    }
    grain.computeVertexNormals();
    return { m, terrain, wing, wingMat, shadowMat, sand, organs, particles, silt, body, floor, grain };
  }, [visit.seed]);
  const p = useMemo(() => new THREE.Vector3(...poolPoint(visit.seed)), [visit.seed]);
  const forward = useMemo(() => new THREE.Vector3(), []);
  const target = useMemo(() => new THREE.Vector3(), []);
  const center = useMemo(() => new THREE.Vector3().copy(p).negate(), [p]);
  const projection = useMemo(() => new THREE.Vector3(), []);
  const heading = useMemo(() => new THREE.Matrix4().makeRotationY(-Math.PI / 2), []);
  const { m } = resources;
  useEffect(() => () => {
    for (const material of [m.sky, m.land, m.water, m.cloud, m.glass, resources.wingMat, resources.shadowMat, resources.sand, resources.organs, resources.silt]) material.dispose();
    for (const geometry of [resources.terrain.globe, resources.terrain.cap, resources.wing, resources.particles, resources.body, resources.floor, resources.grain]) geometry.dispose();
  }, [resources]);

  useFrame(() => {
    const state = evaluateWorld(visit.seed, visit.age());
    scene.userData.world = state;
    const perspective = camera as THREE.PerspectiveCamera;
    camera.position.fromArray(state.camera).sub(p);
    // Parallax is small, direct and independent of the age path. Scroll never changes the route.
    const offset = Math.min(0.12, state.distance * 0.006);
    camera.position.x += control.pointer.x * offset;
    camera.position.y += control.pointer.y * offset;
    camera.up.set(0, 1, 0);
    target.fromArray(state.target).sub(p);
    camera.lookAt(target);
    updateWorldProjection(perspective, state.distance);
    camera.updateMatrixWorld();
    projection.copy(center).project(camera);
    m.pocketCenter.value.set(projection.x / 2, projection.y / 2);
    m.time.value = state.motion;
    m.skyTime.value = (state.age * 0.0005) % (Math.PI * 2);
    m.drift.value = state.age * 0.000001;
    m.opening.value = Math.min(10, state.age);
    m.ignition.value = state.ignition * (1 - smooth(2 * 3600, 3 * 3600, state.routeAge));
    m.surface.value = state.atmosphere;
    m.sunOn.value = state.ignition * smooth(2 * 3600, 3 * 3600, state.age);
    m.growth.value = state.growth;
    m.weather.value = state.weather;
    m.season.value = state.season;
    m.micro.value = state.micro;
    m.tide.value = state.tide;
    m.land.opacity = state.planets;
    m.water.opacity = state.planets * 0.92;
    if (world.current) world.current.visible = state.planets > 0;
    if (sky.current) {
      camera.getWorldDirection(forward);
      sky.current.position.copy(camera.position).addScaledVector(forward, 700);
      sky.current.quaternion.copy(camera.quaternion);
      const height = 1400 * Math.tan(perspective.fov * Math.PI / 360);
      sky.current.scale.set(height * size.width / size.height, height, 1);
    }
    const [lightX, lightY, lightZ] = worldLight(state);
    m.sunDirection.value.set(lightX, lightY, lightZ).normalize();
    if (sun.current) {
      sun.current.position.set(lightX * 100, lightY * 100, lightZ * 100).add(center);
      sun.current.target.position.copy(center);
      sun.current.target.updateMatrixWorld();
      sun.current.intensity = (1.8 + lightY) * (1.5 - state.weather * 0.35);
      sun.current.color.set(lightY < 0.4 ? "#e6ac82" : "#d0e5ed");
    }
    if (ambient.current) ambient.current.intensity = 0.7 + state.atmosphere * 0.95 + state.micro * 0.3;
    if (birds.current && shadows.current) {
      const show = state.routeAge > 60 * 3600 && state.routeAge < 9 * 86400;
      birds.current.visible = shadows.current.visible = show;
      birds.current.children.forEach((bird, i) => {
        const pose = flockPose(visit.seed, state.age, i);
        bird.position.set(pose.x, pose.y, pose.z).sub(p);
        bird.rotation.y = -Math.PI / 2;
        bird.children[0].rotation.z = pose.flap;
        bird.children[1].rotation.z = -pose.flap;
        const shadow = shadows.current!.children[i];
        // Project both articulated wings from the same bird along the real light ray.
        const projected = projectFlockShadow(pose, [lightX, lightY, lightZ], state.tide);
        shadow.visible = Boolean(projected);
        if (!projected) return;
        const a = projected.matrix, q = projected.center, n = projected.normal;
        shadow.matrixAutoUpdate = false;
        shadow.matrix.set(
          a[0], a[1], a[2], q[0] + n[0] * 0.009 - p.x,
          a[3], a[4], a[5], q[1] + n[1] * 0.009 - p.y,
          a[6], a[7], a[8], q[2] + n[2] * 0.009 - p.z,
          0, 0, 0, 1,
        );
        shadow.matrix.multiply(heading);
        shadow.children[0].rotation.z = pose.flap;
        shadow.children[1].rotation.z = -pose.flap;
      });
    }
    if (micro.current) micro.current.visible = state.distance < 0.04;
    if (animal.current) {
      const time = state.motion;
      animal.current.position.set(Math.sin(time * 0.04) * 0.00018, 0.00016 + Math.sin(time * 0.08) * 0.000025, Math.cos(time * 0.04) * 0.00012);
      animal.current.rotation.set(0.1 * Math.sin(time * 0.1), time * 0.04 + Math.PI / 2, 0.1 * Math.cos(time * 0.08));
      animal.current.children.slice(2).forEach((leg, i) => { leg.rotation.z = Math.sin(time * 2 + i) * 0.25; });
    }
  }, -3);

  return <>
    <mesh ref={sky} name="WorldSky" renderOrder={-1000} frustumCulled={false} material={m.sky}>
      <planeGeometry args={[1, 1]} />
    </mesh>
    <ambientLight ref={ambient} intensity={0.7} color="#b4cdd0" />
    <directionalLight ref={sun} position={[80, 25, 45]} intensity={1.5} />
    <group ref={world} name="ProceduralWorld">
      <mesh name="WorldGlobe" geometry={resources.terrain.globe} material={m.land} dispose={null} />
      <mesh name="SplitHeadland" geometry={resources.terrain.cap} material={m.land} dispose={null} />
      <group position={center}>
        <mesh material={m.water}><sphereGeometry args={[RADIUS, 128, 96]} /></mesh>
        <mesh material={m.cloud}><sphereGeometry args={[RADIUS + 3.6, 96, 64]} /></mesh>
        {Array.from({ length: 5 }, (_, i) => <mesh key={i} position={[-100 - i * 36, -55 + noise(visit.seed, i) * 80, -180 - i * 70]}>
          <sphereGeometry args={[2 + noise(visit.seed, i + 8) * 7, 32, 24]} />
          <meshStandardMaterial color={i % 2 ? "#614b5b" : "#476b74"} roughness={0.9} />
        </mesh>)}
      </group>
      <group ref={birds} name="HeadlandFlock">
        {Array.from({ length: 9 }, (_, i) => <group key={i}>
          <mesh geometry={resources.wing} material={resources.wingMat} dispose={null} />
          <mesh geometry={resources.wing} material={resources.wingMat} scale={[-1, 1, 1]} dispose={null} />
          <mesh scale={[0.04, 0.035, 0.15]}><sphereGeometry args={[1, 8, 8]} /><meshStandardMaterial color="#34313b" /></mesh>
        </group>)}
      </group>
      <group ref={shadows} name="FlockShadows">
        {Array.from({ length: 9 }, (_, i) => <group key={i}>
          <mesh geometry={resources.wing} material={resources.shadowMat} dispose={null} />
          <mesh geometry={resources.wing} material={resources.shadowMat} scale={[-1, 1, 1]} dispose={null} />
          <mesh scale={[0.04, 0.035, 0.15]} material={resources.shadowMat} dispose={null}><sphereGeometry args={[1, 8, 8]} /></mesh>
        </group>)}
      </group>
    </group>
    <group ref={micro} name="TidePoolMicrocosm">
      <mesh geometry={resources.floor} material={resources.sand} dispose={null} />
      <mesh position={[-0.0004, -0.00004, -0.00015]} geometry={resources.grain} material={resources.sand} dispose={null} />
      <points geometry={resources.particles} material={resources.silt} dispose={null} frustumCulled={false} />
      <group ref={animal} name="ProceduralCopepod" scale={0.00009}>
        <mesh geometry={resources.body} material={m.glass} dispose={null} />
        <mesh scale={[0.18, 0.13, 0.8]}><sphereGeometry args={[1, 12, 8]} /><primitive attach="material" object={resources.organs} /></mesh>
        {Array.from({ length: 10 }, (_, i) => <group key={i} position={[0, 0, -0.9 + Math.floor(i / 2) * 0.32]}>
          <mesh rotation={[0, (i % 2 ? 1 : -1) * 0.8, 0.3]} position={[(i % 2 ? 1 : -1) * 0.5, 0, 0]} scale={[0.85, 0.025, 0.025]}>
            <sphereGeometry args={[1, 8, 6]} /><primitive attach="material" object={m.glass} />
          </mesh>
        </group>)}
      </group>
    </group>
  </>;
}
