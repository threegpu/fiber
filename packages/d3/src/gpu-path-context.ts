export type PathPoint = { x: number; y: number };

const CURVE_SEGMENTS = 20;

/** Canvas-style path commands for the d3 spike; coordinates stay in scene units. */
export class GpuPathContext {
  private paths: PathPoint[][] = [];
  private current: PathPoint[] | undefined;

  moveTo(x: number, y: number): void {
    this.current = [{ x, y }];
    this.paths.push(this.current);
  }

  lineTo(x: number, y: number): void {
    if (!this.current) this.moveTo(x, y);
    else this.current.push({ x, y });
  }

  bezierCurveTo(
    cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number,
  ): void {
    if (!this.current) this.moveTo(cp1x, cp1y);
    const path = this.current!;
    const start = path[path.length - 1];
    for (let i = 1; i < CURVE_SEGMENTS; i++) {
      const t = i / CURVE_SEGMENTS;
      const u = 1 - t;
      path.push({
        x: u ** 3 * start.x + 3 * u ** 2 * t * cp1x + 3 * u * t ** 2 * cp2x + t ** 3 * x,
        y: u ** 3 * start.y + 3 * u ** 2 * t * cp1y + 3 * u * t ** 2 * cp2y + t ** 3 * y,
      });
    }
    // Preserve the exact endpoint instead of rounding it through polynomial math.
    path.push({ x, y });
  }

  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
    if (!this.current) this.moveTo(cpx, cpy);
    const path = this.current!;
    const start = path[path.length - 1];
    for (let i = 1; i < CURVE_SEGMENTS; i++) {
      const t = i / CURVE_SEGMENTS;
      const u = 1 - t;
      path.push({
        x: u ** 2 * start.x + 2 * u * t * cpx + t ** 2 * x,
        y: u ** 2 * start.y + 2 * u * t * cpy + t ** 2 * y,
      });
    }
    path.push({ x, y });
  }

  closePath(): void {
    if (this.current) this.current.push({ ...this.current[0] });
  }

  subpaths(): PathPoint[][] {
    return this.paths;
  }

  reset(): void {
    this.paths = [];
    this.current = undefined;
  }

  arc(..._args: unknown[]): never { return this.unsupported("arc"); }
  arcTo(..._args: number[]): never { return this.unsupported("arcTo"); }
  ellipse(..._args: unknown[]): never { return this.unsupported("ellipse"); }
  rect(..._args: number[]): never { return this.unsupported("rect"); }
  roundRect(..._args: unknown[]): never { return this.unsupported("roundRect"); }
  beginPath(): never { return this.unsupported("beginPath"); }

  private unsupported(method: string): never {
    throw new Error(`GpuPathContext.${method} is not implemented in @react-native-three/d3`);
  }
}
