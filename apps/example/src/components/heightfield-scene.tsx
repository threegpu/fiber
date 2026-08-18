// THE SPIKE (everygame Phase S-B, item A1): can a live-updated height texture
// displace a mesh in the VERTEX stage, on every venue this engine ships to?
//
// The water field is 64² scalars the sim recomputes every tick, and the sea
// surface has to be displaced by them. Three things have to be true at once and
// only the first is already known:
//
//   1. A texture can be MUTATED live under WebGPU. Known: catalog #50 proved it
//      for a CanvasTexture (and noted #41's prohibition is geometry-specific).
//   2. It can be SAMPLED IN THE VERTEX STAGE. WebGPU forbids implicit-LOD
//      sampling outside the fragment stage, so this wants an explicit level —
//      `.level(float(0))` in TSL.
//   3. Its FORMAT survives on web, iOS, Android and rn-macos. `r32float` is not
//      filterable in core WebGPU (it needs the `float32-filterable` feature);
//      16-bit float is filterable in core. RGBA8 is filterable everywhere but
//      CANNOT be bilinear-filtered as a packed number — interpolating the bytes
//      of an encoded float is nonsense — so it would need manual taps.
//
// This route runs the three candidates side by side over the SAME animated
// height data, so a venue that breaks one of them shows exactly which.
//
// Read it as: three ridges rolling through three strips. Any strip that is flat,
// black, banded, or stepped where its neighbours are smooth has failed, and the
// label under it names the format to stop planning around.

import React, { useEffect, useMemo, useRef } from "react";
import { StyleSheet, Text, View } from "react-native";
import * as THREE from "three/webgpu";
import { texture, positionLocal, vec3, float, uv } from "three/tsl";
import { Canvas } from "@react-native-three/fiber";
import { useFrame } from "@react-three/fiber";
import { PerformanceHud, StatsProbe } from "./performance-hud";

/** The field's shape — the same 64² the sim runs, so this measures the real case. */
const N = 64;
/** World size of one strip. */
const SPAN = 40;

type Candidate = {
  key: string;
  label: string;
  /** Build an empty texture of this format, or null if the platform rejects it. */
  make: () => THREE.DataTexture | null;
  /** Write the height field into the texture's buffer. */
  write: (tex: THREE.DataTexture, heights: Float32Array) => void;
};

/** Half-float bits from a JS number — 16-bit float is filterable in core WebGPU,
 *  which is what makes this candidate interesting. No Math.* beyond fround. */
function toHalf(v: number): number {
  const f = new Float32Array(1);
  const i = new Int32Array(f.buffer);
  f[0] = v;
  const x = i[0];
  const sign = (x >>> 16) & 0x8000;
  let exp = (x >>> 23) & 0xff;
  let man = x & 0x7fffff;
  if (exp === 0xff) return sign | 0x7c00 | (man ? 0x200 : 0);
  exp = exp - 127 + 15;
  if (exp >= 0x1f) return sign | 0x7c00;
  if (exp <= 0) return sign;
  man = man >> 13;
  return sign | (exp << 10) | man;
}

const CANDIDATES: Candidate[] = [
  {
    key: "r32f",
    label: "R32F (float32)",
    make: () => {
      const t = new THREE.DataTexture(new Float32Array(N * N), N, N, THREE.RedFormat, THREE.FloatType);
      t.minFilter = t.magFilter = THREE.LinearFilter;
      t.needsUpdate = true;
      return t;
    },
    write: (tex, h) => {
      (tex.image.data as Float32Array).set(h);
      tex.needsUpdate = true;
    },
  },
  {
    key: "r16f",
    label: "R16F (half float)",
    make: () => {
      const t = new THREE.DataTexture(new Uint16Array(N * N), N, N, THREE.RedFormat, THREE.HalfFloatType);
      t.minFilter = t.magFilter = THREE.LinearFilter;
      t.needsUpdate = true;
      return t;
    },
    write: (tex, h) => {
      const d = tex.image.data as Uint16Array;
      for (let i = 0; i < h.length; i++) d[i] = toHalf(h[i]);
      tex.needsUpdate = true;
    },
  },
  {
    key: "rgba8",
    label: "RGBA8 (encoded, NEAREST)",
    make: () => {
      const t = new THREE.DataTexture(new Uint8Array(N * N * 4), N, N, THREE.RGBAFormat, THREE.UnsignedByteType);
      // NEAREST on purpose: bilinear on a packed float interpolates the BYTES,
      // which is garbage. This candidate's honest form is stepped, and the point
      // of showing it is that the step is what you would be choosing.
      t.minFilter = t.magFilter = THREE.NearestFilter;
      t.needsUpdate = true;
      return t;
    },
    write: (tex, h) => {
      const d = tex.image.data as Uint8Array;
      for (let i = 0; i < h.length; i++) {
        // height in [-1, 1] -> 16 bits across R,G
        const u = Math.max(0, Math.min(65535, Math.round((h[i] * 0.5 + 0.5) * 65535)));
        d[i * 4] = u & 0xff;
        d[i * 4 + 1] = (u >> 8) & 0xff;
        d[i * 4 + 2] = 0;
        d[i * 4 + 3] = 255;
      }
      tex.needsUpdate = true;
    },
  },
];

