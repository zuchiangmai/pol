const ELEMENT = 1;
const TEXT = 3;

function styled(value: string): string {
  const probe = document.createElement("span");
  probe.setAttribute("style", value);
  return probe.style.cssText;
}

function tidy(node: Node): void {
  for (const child of [...node.childNodes]) {
    if (child.nodeType === TEXT) {
      const text = child.textContent ?? "";
      if (text.trim() === "" && text.includes("\n")) child.remove();
    } else if (child.nodeType === ELEMENT) {
      const element = child as Element;
      const attributes = [...element.attributes]
        .map((a) => [a.name, a.name === "style" ? styled(a.value) : a.value] as const)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      for (const [name] of attributes) element.removeAttribute(name);
      for (const [name, value] of attributes) element.setAttribute(name, value);
      tidy(element);
    }
  }
}

/** The HTML `box` holds, in the kept form. */
export function kept(box: Element): string {
  const copy = box.cloneNode(true) as Element;
  copy.normalize();
  tidy(copy);
  return `${copy.innerHTML.replace(/></g, ">\n<")}\n`;
}

/** The text of a sheet: its words and its buttons, in order, without spaces (a sheet made of HTML and the parts library's Sheet are framed differently). */
export function textOf(box: Element): string {
  return (box.textContent ?? "").replace(/\s+/g, "");
}
