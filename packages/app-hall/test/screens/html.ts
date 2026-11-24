// How 设置's screens are kept: the HTML a box holds, in one canonical form,
// so that V0.2's view (parts of it drawn from HTML strings) and the page
// rewritten after DeepSeek Harness (drawn by React) are held to the same
// text. The form changes nothing a person sees:
//
// - adjacent text is one text (React may give a sentence and the space after it as two);
// - a span that draws as its contents (display: contents) is its contents: the parts library's Chevron sits in one,
//   where V0.2 put the same SVG straight into its button;
// - each element's attributes are in the order of their names;
// - a style is written one way, as the page's CSSOM writes it back.
//
// Then each tag starts a line, as the other apps' kept screens do.

const ELEMENT = 1;

/** A style attribute written one way: as the page's CSSOM writes it back. */
function styled(value: string): string {
  const probe = document.createElement("span");
  probe.setAttribute("style", value);
  return probe.style.cssText;
}

function tidy(node: Node): void {
  for (const child of [...node.childNodes]) {
    if (child.nodeType !== ELEMENT) continue;
    const element = child as Element;
    if (
      element.tagName === "SPAN" &&
      element.attributes.length === 1 &&
      styled(element.getAttribute("style") ?? "") === "display: contents;"
    ) {
      const inner = [...element.childNodes];
      element.replaceWith(...inner);
      for (const moved of inner) if (moved.nodeType === ELEMENT) tidyOne(moved as Element);
      continue;
    }
    tidyOne(element);
  }
}

function tidyOne(element: Element): void {
  const attributes = [...element.attributes]
    .map((a) => [a.name, a.name === "style" ? styled(a.value) : a.value] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  for (const [name] of attributes) element.removeAttribute(name);
  for (const [name, value] of attributes) element.setAttribute(name, value);
  tidy(element);
}

/** The HTML `box` holds, in the kept form. */
export function kept(box: Element): string {
  const copy = box.cloneNode(true) as Element;
  tidy(copy);
  copy.normalize();
  return `${copy.innerHTML
    .replace(/\b(id|for|form|aria-controls|aria-labelledby|aria-describedby)="([^"]*(?:radix-|_r_|«)[^"]*)"/g, '$1="…"')
    .replace(/></g, ">\n<")}\n`;
}

/** The text of a sheet: its words and its buttons, in order, without spaces (a sheet made of HTML and the parts library's Sheet are framed differently). */
export function textOf(box: Element): string {
  return (box.textContent ?? "").replace(/\s+/g, "");
}