/** One strip: a plane whose vertices are lifted by the texture, in the VERTEX stage. */
function Strip({ candidate, z, heights }: { candidate: Candidate; z: number; heights: Float32Array }) {
  const texRef = useRef<THREE.DataTexture | null>(null);
  const failed = useRef<string | null>(null);

  const material = useMemo(() => {
    let tex: THREE.DataTexture | null = null;
    try {
      tex = candidate.make();
    } catch (e) {
      failed.current = String(e);
      return null;
    }
    texRef.current = tex;
    if (!tex) return null;
    const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.35, metalness: 0 });
    // A distinct tint per candidate: if one strip is missing or two are somehow the
    // same object, the picture says so instead of looking plausibly fine.
    m.color.set(candidate.key === "r32f" ? "#3aa0ff" : candidate.key === "r16f" ? "#4fd18b" : "#e8a33d");
    // THE SAMPLE UNDER TEST. `.level(float(0))` is kept EXPLICIT, but it turns out not to
    // be required: WebGPU has no implicit derivatives outside the fragment stage,
    // yet three's TSL builder emits the explicit-LOD form by itself for a
    // vertex-stage sample. Verified by deleting it — the strip still rendered with
    // no validation error. It stays because the untested venues (iOS, Android,
    // rn-macos) have not earned the same trust, and stating the LOD costs nothing.
    let hNode = texture(tex, uv()).level(float(0)).r;
    if (candidate.key === "rgba8") {
      // decode the 16 bits back out of R,G and undo the [-1,1] mapping
      const t = texture(tex, uv()).level(float(0));
      hNode = t.r.mul(float(255)).add(t.g.mul(float(255)).mul(float(256))).div(float(65535)).sub(float(0.5)).mul(float(2));
    }
    m.positionNode = positionLocal.add(vec3(float(0), float(0), hNode.mul(float(3))));
    return m;
  }, [candidate]);

  useFrame(() => {
    const tex = texRef.current;
    if (tex) candidate.write(tex, heights);
  });


  if (!material) return null;
  return (
    <mesh position={[0, 0.01, z]} rotation={[-Math.PI / 2, 0, 0]} material={material}>
      <planeGeometry args={[SPAN, SPAN / 3, N - 1, Math.floor(N / 3)]} />
    </mesh>
  );
}

function Rig() {
  // One shared, animated height field: three rolling ridges. Every strip reads
  // the same numbers, so any difference on screen is the FORMAT, not the data.
  const heights = useMemo(() => new Float32Array(N * N), []);
  const t = useRef(0);
  useFrame((_s, dt) => {
    t.current += dt;
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const u = i / (N - 1);
        heights[j * N + i] = Math.sin(u * Math.PI * 3 + t.current * 1.5) * 0.8;
      }
    }
  });
  return (
    <>
      <ambientLight intensity={0.6} />
      <directionalLight position={[10, 20, 10]} intensity={2.2} />
      {CANDIDATES.map((c, k) => (
        <Strip key={c.key} candidate={c} z={(k - 1) * (SPAN / 3 + 3)} heights={heights} />
      ))}
    </>
  );
}

export default function HeightfieldScene() {
  return (
    <PerformanceHud>
      <View style={styles.root}>
      <Canvas camera={{ position: [0, 52, 62], fov: 50 }}>
        <StatsProbe />
        <Rig />
      </Canvas>
      <View style={styles.legend} pointerEvents="none">
        {CANDIDATES.map((c) => (
          <Text key={c.key} style={styles.label}>
            {c.label}
          </Text>
        ))}
        <Text style={styles.note}>
          Three ridges rolling through three strips, same data. Flat, black or banded = that format
          does not survive a vertex-stage sample here. RGBA8 is stepped BY DESIGN (nearest).
        </Text>
      </View>
      </View>
    </PerformanceHud>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#0b1020" },
  legend: { position: "absolute", left: 12, top: 12 },
  label: { color: "#cfe6ff", fontSize: 13, fontVariant: ["tabular-nums"] },
  note: { color: "#7f93b0", fontSize: 11, marginTop: 6, maxWidth: 320 },
});
