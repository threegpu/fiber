export type DirtyRange = { start: number; count: number };

/**
 * CPU-side instance channels plus the ranges that must reach a GPU buffer.
 * This stays renderer-free: D9 will map each range to BufferAttribute updates.
 */
export class InstanceBuffer<Channel extends string> {
  readonly stride: number;
  readonly channels: Record<Channel, Float32Array>;
  capacity: number;
  uploads = 0;
  private readonly dirtyIndices = new Set<number>();

  constructor(channelNames: readonly Channel[], capacity: number) {
    if (channelNames.length === 0) throw new Error("InstanceBuffer needs at least one channel");
    if (!Number.isInteger(capacity) || capacity < 0) throw new Error("InstanceBuffer capacity must be a non-negative integer");
    this.stride = channelNames.length;
    this.capacity = capacity;
    this.channels = Object.fromEntries(channelNames.map((name) => [name, new Float32Array(capacity)])) as Record<Channel, Float32Array>;
  }

  write(index: number, values: Record<Channel, number>): void {
    this.assertIndex(index);
    for (const channel of Object.keys(this.channels) as Channel[]) this.channels[channel][index] = values[channel];
    this.dirtyIndices.add(index);
  }

  ensureCapacity(capacity: number): void {
    if (capacity <= this.capacity) return;
    for (const channel of Object.keys(this.channels) as Channel[]) {
      const next = new Float32Array(capacity);
      next.set(this.channels[channel]);
      this.channels[channel] = next;
    }
    this.capacity = capacity;
  }

  takeDirtyRanges(): DirtyRange[] {
    const indices = [...this.dirtyIndices].sort((first, second) => first - second);
    const ranges: DirtyRange[] = [];
    for (const index of indices) {
      const previous = ranges.at(-1);
      if (previous && index <= previous.start + previous.count) previous.count = index - previous.start + 1;
      else ranges.push({ start: index, count: 1 });
    }
    this.dirtyIndices.clear();
    this.uploads = ranges.reduce((total, range) => total + range.count, 0);
    return ranges;
  }

  private assertIndex(index: number): void {
    if (!Number.isInteger(index) || index < 0 || index >= this.capacity) {
      throw new Error(`InstanceBuffer index ${index} is outside capacity ${this.capacity}`);
    }
  }
}
