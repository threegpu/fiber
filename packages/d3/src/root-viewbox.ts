import { IDENTITY_TRANSFORM, type AffineTransform } from "./transform";

/** SVG 2 viewport mapping, before the root's own transform. */
export function rootViewBoxTransform(viewBox: string | null, preserveAspectRatio: string | null, width: number, height: number): AffineTransform {
  if (viewBox === null) return IDENTITY_TRANSFORM;
  const values = viewBox.trim().split(/[\s,]+/).map(Number);
  if (values.length !== 4 || values.some((value) => !Number.isFinite(value)) || values[2] <= 0 || values[3] <= 0) {
    throw new Error("D3 root viewBox requires four finite numbers and positive width and height");
  }
  const [x, y, boxWidth, boxHeight] = values;
  const [align = "xMidYMid", mode = "meet", ...extra] = preserveAspectRatio?.trim().split(/\s+/) ?? [];
  if (extra.length || !/^(none|x(Min|Mid|Max)Y(Min|Mid|Max))$/.test(align) || !["meet", "slice"].includes(mode)) {
    throw new Error(`SVG preserveAspectRatio ${preserveAspectRatio} is not implemented in @react-native-three/d3`);
  }
  let a = width / boxWidth, d = height / boxHeight;
  if (align !== "none") a = d = mode === "slice" ? Math.max(a, d) : Math.min(a, d);
  const offset = (alignment: string, remaining: number) => alignment === "Mid" ? remaining / 2 : alignment === "Max" ? remaining : 0;
  return { a, b: 0, c: 0, d, e: -x * a + offset(align.slice(1, 4), width - boxWidth * a), f: -y * d + offset(align.slice(5, 8), height - boxHeight * d) };
}
