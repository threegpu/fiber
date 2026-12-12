import * as THREE from "three/webgpu";
import { attribute, cameraPosition, float, fract, mix, normalLocal, normalWorld, output, positionLocal, positionWorld, reflect, sin, smoothstep, step, transformNormalToView, uniform, uv, vec2, vec3, vec4, vertexColor } from "three/tsl";

import { poolPoint, RADIUS, smooth, type WorldState } from "./world-state";

/** Stable uniform identities. Neither seeking nor seasons replace materials or geometry. */
export function worldMaterials(seed: number) {
  const time = uniform(0), skyTime = uniform(0), drift = uniform(0), opening = uniform(0), ignition = uniform(0), growth = uniform(0);
  const season = uniform(0.5), weather = uniform(0.5), micro = uniform(0), underwaterMix = uniform(0).setName("underwaterMix"), tide = uniform(0);
  const sedimentReveal = uniform(0).setName("sedimentReveal"), microReveal = uniform(0).setName("microReveal");
  const cameraWaterDepth = uniform(0).setName("cameraWaterDepth");
  const poolOrigin = uniform(new THREE.Vector3(...poolPoint(seed)));
  const pocketCenter = uniform(new THREE.Vector2(0.23, 0.03));
  const surface = uniform(0), sunOn = uniform(0), sunDirection = uniform(new THREE.Vector3(0, 0.2, -1).normalize());
  const sky = new THREE.MeshBasicNodeMaterial({ depthWrite: false, depthTest: false, toneMapped: false });
  const p = uv().sub(0.5);
  const curl = sin(p.y.mul(8).add(sin(p.x.mul(5)).mul(1.2)).add(skyTime.mul(2))).mul(0.065);
  const ray = positionWorld.sub(cameraPosition).normalize();
  const edge = p.x.add(curl).add(p.y.mul(0.4)).add(0.48).sub(opening.mul(0.026));
  // Density detail follows the viewing ray, while
  // the foreground wisp passes the slower, thinner strands behind it.
  const q = ray.mul(31).add(cameraPosition.mul(0.008));
  const detail = sin(q.x.mul(2.7).add(sin(q.z.mul(3.1))).add(opening.mul(0.7)))
    .mul(sin(q.y.mul(3.3).add(q.z.mul(1.7)))).mul(0.3).add(0.65);
  const threads = sin(q.y.mul(11).add(sin(q.x.mul(7))).add(q.z.mul(5))).mul(0.12).add(0.88);
  const veil = edge.add(sin(q.z.mul(2).add(q.y)).mul(0.012)).abs().mul(-34).exp().mul(detail).mul(threads);
  const distant = p.x.add(curl.mul(0.65)).add(p.y.mul(0.4)).add(0.54).sub(opening.mul(0.005))
    .add(sin(ray.y.mul(70).add(ray.z.mul(23))).mul(0.012)).abs().mul(-65).exp();
  const copperEdge = p.x.add(curl).add(p.y.mul(0.4)).add(0.545).sub(opening.mul(0.006));
  const filament = copperEdge.add(sin(p.y.mul(13).add(skyTime)).mul(0.015)).abs().mul(-160).exp();
  const cells = p.add(vec2(drift, 0)).mul(vec2(700, 420));
  const hash = fract(sin(cells.floor().dot(vec2(12.9898, 78.233)).add(seed % 10000)).mul(43758.5453));
  const star = float(1).sub(cells.fract().sub(0.5).length().mul(4)).max(0).pow(4).mul(step(0.997, hash));
  const pocket = p.sub(pocketCenter).length();
  const fire = pocket.mul(-45).exp().mul(ignition);
  const space = vec3(0.0018, 0.0024, 0.0045)
    .add(vec3(0.15, 0.043, 0.27).mul(veil))
    .add(vec3(0.045, 0.018, 0.095).mul(distant))
    .add(vec3(0.22, 0.083, 0.035).mul(filament).mul(0.5))
    .add(vec3(0.36, 0.43, 0.55).mul(star))
    .add(vec3(0.45, 0.12, 0.055).mul(fire));
  const alignment = ray.dot(sunDirection).max(0);
  const disc = smoothstep(0.99965, 0.99995, alignment).mul(0.8).add(alignment.pow(180).mul(0.16));
  const horizon = ray.y.sub(0.01).abs().mul(-8).exp();
  const air = vec3(0.012, 0.038, 0.065).add(vec3(0.13, 0.067, 0.032).mul(horizon));
  const underwater = vec3(0.003, 0.027, 0.036).add(vec3(0.015, 0.045, 0.05).mul(ray.y.max(0)));
  sky.colorNode = mix(mix(space, air, surface), underwater, underwaterMix)
    .add(vec3(1, 0.56, 0.27).mul(disc).mul(sunOn).mul(float(1).sub(underwaterMix)));

  const land = new THREE.MeshStandardNodeMaterial({ roughness: 0.94 });
  const green = mix(vec3(0.025, 0.11, 0.065), vec3(0.17, 0.12, 0.045), season);
  const grain = sin(positionLocal.x.mul(37).add(sin(positionLocal.z.mul(53)))).mul(0.035).add(0.96);
  const front = positionLocal.z.mul(0.035).add(0.4).add(sin(positionLocal.x.mul(1.3).add(seed % 100)).mul(0.04)).clamp(0.02, 0.83);
  const spreading = smoothstep(front, front.add(0.15), growth);
  land.colorNode = mix(vertexColor(), green, attribute<"float">("vegetation", "float").mul(spreading).mul(0.88)).mul(grain);

  const water = new THREE.MeshPhysicalNodeMaterial({ roughness: 0.32, metalness: 0.08, side: THREE.DoubleSide, transparent: true, depthWrite: false, opacity: 0.92 });
  const wave = sin(positionLocal.x.mul(13).add(time.mul(0.06)))
    .mul(sin(positionLocal.z.mul(19).sub(time.mul(0.08))));
  const fresnel = float(1).sub(normalWorld.dot(cameraPosition.sub(positionWorld).normalize()).abs()).pow(3);
  water.colorNode = mix(vec3(0.012, 0.085, 0.105), vec3(0.13, 0.2, 0.24), fresnel).add(wave.mul(0.006));
  water.positionNode = positionLocal.normalize().mul(positionLocal.length().add(wave.mul(0.006)).add(tide));
  water.normalNode = transformNormalToView(normalLocal.add(vec3(sin(positionLocal.x.mul(13).add(time.mul(0.06))).mul(0.035), 0,
    sin(positionLocal.z.mul(19).sub(time.mul(0.08))).mul(0.035))).normalize());
  const reflectedSun = reflect(sunDirection.negate(), normalWorld).dot(cameraPosition.sub(positionWorld).normalize()).max(0);
  const reflection = reflectedSun.pow(180).mul(0.8).add(reflectedSun.pow(24).mul(0.045));
  water.emissiveNode = vec3(0.008, 0.022, 0.028).add(vec3(0.9, 0.47, 0.17).mul(reflection).mul(surface).mul(sunOn));

  const cloud = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide });
  const bands = sin(positionLocal.x.mul(0.23).add(skyTime)).mul(sin(positionLocal.z.mul(0.35))).add(0.15).max(0);
  cloud.colorNode = vec3(0.18, 0.22, 0.28);
  cloud.opacityNode = bands.pow(3).mul(weather).mul(0.22).mul(float(1).sub(micro)).mul(float(1).sub(surface.mul(0.65)));

  const glass = new THREE.MeshPhysicalNodeMaterial({ color: "#b8e5df", transparent: true, opacity: 0.18, roughness: 0.16, metalness: 0.15, side: THREE.DoubleSide, depthWrite: false });
  const rim = float(1).sub(normalWorld.dot(cameraPosition.sub(positionWorld).normalize()).abs()).pow(2);
  glass.opacityNode = rim.mul(0.46).add(0.065).mul(microReveal);
  glass.emissiveNode = vec3(0.14, 0.42, 0.46).mul(rim.pow(1.4));
  const sand = new THREE.MeshStandardNodeMaterial({ roughness: 0.78 });
  const grit = sin(positionLocal.x.mul(170000).add(sin(positionLocal.z.mul(130000))))
    .mul(sin(positionLocal.z.mul(190000).add(positionLocal.y.mul(210000)))).mul(0.5).add(0.5);
  const sediment = float(1).sub(smoothstep(0.011, 0.0145, positionLocal.xz.length())).mul(sedimentReveal);
  sand.normalNode = transformNormalToView(mix(attribute<"vec3">("bedNormal", "vec3"), normalLocal, sediment)).normalize();
  sand.colorNode = mix(land.colorNode, mix(vec3(0.12, 0.14, 0.13), vec3(0.37, 0.34, 0.24), grit), sediment);
  sand.roughnessNode = mix(float(0.94), float(0.78), sediment);
  const caustic = sin(positionLocal.x.mul(18000).add(sin(positionLocal.z.mul(11000).add(time.mul(0.08)))).add(time.mul(0.04)))
    .add(sin(positionLocal.z.mul(16000).sub(time.mul(0.06)))).abs().mul(-9).exp();
  sand.emissiveNode = vec3(0.025, 0.065, 0.075).add(vec3(0.16, 0.3, 0.28).mul(caustic)).mul(micro).mul(sediment);
  // Absorb the final lit colour, so warm light cannot turn the submerged wall
  // brown again. Rebasing keeps the camera-to-fragment distance precise.
  const fragmentDepth = float(RADIUS).add(tide).sub(positionWorld.add(poolOrigin).length());
  // Clip the view segment at the locally linear water surface.
  const submergedFraction = cameraWaterDepth.max(0).add(fragmentDepth.max(0))
    .div(cameraWaterDepth.abs().add(fragmentDepth.abs()).max(0.0000001));
  const waterViewLength = positionWorld.distance(cameraPosition).mul(submergedFraction).toVar("waterViewLength");
  const transmission = waterViewLength.mul(vec3(-80, -32, -22)).exp();
  // Establish the water colour before dissolving the visible interface.
  // Both images then agree when that interface leaves the camera frustum.
  const attenuation = mix(vec3(1), transmission, smoothstep(0, 0.025, underwaterMix));
  // NeutralToneMapping maps this scattering colour to about (20, 78, 86) sRGB.
  const waterColour = uniform(new THREE.Vector3(0.0335, 0.1025, 0.1195)).setName("waterAbsorptionColour");
  for (const material of [land, sand, glass]) {
    material.outputNode = vec4(output.rgb.mul(attenuation).add(waterColour.mul(vec3(1).sub(attenuation))), output.a);
  }
  const grainMaterial = sand.clone();
  grainMaterial.transparent = true;
  grainMaterial.depthWrite = false;
  grainMaterial.normalNode = null;
  grainMaterial.opacityNode = microReveal;
  return { waterColour, grain: grainMaterial, sedimentReveal, microReveal, cameraWaterDepth, time, skyTime, drift, opening, ignition, growth, season, weather, micro, underwaterMix, tide, pocketCenter, surface, sunOn, sunDirection, sky, land, water, cloud, glass, sand };
}

/** One state value drives the tested uniform and every submerged material. */
export function updateWorldWater(materials: ReturnType<typeof worldMaterials>, state: WorldState) {
  materials.sedimentReveal.value = 1 - smooth(0.001, 0.008, state.distance);
  materials.microReveal.value = 1 - smooth(0.006, 0.04, state.distance);
  materials.underwaterMix.value = state.underwater;
  materials.cameraWaterDepth.value = state.waterDepth;
  materials.tide.value = state.tide;
  // Dissolve only while the interface passes the eye. Restore its underside
  // once submerged, so looking up still shows the moving water ceiling.
  const interfaceAtEye = smooth(0.025, 0.15, state.underwater) * (1 - smooth(0.025, 0.04, state.waterDepth));
  materials.water.opacity = state.planets * 0.92 * (1 - interfaceAtEye);
}
