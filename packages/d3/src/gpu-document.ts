export const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

/**
 * Minimal DOM surface exercised by d3-selection's keyed join.
 * It deliberately supports direct tag-name queries only; unsupported calls fail loudly.
 */
export class GpuDocument {
  readonly documentElement: GpuElement;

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

export class GpuElement {
  parentNode: GpuElement | null = null;
  readonly children: GpuElement[] = [];
  readonly ownerDocument: GpuDocument;
  readonly namespaceURI: string;
  readonly tagName: string;
  dirty = true;
  childrenDirty = true;
  private readonly attributes = new Map<string, string>();

  constructor(ownerDocument: GpuDocument, tagName: string, namespaceURI: string) {
    this.ownerDocument = ownerDocument;
    this.tagName = tagName;
    this.namespaceURI = namespaceURI;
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
    if (index === -1) throw new Error("GpuElement.insertBefore reference is not implemented in @react-native-three/d3");
    this.children.splice(index, 0, child);
    child.parentNode = this;
    this.childrenDirty = true;
    return child;
  }

  removeChild(child: GpuElement): GpuElement {
    const index = this.children.indexOf(child);
    if (index === -1) throw new Error("GpuElement.removeChild target is not a child of this element");
    this.children.splice(index, 1);
    child.parentNode = null;
    this.childrenDirty = true;
    return child;
  }

  querySelectorAll(selector: string): GpuElement[] {
    if (!/^[a-zA-Z][a-zA-Z0-9-]*$/.test(selector)) {
      throw new Error(`GpuElement.querySelectorAll(${selector}) is not implemented in @react-native-three/d3`);
    }
    return this.children.filter((child) => child.tagName === selector);
  }

  querySelector(selector: string): never {
    throw new Error(`GpuElement.querySelector(${selector}) is not implemented in @react-native-three/d3`);
  }

  setAttribute(name: string, value: unknown): void {
    this.attributes.set(name, String(value));
    this.dirty = true;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
    this.dirty = true;
  }

  setAttributeNS(namespaceURI: string, name: string, value: unknown): void {
    this.attributes.set(this.attributeKey(namespaceURI, name), String(value));
    this.dirty = true;
  }

  getAttributeNS(namespaceURI: string, name: string): string | null {
    return this.attributes.get(this.attributeKey(namespaceURI, name)) ?? null;
  }

  removeAttributeNS(namespaceURI: string, name: string): void {
    this.attributes.delete(this.attributeKey(namespaceURI, name));
    this.dirty = true;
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
      throw new Error("GpuElement.compareDocumentPosition across parents is not implemented in @react-native-three/d3");
    }
    return this.parentNode.children.indexOf(other) > this.parentNode.children.indexOf(this) ? 4 : 2;
  }

  private attributeKey(namespaceURI: string, name: string): string {
    return `${namespaceURI}:${name}`;
  }
}
