export const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

export type GpuCircleInstance = { id: string; x: number; y: number; r: number };

/**
 * Minimal DOM surface exercised by d3-selection's keyed join in this spike.
 * It deliberately supports direct tag-name queries only; unsupported calls fail loudly.
 */
export class FakeDocument {
  readonly documentElement: FakeElement;

  constructor(namespaceURI = SVG_NAMESPACE) {
    this.documentElement = new FakeElement(this, "svg", namespaceURI);
  }

  createElement(tagName: string): FakeElement {
    return this.createElementNS(this.documentElement.namespaceURI, tagName);
  }

  createElementNS(namespaceURI: string, tagName: string): FakeElement {
    return new FakeElement(this, tagName, namespaceURI);
  }
}

export class FakeElement {
  parentNode: FakeElement | null = null;
  readonly children: FakeElement[] = [];
  readonly ownerDocument: FakeDocument;
  readonly namespaceURI: string;
  readonly tagName: string;
  private readonly attributes = new Map<string, string>();

  constructor(ownerDocument: FakeDocument, tagName: string, namespaceURI: string) {
    this.ownerDocument = ownerDocument;
    this.tagName = tagName;
    this.namespaceURI = namespaceURI;
  }

  appendChild(child: FakeElement): FakeElement {
    return this.insertBefore(child, null);
  }

  insertBefore(child: FakeElement, reference: FakeElement | null): FakeElement {
    if (child === reference) return child;
    if (reference !== null && reference.parentNode !== this) {
      throw new Error("FakeElement.insertBefore reference is not a child of this element");
    }
    if (child.parentNode) child.parentNode.removeChild(child);

    const index = reference === null ? this.children.length : this.children.indexOf(reference);
    if (index === -1) throw new Error("FakeElement.insertBefore reference is not implemented in this spike");
    this.children.splice(index, 0, child);
    child.parentNode = this;
    return child;
  }

  removeChild(child: FakeElement): FakeElement {
    const index = this.children.indexOf(child);
    if (index === -1) throw new Error("FakeElement.removeChild target is not a child of this element");
    this.children.splice(index, 1);
    child.parentNode = null;
    return child;
  }

  querySelectorAll(selector: string): FakeElement[] {
    if (!/^[a-zA-Z][a-zA-Z0-9-]*$/.test(selector)) {
      throw new Error(`FakeElement.querySelectorAll(${selector}) is not implemented in this spike`);
    }
    return this.children.filter((child) => child.tagName === selector);
  }

  querySelector(selector: string): never {
    throw new Error(`FakeElement.querySelector(${selector}) is not implemented in this spike`);
  }

  setAttribute(name: string, value: unknown): void {
    this.attributes.set(name, String(value));
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  setAttributeNS(namespaceURI: string, name: string, value: unknown): void {
    this.attributes.set(this.attributeKey(namespaceURI, name), String(value));
  }

  getAttributeNS(namespaceURI: string, name: string): string | null {
    return this.attributes.get(this.attributeKey(namespaceURI, name)) ?? null;
  }

  removeAttributeNS(namespaceURI: string, name: string): void {
    this.attributes.delete(this.attributeKey(namespaceURI, name));
  }

  compareDocumentPosition(other: FakeElement): number {
    if (other === this) return 0;
    if (!this.parentNode || this.parentNode !== other.parentNode) {
      throw new Error("FakeElement.compareDocumentPosition across parents is not implemented in this spike");
    }
    return this.parentNode.children.indexOf(other) > this.parentNode.children.indexOf(this) ? 4 : 2;
  }

  private attributeKey(namespaceURI: string, name: string): string {
    return `${namespaceURI}:${name}`;
  }
}

/** Reads the current fake-DOM circles into the data a GPU instanced mesh consumes. */
export function readGpuCircleInstances(root: FakeElement): GpuCircleInstance[] {
  return root.children.map((child) => {
    if (child.tagName !== "circle") {
      throw new Error(`readGpuCircleInstances expected circle, got ${child.tagName}`);
    }
    return {
      id: readStringAttribute(child, "id"),
      x: readNumberAttribute(child, "cx"),
      y: readNumberAttribute(child, "cy"),
      r: readNumberAttribute(child, "r"),
    };
  });
}

function readStringAttribute(element: FakeElement, name: string): string {
  const value = element.getAttribute(name);
  if (value === null) throw new Error(`FakeElement ${name} attribute is not implemented in this spike`);
  return value;
}

function readNumberAttribute(element: FakeElement, name: string): number {
  const value = Number(readStringAttribute(element, name));
  if (!Number.isFinite(value)) throw new Error(`FakeElement ${name} attribute is not a finite number`);
  return value;
}
