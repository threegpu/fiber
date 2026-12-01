import type { CanvasOverlayInput } from "@threegpu/fiber";
import { rootInputRect } from "./gpu-events";
import type { Camera } from "./camera";
import { matchesSelector, selectAll, UnsupportedSelectorError } from "./selector";

let mutationRevision = 0;

export const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
type GpuListener = { listener: EventListenerOrEventListenerObject; capture: boolean; once: boolean; removed: boolean };
const listenerMaps = new WeakMap<GpuElement, Map<string, GpuListener[]>>();
const captureOption = (options?: boolean | EventListenerOptions) => typeof options === "boolean" ? options : !!options?.capture;
const dispatching = new WeakSet<Event>();
// As the DOM: a listener's error is reported and the dispatch goes on.
function reportListenerError(error: unknown) {
  const report = (globalThis as { reportError?: (error: unknown) => void }).reportError;
  if (report) report(error); else queueMicrotask(() => { throw error; });
}

/**
 * Minimal DOM surface exercised by d3-selection's keyed join.
 * It deliberately supports the small selector surface d3-axis and d3-selection exercise.
 */
export class GpuDocument {
  /** Internal live input surface for document behaviours; cleared by overlay disposal. */
  __input?: CanvasOverlayInput;
  private touchAction?: string;
  get __touchAction(): string | undefined { return this.touchAction; }
  set __touchAction(value: string | undefined) {
    this.touchAction = value;
    if (this.__input) this.__input.style.touchAction = value ?? "";
  }
  readonly documentElement: GpuElement;
  readonly defaultView = new GpuWindow();

  constructor(namespaceURI = SVG_NAMESPACE) {
    this.documentElement = new GpuElement(this, "svg", namespaceURI);
  }

  createElement(tagName: string): GpuElement {
    return this.createElementNS(this.documentElement.namespaceURI, tagName);
  }

  createElementNS(namespaceURI: string, tagName: string): GpuElement {
    return new GpuElement(this, tagName, namespaceURI);
  }
}

const UNSUPPORTED_STYLE_NAMES = new Set([
  "filter", "mask", "clip-path", "mix-blend-mode", "blend-mode",
  "stroke-dasharray", "stroke-dashoffset", "vector-effect",
  "marker-start", "marker-mid", "marker-end",
]);

export class GpuElement {
  parentNode: GpuElement | null = null;
  readonly children: GpuElement[] = [];
  readonly ownerDocument: GpuDocument;
  readonly namespaceURI: string;
  readonly tagName: string;
  dirty = true;
  childrenDirty = true;
  readonly style: GpuStyleDeclaration;
  private readonly attributes = new Map<string, string>();
  private valueRevision = 0;
  private treeRevision = 0;
  private text = "";
  private camera?: Camera;
  private unsupportedAttrCount = 0;
  private computedStyleCache?: GpuComputedStyle;
  get __hasUnsupportedStyle(): boolean { return this.unsupportedAttrCount > 0 || this.style.__hasUnsupportedStyle; }
  get __computedStyle(): GpuComputedStyle { return this.computedStyleCache ??= new GpuComputedStyle(this); }
  private get eventListeners() { return listenerMaps.get(this); }
  private set eventListeners(listeners: Map<string, GpuListener[]> | undefined) {
    if (listeners) listenerMaps.set(this, listeners); else listenerMaps.delete(this);
  }

  /** Read each frame; camera changes do not invalidate retained document content. */
  get __camera(): Camera | undefined { return this.camera; }
  set __camera(camera: Camera | undefined) {
    if (camera && ![camera.rx, camera.ry, camera.rz, camera.fov, ...(camera.pivot ?? [])].every(Number.isFinite))
      throw new RangeError("D3 camera rx/ry/rz, fov and pivot components must be finite");
    this.camera = camera;
  }

