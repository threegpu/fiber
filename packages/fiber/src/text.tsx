import * as React from "react";
import * as THREE from "three/webgpu";
import {
  clamp,
  float,
  fwidth,
  max,
  min,
  mix,
  texture as textureNode,
  uniform,
  uv,
} from "three/tsl";

import { useTexture } from "./texture";
import type { AssetSource } from "./loaders";

// In-scene text for WebGPU via MSDF bitmap fonts (catalog #39: troika is
// fatal on WebGPU, so this is the cross-platform text path). A font is a
// pre-baked multichannel-SDF atlas (PNG) plus bmfont-format JSON metrics —
// the standard game approach; generate pairs with msdf-bmfont-xml. Layout is
// pure JS, shading is pure TSL, so the same component runs on iOS, Android
// and web.

export interface BmFontChar {
  id: number;
  x: number;
  y: number;
  width: number;
  height: number;
  xoffset: number;
  yoffset: number;
  xadvance: number;
}

/** bmfont JSON metrics for an MSDF atlas (msdf-bmfont-xml output). */
export interface BmFontData {
  info: { size: number; face?: string };
  common: { lineHeight: number; base: number; scaleW: number; scaleH: number };
  chars: BmFontChar[];
  kernings?: Array<{ first: number; second: number; amount: number }>;
}

/** A font for `<Text>`: bmfont JSON metrics + MSDF atlas image. */
export interface FontSource {
  /** bmfont JSON metrics — `require("./MyFont-msdf.json")`. */
  data: BmFontData;
  /** MSDF atlas image — `require("./MyFont-msdf.png")`. */
  atlas: AssetSource;
  /** Distance-field polarity. A-Frame-generated atlases are inverted
   * (negate=true, the default here); msdf-bmfont-xml output wants false. */
  negate?: boolean;
}

/** Props for the `<Text>` component. */
export interface TextProps {
  children: string;
  font: FontSource;
  /** Line height of the text in world units (default 1). */
  fontSize?: number;
  color?: THREE.ColorRepresentation;
  opacity?: number;
  /** Outline thickness in SDF units (0–~0.4). 0 disables the outline. */
  outlineWidth?: number;
  outlineColor?: THREE.ColorRepresentation;
  anchorX?: "left" | "center" | "right";
  anchorY?: "top" | "middle" | "baseline" | "bottom";
  /** Extra advance between glyphs, in em units. */
  letterSpacing?: number;
  /** Line-height multiplier (default 1). */
  lineHeight?: number;
  /** When false, text is only visible from the front (default true). */
  doubleSided?: boolean;
  /** Write depth (default false — right for overlays/labels). */
  depthWrite?: boolean;
  position?: [number, number, number];
  rotation?: [number, number, number];
  scale?: number | [number, number, number];
  renderOrder?: number;
}

interface GlyphLayout {
  positions: Float32Array;
  uvs: Float32Array;
  index: number[];
  width: number;
  /** y of the top edge and bottom edge in y-up layout space. */
  top: number;
  bottom: number;
}

/** bmfont layout, y-up output. Handles both yoffset conventions:
 * top-of-line (msdf-bmfont-xml, offsets >= 0) and baseline-relative
 * (A-Frame fonts, mostly negative offsets) — detected from the data. */
function layoutString(text: string, font: BmFontData, letterSpacing: number, lineHeightMul: number): GlyphLayout {
  const chars = new Map(font.chars.map((c) => [c.id, c]));
  const kern = new Map(
    (font.kernings ?? []).map((k) => [`${k.first},${k.second}`, k.amount]),
  );
  const { scaleW, scaleH, lineHeight, base } = font.common;

  // Baseline-relative fonts place glyph tops via negative offsets from the
  // baseline; top-of-line fonts measure down from the line top.
  const printable = font.chars.filter((c) => c.height > 0);
  const baselineRelative =
    printable.filter((c) => c.yoffset < 0).length > printable.length / 2;

  const positions: number[] = [];
  const uvs: number[] = [];
  const index: number[] = [];

  let penX = 0;
  let lineNo = 0;
  let prev = -1;
  let maxLineWidth = 0;
  let glyphCount = 0;

  for (const ch of text) {
    if (ch === "\n") {
      maxLineWidth = Math.max(maxLineWidth, penX);
      penX = 0;
      lineNo += 1;
      prev = -1;
      continue;
    }
    const rec = chars.get(ch.charCodeAt(0)) ?? chars.get(63); // '?' fallback
    if (!rec) continue;

    penX += kern.get(`${prev},${rec.id}`) ?? 0;

    if (rec.width > 0 && rec.height > 0) {
      // y-down font space: where is the glyph top edge?
      const lineTop = lineNo * lineHeight * lineHeightMul;
      const glyphTop = baselineRelative
        ? lineTop + base + rec.yoffset
        : lineTop + rec.yoffset;

      const x0 = penX + rec.xoffset;
      const x1 = x0 + rec.width;
      const y0 = -glyphTop; // y-up
      const y1 = y0 - rec.height;

      positions.push(x0, y1, 0, x1, y1, 0, x1, y0, 0, x0, y0, 0);
      const u0 = rec.x / scaleW;
      const v0 = rec.y / scaleH;
      const u1 = (rec.x + rec.width) / scaleW;
      const v1 = (rec.y + rec.height) / scaleH;
      uvs.push(u0, v1, u1, v1, u1, v0, u0, v0);
      const i = glyphCount * 4;
      index.push(i, i + 1, i + 2, i, i + 2, i + 3);
      glyphCount += 1;
    }

    penX += rec.xadvance + letterSpacing * font.info.size;
    prev = rec.id;
  }
  maxLineWidth = Math.max(maxLineWidth, penX);

  return {
    positions: new Float32Array(positions),
    uvs: new Float32Array(uvs),
    index,
    width: maxLineWidth,
    top: 0,
    bottom: -(lineNo + 1) * lineHeight * lineHeightMul,
  };
}

