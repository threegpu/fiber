/** Exported by package.json as ./internal/text for @react-native-three/d3.
 * Unstable internal API: no semver guarantee. Applications should use Text. */
import * as THREE from "three/webgpu";
import { clamp, float, fwidth, max, min, texture, uv } from "three/tsl";
import type { AssetSource } from "./loaders";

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
    const rec = chars.get(ch.codePointAt(0)!) ?? chars.get(63); // '?' fallback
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


/** Shared geometry for Text and the D3 overlay. fontSize is line height in world units. */
export function createTextGeometry(text: string, font: BmFontData, fontSize: number, anchorX: "left" | "center" | "right" = "center", anchorY: "top" | "middle" | "baseline" | "bottom" = "middle", letterSpacing = 0, lineHeight = 1): THREE.BufferGeometry {
    if ([font.info.size, font.common.lineHeight, font.common.scaleW, font.common.scaleH].some((value) => !Number.isFinite(value) || value <= 0)) throw new Error("MSDF font dimensions must be positive finite numbers");
    const layout = layoutString(text, font, letterSpacing, lineHeight);
    const scale = fontSize / font.common.lineHeight;

    const dx =
      anchorX === "left" ? 0 : anchorX === "right" ? -layout.width : -layout.width / 2;
    const dy =
      anchorY === "top"
        ? -layout.top
        : anchorY === "bottom"
          ? -layout.bottom
          : anchorY === "baseline"
            ? font.common.base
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
}

/** Shared atlas distance coverage. Both consumers use the same glyph edges. */
export function textCoverage(atlas: THREE.Texture, negate = true, outlineWidth: THREE.Node<"float"> = float(0)) {
  const sample = texture(atlas, uv());
  const median = max(min(sample.r, sample.g), min(max(sample.r, sample.g), sample.b));
  const sd = negate ? float(0.5).sub(median) : median.sub(float(0.5));
  const aa = fwidth(sd);
  return {
    fill: clamp(sd.div(aa).add(0.5), 0, 1),
    outer: clamp(sd.add(outlineWidth).div(aa).add(0.5), 0, 1),
  };
}

export function configureTextAtlas(atlas: THREE.Texture): void {
  atlas.colorSpace = THREE.NoColorSpace;
  atlas.minFilter = THREE.LinearFilter;
  atlas.magFilter = THREE.LinearFilter;
  atlas.generateMipmaps = false;
}