  /** d3-selection's .text() writes retained text content, like the browser DOM. */
  get textContent(): string { return this.text + this.children.map((child) => child.textContent).join(""); }
  set textContent(value: string | null) {
    const text = value === null ? "" : String(value);
    if (this.text === text && this.children.length === 0) return;
    for (const child of this.children) child.parentNode = null;
    this.children.length = 0;
    this.text = text;
    this.childrenDirty = true;
    this.markChanged();
  }

  /** Attribute/style changes on this element, independent of dirty-flag consumers. */
  get revision(): number { return this.valueRevision; }

  /** Any mutation in this subtree. Unchanged retained readers can stop here. */
  get subtreeRevision(): number { return this.treeRevision; }

  constructor(ownerDocument: GpuDocument, tagName: string, namespaceURI: string) {
    this.ownerDocument = ownerDocument;
    this.tagName = tagName;
    this.namespaceURI = namespaceURI;
    this.style = new GpuStyleDeclaration(() => this.markChanged());
  }

  addEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions): void {
    if (!listener) return;
    const capture = captureOption(options), listeners = this.eventListeners ??= new Map<string, GpuListener[]>();
    let entries = listeners.get(type); if (!entries) listeners.set(type, entries = []);
    if (!entries.some((entry) => entry.listener === listener && entry.capture === capture))
      entries.push({ listener, capture, once: typeof options === "object" && !!options?.once, removed: false });
  }

  removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions): void {
    const entries = this.eventListeners?.get(type), capture = captureOption(options);
    const index = entries?.findIndex((entry) => entry.listener === listener && entry.capture === capture) ?? -1;
    if (!entries || index < 0) return;
    entries[index].removed = true; entries.splice(index, 1);
    if (!entries.length) this.eventListeners!.delete(type);
    if (!this.eventListeners!.size) this.eventListeners = undefined;
  }

  dispatchEvent(event: Event): boolean {
    if (dispatching.has(event)) throw Object.assign(new Error("The event is already being dispatched"), { name: "InvalidStateError" });
    const target = event.target ?? this, path: GpuElement[] = [];
    for (let node: EventTarget | null = target; node instanceof GpuElement; node = node.parentNode) path.push(node);
    Object.defineProperty(event, "target", { configurable: true, value: target });
    let stopped = false, immediate = false;
    const names = ["stopPropagation", "stopImmediatePropagation"] as const;
    const descriptors = names.map((name) => Object.getOwnPropertyDescriptor(event, name));
    const stop = event.stopPropagation, stopImmediate = event.stopImmediatePropagation;
    Object.defineProperty(event, "stopPropagation", { configurable: true, value() { stopped = true; stop?.call(event); } });
    Object.defineProperty(event, "stopImmediatePropagation", { configurable: true, value() { stopped = immediate = true; stopImmediate?.call(event); } });
    dispatching.add(event);
    try {
      for (const node of path) {
        Object.defineProperty(event, "currentTarget", { configurable: true, value: node });
        for (const entry of [...(node.eventListeners?.get(event.type) ?? [])]) {
          // Slice 1 has target and bubble delivery, without an ancestor capture phase.
          if (entry.removed || (node !== target && entry.capture)) continue;
          if (entry.once) node.removeEventListener(event.type, entry.listener, entry.capture);
          try {
            if (typeof entry.listener === "function") entry.listener.call(node, event);
            else entry.listener.handleEvent(event);
          } catch (error) { reportListenerError(error); }
          if (immediate) break;
        }
        if (stopped || event.bubbles === false) break;
      }
      return !event.defaultPrevented;
    } finally {
      dispatching.delete(event);
      Object.defineProperty(event, "currentTarget", { configurable: true, value: null });
      names.forEach((name, index) => { const descriptor = descriptors[index]; if (descriptor) Object.defineProperty(event, name, descriptor); else delete (event as unknown as Record<string, unknown>)[name]; });
    }
  }

  get clientLeft() { return 0; }
  get clientTop() { return 0; }
  getBoundingClientRect() {
    if (this !== this.ownerDocument.documentElement) throw new Error("Only the GPU root has an input rectangle in slice 1");
    return rootInputRect(this);
  }

  get nextSibling(): GpuElement | null {
    if (!this.parentNode) return null;
    return this.parentNode.children[this.parentNode.children.indexOf(this) + 1] ?? null;
  }

  /** DOM cloning copies content, never application data or renderer state. */
  cloneNode(deep = false): GpuElement {
    const clone = new GpuElement(this.ownerDocument, this.tagName, this.namespaceURI);
    for (const [name, value] of this.attributes) {
      clone.attributes.set(name, value);
      if (UNSUPPORTED_STYLE_NAMES.has(name)) clone.unsupportedAttrCount++;
    }
    this.style.copyTo(clone.style);
    if (deep) {
      clone.text = this.text;
      for (const child of this.children) clone.appendChild(child.cloneNode(true));
    }
    return clone;
  }

  appendChild(child: GpuElement): GpuElement {
    return this.insertBefore(child, null);
  }

  insertBefore(child: GpuElement, reference: GpuElement | null): GpuElement {
    if (child === reference) return child;
    if (reference !== null && reference.parentNode !== this) {
      throw new Error("GpuElement.insertBefore reference is not a child of this element");
    }
    if (child.parentNode) child.parentNode.removeChild(child);

    const index = reference === null ? this.children.length : this.children.indexOf(reference);
    if (index === -1) throw new Error("GpuElement.insertBefore reference is not implemented in @threegpu/d3");
    this.children.splice(index, 0, child);
    child.parentNode = this;
    this.childrenDirty = true;
    this.markTreeChanged();
    return child;
  }

  removeChild(child: GpuElement): GpuElement {
    const index = this.children.indexOf(child);
    if (index === -1) throw new Error("GpuElement.removeChild target is not a child of this element");
    this.children.splice(index, 1);
    child.parentNode = null;
    this.childrenDirty = true;
    this.markTreeChanged();
    return child;
  }

  get classList(): GpuClassList {
    return new GpuClassList(this);
  }

  querySelectorAll(selector: string): GpuElement[] {
    try {
      return selectAll(this, selector) as GpuElement[];
    } catch (error) {
      if (!(error instanceof UnsupportedSelectorError)) throw error;
      throw this.unsupported("querySelectorAll", selector);
    }
  }

  querySelector(selector: string): GpuElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  matches(selector: string): boolean {
    try {
      return matchesSelector(this, selector);
    } catch (error) {
      if (!(error instanceof UnsupportedSelectorError)) throw error;
      throw this.unsupported("matches", selector);
    }
  }

  setAttribute(name: string, value: unknown): void {
    this.writeAttribute(name, String(value));
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.deleteAttribute(name);
  }

  setAttributeNS(namespaceURI: string, name: string, value: unknown): void {
    this.writeAttribute(this.attributeKey(namespaceURI, name), String(value));
  }

  getAttributeNS(namespaceURI: string, name: string): string | null {
    return this.attributes.get(this.attributeKey(namespaceURI, name)) ?? null;
  }

  removeAttributeNS(namespaceURI: string, name: string): void {
    this.deleteAttribute(this.attributeKey(namespaceURI, name));
  }

  clearDirty(): void {
    this.dirty = false;
  }

  clearChildrenDirty(): void {
    this.childrenDirty = false;
  }

  compareDocumentPosition(other: GpuElement): number {
    if (other === this) return 0;
    if (!this.parentNode || this.parentNode !== other.parentNode) {
      throw new Error("GpuElement.compareDocumentPosition across parents is not implemented in @threegpu/d3");
    }
    return this.parentNode.children.indexOf(other) > this.parentNode.children.indexOf(this) ? 4 : 2;
  }

  private writeAttribute(name: string, value: string): void {
    const prev = this.attributes.get(name);
    if (prev === value) return;
    if (prev === undefined && UNSUPPORTED_STYLE_NAMES.has(name)) this.unsupportedAttrCount++;
    this.attributes.set(name, value);
    this.markChanged();
  }

  private deleteAttribute(name: string): void {
    if (this.attributes.delete(name)) {
      if (UNSUPPORTED_STYLE_NAMES.has(name)) this.unsupportedAttrCount--;
      this.markChanged();
    }
  }

  private markChanged(): void {
    this.dirty = true;
    this.valueRevision = this.markTreeChanged();
  }

  private markTreeChanged(): number {
    const revision = ++mutationRevision;
    let current: GpuElement | null = this;
    while (current) {
      current.treeRevision = revision;
      current = current.parentNode;
    }
    return revision;
  }

  private attributeKey(namespaceURI: string, name: string): string {
    return `${namespaceURI}:${name}`;
  }

  private unsupported(method: string, selector: string): Error {
    return new Error(`GpuElement.${method}(${selector}) is not implemented in @threegpu/d3`);
  }
}

