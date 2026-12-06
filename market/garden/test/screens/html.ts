const ELEMENT = 1;
const TEXT = 3;

function tidy(node: Node): void {
  for (const child of [...node.childNodes]) {
    if (child.nodeType === TEXT) {
      const text = child.textContent ?? "";
      if (text.trim() === "" && text.includes("\n")) child.remove();
    } else if (child.nodeType === ELEMENT) {
      const element = child as Element;
      const attributes = [...element.attributes].map((a) => [a.name, a.value] as const).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      for (const [name] of attributes) element.removeAttribute(name);
      for (const [name, value] of attributes) element.setAttribute(name, value);
      tidy(element);
    }
  }
}

export function kept(box: Element): string {
  const copy = box.cloneNode(true) as Element;
  copy.normalize();
  tidy(copy);
  return `${copy.innerHTML.replace(/></g, ">\n<")}\n`;
}

export function textOf(box: Element): string {
  const copy = box.cloneNode(true) as Element;
  for (const field of copy.querySelectorAll("textarea, svg")) field.remove();
  return (copy.textContent ?? "").replace(/\s+/g, "");
}

export function buttonsOf(box: Element): string[] {
  return [...box.querySelectorAll("button, a[href], summary")]
    .map((b) => (b.textContent ?? "").replace(/\s+/g, ""))
    .filter((x) => x !== "");
}
