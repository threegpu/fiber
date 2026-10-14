import React, { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { HUD_BOTTOM_CLEARANCE, PHONE_WIDTH, useTopClearance } from "../lib/phone-layout";
import { useFrame, useThree } from "@react-three/fiber";
import type * as THREE from "three/webgpu";

interface Stats {
  fps: number;
  drawCalls: number;
  triangles: number;
  computeCalls: number;
  memoryMB: number;
  textures: number;
  geometries: number;
  programs: number;
}

type Listener = (s: Stats) => void;
const listeners = new Set<Listener>();
let latestStats: Stats | null = null;

function formatK(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + "M";
  if (n >= 1_000) return (n / 1_000).toFixed(1) + "K";
  return String(n);
}

export function StatsProbe() {
  const gl = useThree((s) => s.gl) as unknown as THREE.WebGPURenderer;
  const frames = useRef(0);
  const lastTime = useRef(performance.now());

  useFrame(() => {
    frames.current++;
    const now = performance.now();
    const elapsed = now - lastTime.current;
    if (elapsed < 1000) return;

    const info = gl.info;
    const stats: Stats = {
      fps: Math.round((frames.current * 1000) / elapsed),
      drawCalls: info.render.drawCalls,
      triangles: info.render.triangles,
      computeCalls: info.compute.frameCalls,
      memoryMB: Math.round((info.memory.total / (1024 * 1024)) * 10) / 10,
      textures: info.memory.textures,
      geometries: info.memory.geometries,
      programs: info.memory.programs,
    };
    frames.current = 0;
    lastTime.current = now;
    latestStats = stats;
    listeners.forEach((fn) => fn(stats));
  });

  return null;
}

export function PerformanceHud({ children }: { children: React.ReactNode }) {
  const [stats, setStats] = useState<Stats | null>(latestStats);
  const [collapsed, setCollapsed] = useState(false);
  const phone = useWindowDimensions().width < PHONE_WIDTH;
  const insets = useSafeAreaInsets();
  const topClearance = useTopClearance();

  useEffect(() => {
    const listener: Listener = (s) => setStats(s);
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, []);

  return (
    <View style={styles.root}>
      {children}
      {stats && (
        <Pressable
          testID="perf-hud"
          style={[styles.container, phone ? { left: 8, bottom: insets.bottom + HUD_BOTTOM_CLEARANCE } : { top: topClearance + 8, left: 8 }]}
          onPress={() => setCollapsed((c) => !c)}
        >
          <Text style={styles.toggle}>
            {collapsed ? `${stats.fps} fps ▸` : `${stats.fps} fps ▾`}
          </Text>
          {!collapsed && (
            <View style={styles.details}>
              <Text style={styles.stat}>{`draw: ${stats.drawCalls}`}</Text>
              <Text style={styles.stat}>{`tris: ${formatK(stats.triangles)}`}</Text>
              {stats.computeCalls > 0 && (
                <Text style={styles.stat}>{`compute: ${stats.computeCalls}`}</Text>
              )}
              <Text style={styles.stat}>{`mem: ${stats.memoryMB} MB`}</Text>
              <Text style={styles.stat}>{`tex: ${stats.textures}  geo: ${stats.geometries}  prog: ${stats.programs}`}</Text>
            </View>
          )}
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  container: {
    position: "absolute",
    backgroundColor: "#000000bb",
    borderRadius: 6,
    padding: 6,
    minWidth: 90,
  },
  toggle: {
    color: "#4caf50",
    fontSize: 13,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  details: { marginTop: 4, gap: 1 },
  stat: {
    color: "#ccc",
    fontSize: 11,
    fontVariant: ["tabular-nums"],
  },
});
