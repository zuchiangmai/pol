const ELEMENT = 1;

function tidyStyle(style: string): string {
  return style
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .map((part) => {
      const at = part.indexOf(":");
      return `${part.slice(0, at).trim()}: ${part.slice(at + 1).trim()};`;
    })
    .join(" ");
}

function tidy(node: Node): void {
  for (const child of [...node.childNodes]) {
    if (child.nodeType !== ELEMENT) continue;
    const element = child as Element;
    const attributes = [...element.attributes]
      .map((a) => [a.name, a.name === "style" ? tidyStyle(a.value) : a.value] as const)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    for (const [name] of attributes) element.removeAttribute(name);
    for (const [name, value] of attributes) element.setAttribute(name, value);
    tidy(element);
  }
}

/** The HTML `box` holds, in the kept form. */
export function kept(box: Element): string {
  const copy = box.cloneNode(true) as Element;
  copy.normalize();
  tidy(copy);
  return `${copy.innerHTML.replace(/></g, ">\n<")}\n`;
}
