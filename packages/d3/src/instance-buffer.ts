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
  private readonly channelNames: readonly Channel[];
  private dirtyFlags: Uint8Array;
  private minDirty: number;
  private maxDirty = -1;

  constructor(channelNames: readonly Channel[], capacity: number) {
    if (channelNames.length === 0) throw new Error("InstanceBuffer needs at least one channel");
    if (!Number.isInteger(capacity) || capacity < 0) throw new Error("InstanceBuffer capacity must be a non-negative integer");
    this.stride = channelNames.length;
    this.capacity = capacity;
    this.channelNames = [...channelNames];
    this.channels = Object.fromEntries(channelNames.map((name) => [name, new Float32Array(capacity)])) as Record<Channel, Float32Array>;
    this.dirtyFlags = new Uint8Array(capacity);
    this.minDirty = capacity;
  }

  write(index: number, values: Record<Channel, number>): void {
    this.assertIndex(index);
    const names = this.channelNames;
    const channels = this.channels;
    for (let i = 0; i < names.length; i++) {
      const name = names[i];
      channels[name][index] = values[name];
    }
    this.dirtyFlags[index] = 1;
    if (index < this.minDirty) this.minDirty = index;
    if (index > this.maxDirty) this.maxDirty = index;
  }

  writeIfChanged(index: number, values: Record<Channel, number>, force: boolean): boolean {
    const names = this.channelNames;
    const channels = this.channels;
    let changed = force;
    for (let i = 0; i < names.length; i++) {
      const name = names[i];
      const arr = channels[name];
      const v = Math.fround(values[name]);
      if (arr[index] !== v) {
        arr[index] = v;
        changed = true;
      }
    }
    if (changed) {
      this.dirtyFlags[index] = 1;
      if (index < this.minDirty) this.minDirty = index;
      if (index > this.maxDirty) this.maxDirty = index;
    }
    return changed;
  }

  ensureCapacity(capacity: number): void {
    if (capacity <= this.capacity) return;
    const names = this.channelNames;
    for (let i = 0; i < names.length; i++) {
      const name = names[i];
      const next = new Float32Array(capacity);
      next.set(this.channels[name]);
      this.channels[name] = next;
    }
    const nextFlags = new Uint8Array(capacity);
    nextFlags.set(this.dirtyFlags);
    this.dirtyFlags = nextFlags;
    if (this.maxDirty < 0) this.minDirty = capacity;
    this.capacity = capacity;
  }

  takeDirtyRanges(): DirtyRange[] {
    if (this.maxDirty < this.minDirty) {
      this.uploads = 0;
      return [];
    }
    const flags = this.dirtyFlags;
    const ranges: DirtyRange[] = [];
    let uploads = 0;
    let start = -1;
    for (let i = this.minDirty; i <= this.maxDirty; i++) {
      if (flags[i]) {
        flags[i] = 0;
        if (start === -1) start = i;
      } else if (start !== -1) {
        const count = i - start;
        ranges.push({ start, count });
        uploads += count;
        start = -1;
      }
    }
    if (start !== -1) {
      const count = this.maxDirty - start + 1;
      ranges.push({ start, count });
      uploads += count;
    }
    this.minDirty = this.capacity;
    this.maxDirty = -1;
    this.uploads = uploads;
    return ranges;
  }

  private assertIndex(index: number): void {
    if (!Number.isInteger(index) || index < 0 || index >= this.capacity) {
      throw new Error(`InstanceBuffer index ${index} is outside capacity ${this.capacity}`);
    }
  }
}
