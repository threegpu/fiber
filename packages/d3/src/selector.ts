export type SelectorElement = {
  readonly children: SelectorElement[];
  readonly parentNode: SelectorElement | null;
  readonly tagName: string;
  getAttribute(name: string): string | null;
};

type SimpleSelector = { tagName?: string; className?: string; id?: string };

/** A selector grammar outside the deliberately small GPU DOM surface. */
export class UnsupportedSelectorError extends Error {
  constructor() {
    super("unsupported selector");
    this.name = "UnsupportedSelectorError";
  }
}

export function matchesSelector(element: SelectorElement, selector: string): boolean {
  const parts = parseSelector(selector);
  if (!matchesSimple(element, parts.at(-1)!)) return false;
  let candidate: SelectorElement | null = element;
  for (let index = parts.length - 2; index >= 0; index--) {
    candidate = findAncestor(candidate.parentNode, parts[index]);
    if (!candidate) return false;
  }
  return true;
}

export function selectAll(element: SelectorElement, selector: string): SelectorElement[] {
  parseSelector(selector);
  const matches: SelectorElement[] = [];
  const visit = (node: SelectorElement) => {
    for (const child of node.children) {
      if (matchesSelector(child, selector)) matches.push(child);
      visit(child);
    }
  };
  visit(element);
  return matches;
}

function findAncestor(node: SelectorElement | null, selector: SimpleSelector): SelectorElement | null {
  while (node) {
    if (matchesSimple(node, selector)) return node;
    node = node.parentNode;
  }
  return null;
}

function matchesSimple(element: SelectorElement, selector: SimpleSelector): boolean {
  if (selector.tagName && element.tagName !== selector.tagName) return false;
  if (selector.id && element.getAttribute("id") !== selector.id) return false;
  return !selector.className || classNames(element).includes(selector.className);
}

function classNames(element: SelectorElement): string[] {
  return (element.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
}

function parseSelector(selector: string): SimpleSelector[] {
  const parts = selector.trim().split(/\s+/);
  if (parts.length === 0 || parts[0] === "") throw new UnsupportedSelectorError();
  return parts.map(parseSimpleSelector);
}

function parseSimpleSelector(selector: string): SimpleSelector {
  if (/^#[A-Za-z_][A-Za-z0-9_-]*$/.test(selector)) return { id: selector.slice(1) };
  if (/^\.[A-Za-z_][A-Za-z0-9_-]*$/.test(selector)) return { className: selector.slice(1) };
  const tagAndClass = /^([A-Za-z][A-Za-z0-9-]*)(?:\.([A-Za-z_][A-Za-z0-9_-]*))?$/.exec(selector);
  if (tagAndClass) return { tagName: tagAndClass[1], className: tagAndClass[2] };
  throw new UnsupportedSelectorError();
}