/** Median-of-3 MSDF signed distance → antialiased fill and outline bands.
 * With outlineWidth 0 the outer band equals the fill and the outline is a
 * no-op, so one shader serves both. */
type TextUniform<TNodeType, TValue> = THREE.Node<TNodeType> & {
  value: TValue;
};

interface TextUniforms {
  color: TextUniform<"color", THREE.Color>;
  opacity: TextUniform<"float", number>;
  outlineColor: TextUniform<"color", THREE.Color>;
  outlineWidth: TextUniform<"float", number>;
}

function msdfNodes(
  atlas: THREE.Texture,
  negate: boolean,
  uniforms: TextUniforms,
) {
  const s = textureNode(atlas, uv());
  const med = max(min(s.r, s.g), min(max(s.r, s.g), s.b));
  const sd = negate ? float(0.5).sub(med) : med.sub(float(0.5));
  const aa = fwidth(sd);
  const fill = clamp(sd.div(aa).add(float(0.5)), float(0), float(1));
  const outer = clamp(
    sd.add(uniforms.outlineWidth).div(aa).add(float(0.5)),
    float(0),
    float(1),
  );
  return {
    colorNode: mix(uniforms.outlineColor, uniforms.color, fill),
    opacityNode: outer.mul(uniforms.opacity),
  };
}

/** MSDF bitmap text for WebGPU scenes. Pure-JS layout, pure-TSL shading. */
export function Text({
  children,
  font,
  fontSize = 1,
  color = "#ffffff",
  opacity = 1,
  outlineWidth = 0,
  outlineColor = "#000000",
  anchorX = "center",
  anchorY = "middle",
  letterSpacing = 0,
  lineHeight = 1,
  doubleSided = true,
  depthWrite = false,
  ...meshProps
}: TextProps) {
  const atlas = useTexture(font.atlas, (t) => {
    // Distance data, not color: no sRGB decode, no mipmaps (they melt SDFs).
    t.colorSpace = THREE.NoColorSpace;
    t.minFilter = THREE.LinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = false;
  });

  const uniforms = React.useMemo(
    (): TextUniforms => ({
      color: uniform(new THREE.Color()) as unknown as TextUniform<"color", THREE.Color>,
      opacity: uniform(1) as unknown as TextUniform<"float", number>,
      outlineColor: uniform(new THREE.Color()) as unknown as TextUniform<"color", THREE.Color>,
      outlineWidth: uniform(0) as unknown as TextUniform<"float", number>,
    }),
    [],
  );
  uniforms.color.value.set(color);
  uniforms.opacity.value = opacity;
  uniforms.outlineColor.value.set(outlineColor);
  uniforms.outlineWidth.value = outlineWidth;

  const material = React.useMemo(() => {
    const m = new THREE.MeshBasicNodeMaterial({ transparent: true });
    const nodes = msdfNodes(atlas, font.negate ?? true, uniforms);
    m.colorNode = nodes.colorNode;
    m.opacityNode = nodes.opacityNode;
    m.depthWrite = depthWrite;
    m.side = doubleSided ? THREE.DoubleSide : THREE.FrontSide;
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [atlas, font.negate, depthWrite, doubleSided]);

  const geometry = React.useMemo(() => {
    const layout = layoutString(children, font.data, letterSpacing, lineHeight);
    const scale = fontSize / font.data.common.lineHeight;

    const dx =
      anchorX === "left" ? 0 : anchorX === "right" ? -layout.width : -layout.width / 2;
    const dy =
      anchorY === "top"
        ? -layout.top
        : anchorY === "bottom"
          ? -layout.bottom
          : anchorY === "baseline"
            ? font.data.common.base
            : -(layout.top + layout.bottom) / 2;

    const positions = layout.positions;
    for (let i = 0; i < positions.length; i += 3) {
      positions[i] = (positions[i] + dx) * scale;
      positions[i + 1] = (positions[i + 1] + dy) * scale;
    }

    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    g.setAttribute("uv", new THREE.BufferAttribute(layout.uvs, 2));
    g.setIndex(layout.index);
    return g;
  }, [children, font.data, fontSize, anchorX, anchorY, letterSpacing, lineHeight]);

  React.useEffect(() => () => geometry.dispose(), [geometry]);
  React.useEffect(() => () => material.dispose(), [material]);

  return <mesh {...meshProps} geometry={geometry} material={material} />;
}
