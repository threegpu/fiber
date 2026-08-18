import React, { useCallback, useRef, useState } from "react";
import {
  LayoutChangeEvent,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";

export interface SliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
}

export function Slider({ label, value, min, max, step = 0.01, onChange }: SliderProps) {
  const trackRef = useRef<View>(null);
  const layoutWidth = useRef(1);
  const fraction = Math.max(0, Math.min(1, (value - min) / (max - min)));

  const onLayout = useCallback((e: LayoutChangeEvent) => {
    layoutWidth.current = Math.max(1, e.nativeEvent.layout.width);
  }, []);

  const valueFromPageX = useCallback(
    (pageX: number) => {
      const node = trackRef.current as unknown as { getBoundingClientRect?: () => DOMRect };
      if (!node?.getBoundingClientRect) return;
      const rect = node.getBoundingClientRect();
      const localX = pageX - rect.left;
      const frac = Math.max(0, Math.min(1, localX / rect.width));
      const raw = min + frac * (max - min);
      const snapped = Math.round(raw / step) * step;
      const clamped = Math.max(min, Math.min(max, snapped));
      if (Number.isFinite(clamped)) onChange(clamped);
    },
    [min, max, step, onChange],
  );

  const handlePress = useCallback(
    (e: { nativeEvent: { pageX?: number; locationX?: number } }) => {
      const pageX = e.nativeEvent.pageX;
      if (typeof pageX === "number" && Number.isFinite(pageX)) {
        valueFromPageX(pageX);
      }
    },
    [valueFromPageX],
  );

  const display =
    step >= 1 ? String(Math.round(value)) : value.toFixed(step < 0.1 ? 2 : 1);

  return (
    <View style={s.row}>
      <Text style={s.label}>{label}</Text>
      <Pressable
        ref={trackRef as React.Ref<View>}
        style={s.track}
        onPress={handlePress}
        onLayout={onLayout}
      >
        <View style={[s.fill, { width: `${fraction * 100}%` }]} />
      </Pressable>
      <Text style={s.value}>{display}</Text>
    </View>
  );
}

export interface ToggleProps {
  label: string;
  value: boolean;
  onChange: (v: boolean) => void;
}

export function Toggle({ label, value, onChange }: ToggleProps) {
  return (
    <Pressable style={s.row} onPress={() => onChange(!value)}>
      <Text style={s.label}>{label}</Text>
      <View style={[s.toggleBox, value && s.toggleOn]}>
        <Text style={s.toggleText}>{value ? "ON" : "OFF"}</Text>
      </View>
    </Pressable>
  );
}

export interface SelectProps<T extends string> {
  label: string;
  value: T;
  options: readonly T[];
  onChange: (v: T) => void;
}

export function Select<T extends string>({
  label,
  value,
  options,
  onChange,
}: SelectProps<T>) {
  return (
    <View style={s.row}>
      <Text style={s.label}>{label}</Text>
      <View style={s.options}>
        {options.map((opt) => (
          <Pressable
            key={opt}
            style={[s.option, value === opt && s.optionActive]}
            onPress={() => onChange(opt)}
          >
            <Text style={[s.optionText, value === opt && s.optionTextActive]}>
              {opt}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

export interface ColorPickerProps {
  label: string;
  value: string;
  colors: readonly string[];
  onChange: (v: string) => void;
}

export function ColorPicker({ label, value, colors, onChange }: ColorPickerProps) {
  return (
    <View style={s.row}>
      <Text style={s.label}>{label}</Text>
      <View style={s.options}>
        {colors.map((c) => (
          <Pressable
            key={c}
            style={[s.swatch, { backgroundColor: c }, value === c && s.swatchActive]}
            onPress={() => onChange(c)}
          />
        ))}
      </View>
    </View>
  );
}

export function ControlPanel({ children }: { children: React.ReactNode }) {
  const [collapsed, setCollapsed] = useState(true);

  return (
    <View style={s.container}>
      <Pressable
        style={s.tab}
        onPress={() => setCollapsed((c) => !c)}
      >
        <Text style={s.tabText}>{collapsed ? "Controls ▴" : "Controls ▾"}</Text>
      </Pressable>
      {!collapsed && (
        <ScrollView
          style={s.panel}
          contentContainerStyle={s.panelContent}
          horizontal={false}
        >
          {children}
        </ScrollView>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  container: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    alignItems: "center",
  },
  tab: {
    backgroundColor: "#000000cc",
    paddingHorizontal: 16,
    paddingVertical: 6,
    borderTopLeftRadius: 8,
    borderTopRightRadius: 8,
  },
  tabText: { color: "#4caf50", fontSize: 13, fontWeight: "700" },
  panel: {
    backgroundColor: "#000000dd",
    width: "100%",
    maxHeight: 260,
    maxWidth: 480,
  },
  panelContent: { padding: 12, gap: 8 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 28,
  },
  label: {
    color: "#aaa",
    fontSize: 12,
    width: 80,
    textAlign: "right",
  },
  track: {
    flex: 1,
    height: 18,
    backgroundColor: "#333",
    borderRadius: 4,
    overflow: "hidden",
    justifyContent: "center",
  },
  fill: {
    height: "100%",
    backgroundColor: "#4caf50",
    borderRadius: 4,
  },
  value: {
    color: "#ccc",
    fontSize: 12,
    width: 44,
    fontVariant: ["tabular-nums"],
  },
  toggleBox: {
    backgroundColor: "#333",
    borderRadius: 4,
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  toggleOn: { backgroundColor: "#2e7d32" },
  toggleText: { color: "#fff", fontSize: 11, fontWeight: "600" },
  options: { flexDirection: "row", gap: 4, flexWrap: "wrap" },
  option: {
    backgroundColor: "#333",
    borderRadius: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  optionActive: { backgroundColor: "#2e7d32" },
  optionText: { color: "#999", fontSize: 11 },
  optionTextActive: { color: "#fff", fontWeight: "600" },
  swatch: {
    width: 22,
    height: 22,
    borderRadius: 4,
    borderWidth: 2,
    borderColor: "transparent",
  },
  swatchActive: { borderColor: "#fff" },
});