class GpuClassList {
  constructor(private readonly element: GpuElement) {}

  add(...names: string[]): void {
    const classes = new Set(this.names());
    names.forEach((name) => classes.add(name));
    this.write(classes);
  }

  remove(...names: string[]): void {
    const classes = new Set(this.names());
    names.forEach((name) => classes.delete(name));
    this.write(classes);
  }

  contains(name: string): boolean {
    return this.names().includes(name);
  }

  toggle(name: string, force?: boolean): boolean {
    const present = this.contains(name);
    const next = force ?? !present;
    if (next) this.add(name);
    else this.remove(name);
    return next;
  }

  private names(): string[] {
    return (this.element.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
  }

  private write(classes: Set<string>): void {
    this.element.setAttribute("class", [...classes].join(" "));
  }
}

const COMPUTED_STYLE_PROPERTIES = new Set([
  "color",
  "fill",
  "fill-opacity",
  "stroke",
  "stroke-width",
  "stroke-opacity",
  "fill-rule",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "opacity",
  "font-size",
  "font-family",
  "text-anchor",
]);

class GpuStyleDeclaration {
  private readonly properties = new Map<string, string>();
  private unsupportedCount = 0;

  constructor(private readonly changed: () => void) {}

  get size(): number { return this.properties.size; }
  get __hasUnsupportedStyle(): boolean { return this.unsupportedCount > 0; }

