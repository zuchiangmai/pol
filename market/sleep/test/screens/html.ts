// How 睡眠's screens are kept: the HTML a box holds, in one canonical form,
// so that V0.2's page and the page rewritten after DeepSeek Harness can be
// held to the same text. The form changes nothing a person sees:
//
// - adjacent text is one text (React may give a sentence and the space after it as two);
// - each element's attributes are in the order of their names (an SVG written as a string and one drawn by React set
//   theirs in different orders).
//
// Then each tag starts a line, as the other apps' kept screens do.

const ELEMENT = 1;

function tidy(node: Node): void {
  for (const child of [...node.childNodes]) {
    if (child.nodeType !== ELEMENT) continue;
    const element = child as Element;
    const attributes = [...element.attributes].map((a) => [a.name, a.value] as const).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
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
