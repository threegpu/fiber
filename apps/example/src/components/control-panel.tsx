import React, { useCallback, useRef, useState } from "react";
import {
  LayoutChangeEvent,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { HEADER_OVERLAP, PHONE_WIDTH } from "../lib/phone-layout";

// ── Group ──────────────────────────────────────────────────────────────

export interface GroupProps {
  title: string;
  closed?: boolean;
  children: React.ReactNode;
}

export function Group({ title, closed: initialClosed = false, children }: GroupProps) {
  const [closed, setClosed] = useState(initialClosed);
  return (
    <View style={s.group}>
      <Pressable onPress={() => setClosed((c) => !c)}>
        <Text style={s.groupTitle}>
          {closed ? "▸ " : "▾ "}
          {title}
        </Text>
      </Pressable>
      {!closed && <View style={s.groupBody}>{children}</View>}
    </View>
  );
}

// ── Slider ─────────────────────────────────────────────────────────────

export interface SliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  digits?: number;
  onChange: (v: number) => void;
}

export function Slider({
  label,
  value,
  min,
  max,
  step = 0.01,
  unit = "",
  digits,
  onChange,
}: SliderProps) {
  const trackRef = useRef<View>(null);

  const dig = digits ?? (step >= 1 ? 0 : step >= 0.1 ? 1 : step >= 0.01 ? 2 : 4);
  const display = value.toFixed(dig) + unit;
  const fraction = Math.max(0, Math.min(1, (value - min) / (max - min)));

  const valueFromPageX = useCallback(
    (pageX: number) => {
      const node = trackRef.current as unknown as { getBoundingClientRect?: () => DOMRect };
      if (!node?.getBoundingClientRect) return;
      const rect = node.getBoundingClientRect();
      const frac = Math.max(0, Math.min(1, (pageX - rect.left) / rect.width));
      const raw = min + frac * (max - min);
      const snapped = Math.round(raw / step) * step;
      const clamped = Math.max(min, Math.min(max, snapped));
      if (Number.isFinite(clamped)) onChange(clamped);
    },
    [min, max, step, onChange],
  );

  const handlePress = useCallback(
    (e: { nativeEvent: { pageX?: number } }) => {
      const px = e.nativeEvent.pageX;
      if (typeof px === "number" && Number.isFinite(px)) valueFromPageX(px);
    },
    [valueFromPageX],
  );

  return (
    <View style={s.sliderFull}>
      <View style={s.sliderHeader}>
        <Text style={s.sliderLabel}>{label}</Text>
        <Text style={s.sliderValue}>{display}</Text>
      </View>
      <Pressable
        ref={trackRef as React.Ref<View>}
        style={s.track}
        onPress={handlePress}
      >
        <View style={[s.fill, { width: `${fraction * 100}%` }]} />
        <View style={[s.thumb, { left: `${fraction * 100}%` }]} />
      </Pressable>
    </View>
  );
}

// ── Toggle ─────────────────────────────────────────────────────────────

export interface ToggleProps {
  label: string;
  value: boolean;
  onChange: (v: boolean) => void;
}

export function Toggle({ label, value, onChange }: ToggleProps) {
  return (
    <Pressable style={s.row} onPress={() => onChange(!value)}>
      <Text style={s.rowLabel}>{label}</Text>
      <View style={[s.toggleBox, value && s.toggleOn]}>
        <Text style={s.toggleText}>{value ? "ON" : "OFF"}</Text>
      </View>
    </Pressable>
  );
}

// ── Select ─────────────────────────────────────────────────────────────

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
      <Text style={s.rowLabel}>{label}</Text>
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

// ── ColorPicker ────────────────────────────────────────────────────────

export interface ColorPickerProps {
  label: string;
  value: string;
  colors: readonly string[];
  onChange: (v: string) => void;
}

