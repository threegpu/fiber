import * as React from "react";
import * as THREE from "three/webgpu";
import { mix, uniform } from "three/tsl";
import { useTexture } from "./texture";
import { createTextGeometry, textCoverage, configureTextAtlas, type BmFontData, type FontSource } from "./text-resource";
export type { BmFontChar, BmFontData, FontSource } from "./text-resource";

// In-scene text for WebGPU via MSDF bitmap fonts (catalog #39: troika is
// fatal on WebGPU, so this is the cross-platform text path). A font is a
// pre-baked multichannel-SDF atlas (PNG) plus bmfont-format JSON metrics —
// the standard game approach; generate pairs with msdf-bmfont-xml. Layout is
// pure JS, shading is pure TSL, so the same component runs on iOS, Android
// and web.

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
  const { fill, outer } = textCoverage(atlas, negate, uniforms.outlineWidth);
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
  const atlas = useTexture(font.atlas, configureTextAtlas);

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

  const geometry = React.useMemo(() => createTextGeometry(children, font.data, fontSize, anchorX, anchorY, letterSpacing, lineHeight), [children, font.data, fontSize, anchorX, anchorY, letterSpacing, lineHeight]);

  React.useEffect(() => () => geometry.dispose(), [geometry]);
  React.useEffect(() => () => material.dispose(), [material]);

  return <mesh {...meshProps} geometry={geometry} material={material} />;
}