  copyTo(target: GpuStyleDeclaration): void {
    for (const [name, value] of this.properties) {
      if (!target.properties.has(name) && UNSUPPORTED_STYLE_NAMES.has(name)) target.unsupportedCount++;
      target.properties.set(name, value);
    }
  }

  setProperty(name: string, value: string, _priority = ""): void {
    value = String(value);
    const prev = this.properties.get(name);
    if (prev === value) return;
    if (prev === undefined && UNSUPPORTED_STYLE_NAMES.has(name)) this.unsupportedCount++;
    this.properties.set(name, value);
    this.changed();
  }

  getPropertyValue(name: string): string {
    return this.properties.size === 0 ? "" : (this.properties.get(name) ?? "");
  }

  removeProperty(name: string): string {
    const value = this.getPropertyValue(name);
    if (this.properties.delete(name)) {
      if (UNSUPPORTED_STYLE_NAMES.has(name)) this.unsupportedCount--;
      this.changed();
    }
    return value;
  }
}

class GpuWindow {
  getComputedStyle(node: GpuElement, _pseudoElement: string | null = null): GpuComputedStyle {
    return node.__computedStyle;
  }
}

class GpuComputedStyle {
  constructor(private readonly element: GpuElement) {}

  getPropertyValue(name: string): string {
    if (!COMPUTED_STYLE_PROPERTIES.has(name)) {
      throw new Error(`GpuElement computed style ${name} is not implemented in @threegpu/d3`);
    }
    let current: GpuElement | null = this.element;
    while (current) {
      const inline = current.style.size === 0 ? "" : current.style.getPropertyValue(name);
      const value = inline || current.getAttribute(name);
      if (value !== null && value !== "" && !(name === "color" && value === "currentColor")) return value;
      current = name === "opacity" ? null : current.parentNode;
    }
    return name === "color" ? "black" : "";
  }
}