export function ColorPicker({ label, value, colors, onChange }: ColorPickerProps) {
  return (
    <View style={s.row}>
      <Text style={s.rowLabel}>{label}</Text>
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

// ── Presets ─────────────────────────────────────────────────────────────

export interface PresetsProps<T extends string> {
  presets: Record<T, Record<string, unknown>>;
  onApply: (values: Record<string, unknown>) => void;
}

export function Presets<T extends string>({ presets, onApply }: PresetsProps<T>) {
  const names = Object.keys(presets) as T[];
  return (
    <View style={s.row}>
      <View style={s.options}>
        {names.map((name) => (
          <Pressable
            key={name}
            style={s.preset}
            onPress={() => onApply(presets[name])}
          >
            <Text style={s.presetText}>{name}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

// ── ControlPanel ───────────────────────────────────────────────────────

export function ControlPanel({
  title,
  children,
}: {
  title?: string;
  children: React.ReactNode;
}) {
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [collapsed, setCollapsed] = useState(width < PHONE_WIDTH);
  const panelWidth = Math.min(PANEL_WIDTH, Math.round(width * PANEL_SHARE));

  return (
    <View style={[s.container, { width: panelWidth, top: insets.top + HEADER_OVERLAP }, !collapsed && s.containerOpen]}>
      <Pressable
        style={s.header}
        onPress={() => setCollapsed((c) => !c)}
      >
        <Text style={s.headerTitle}>{title ?? "CONTROLS"}</Text>
        <Text style={s.headerToggle}>{collapsed ? "▸" : "▾"}</Text>
      </Pressable>
      {!collapsed && (
        <ScrollView
          style={s.panel}
          contentContainerStyle={s.panelContent}
        >
          {children}
        </ScrollView>
      )}
    </View>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────

// Docked right. Open, it runs the full height; collapsed, it is just the header.
// On a phone the panel takes under half the width and starts collapsed, so the
// scene is not buried under it.
const PANEL_WIDTH = 260;
const PANEL_SHARE = 0.45;

const ACC = "#5fd0e8";
const DIM = "#7a8fa0";
const BG = "rgba(10,16,22,0.88)";
const LINE = "rgba(140,200,230,0.16)";

const s = StyleSheet.create({
  container: {
    position: "absolute",
    top: 0,
    right: 0,
    backgroundColor: BG,
  },
  containerOpen: {
    bottom: 0,
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: LINE,
  },
  headerTitle: {
    color: ACC,
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 2,
  },
  headerToggle: { color: DIM, fontSize: 12 },
  panel: { flex: 1 },
  panelContent: { paddingHorizontal: 12, paddingVertical: 8 },

  group: {
    borderTopWidth: 1,
    borderTopColor: LINE,
    marginTop: 8,
    paddingTop: 6,
  },
  groupTitle: {
    color: ACC,
    fontSize: 10,
    fontWeight: "600",
    letterSpacing: 1.5,
    textTransform: "uppercase",
    marginBottom: 4,
  },
  groupBody: { gap: 2 },

  sliderFull: { marginVertical: 3 },
  sliderHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 1,
  },
  sliderLabel: { color: DIM, fontSize: 11 },
  sliderValue: {
    color: "#ccc",
    fontSize: 11,
    fontVariant: ["tabular-nums"],
  },
  track: {
    height: 16,
    justifyContent: "center",
  },
  fill: {
    position: "absolute",
    left: 0,
    top: 7,
    height: 2,
    backgroundColor: "rgba(140,200,230,0.24)",
    borderRadius: 1,
  },
  thumb: {
    position: "absolute",
    top: 3,
    width: 10,
    height: 10,
    marginLeft: -5,
    borderRadius: 5,
    backgroundColor: ACC,
  },

  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginVertical: 3,
    minHeight: 24,
  },
  rowLabel: { color: DIM, fontSize: 11, flex: 1 },

  toggleBox: {
    backgroundColor: "#1a242e",
    borderRadius: 4,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderWidth: 1,
    borderColor: LINE,
  },
  toggleOn: { backgroundColor: "#1a3a2e", borderColor: ACC },
  toggleText: { color: "#ccc", fontSize: 10, fontWeight: "600" },

  options: { flexDirection: "row", gap: 4, flexWrap: "wrap" },
  option: {
    backgroundColor: "#1a242e",
    borderRadius: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderWidth: 1,
    borderColor: LINE,
  },
  optionActive: { borderColor: ACC, backgroundColor: "#1a3a3e" },
  optionText: { color: DIM, fontSize: 10 },
  optionTextActive: { color: "#ccc", fontWeight: "600" },

  swatch: {
    width: 22,
    height: 22,
    borderRadius: 4,
    borderWidth: 2,
    borderColor: "transparent",
  },
  swatchActive: { borderColor: "#fff" },

  preset: {
    backgroundColor: "#1a242e",
    borderRadius: 4,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderWidth: 1,
    borderColor: LINE,
  },
  presetText: { color: DIM, fontSize: 10 },
});
