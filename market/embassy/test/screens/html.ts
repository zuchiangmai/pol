// How 大使馆's screens are kept: the HTML a box holds, in one canonical form,
// so that V0.2's page (parts of it drawn from HTML strings) and the page
// rewritten after DeepSeek Harness (drawn by React) are held to the same
// text. The form changes nothing a person sees:
//
// - adjacent text is one text (React may give a sentence and the space after it as two);
// - the line breaks and indents between tags in V0.2's templates go: each sits between the children of a flex row, a
//   grid or a block, where it draws nothing;
// - each element's attributes are in the order of their names;
// - a style is written one way, `name: value;` each (a string of HTML writes `flex:none`, React `flex: none;`).
//
// Then each tag starts a line, as the other apps' kept screens do.

const ELEMENT = 1;
const TEXT = 3;

/** A style attribute written one way. */
const styled = (value: string): string =>
  value
    .split(";")
    .map((d) => d.trim())
    .filter(Boolean)
    .map((d) => {
      const i = d.indexOf(":");
      return `${d.slice(0, i).trim()}: ${d.slice(i + 1).trim()};`;
    })
    .join(" ");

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
