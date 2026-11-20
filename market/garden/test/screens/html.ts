// How 园地's screens are kept: the HTML a box holds, in one canonical form,
// so that the view that came with pol (drawn partly with innerHTML from
// template strings) and the page rewritten after DeepSeek Harness (drawn by
// React) can be held to the same text. The form changes nothing a person sees:
//
// - adjacent text is one text (React may give a sentence and the space after it as two);
// - the line breaks and indents between tags in V0.2's templates go: each sits between the children of a flex row, a
//   grid or a block, where it draws nothing;
// - each element's attributes are in the order of their names: React sets them in the order of its props.
//
// Then each tag starts a line, as the other apps' kept screens do.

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

/** The HTML `box` holds, in the kept form. */
export function kept(box: Element): string {
  const copy = box.cloneNode(true) as Element;
  copy.normalize();
  tidy(copy);
  return `${copy.innerHTML.replace(/></g, ">\n<")}\n`;
}

/** The words of a sheet and its buttons, in order, without spaces: what is typed into its fields is not among them. */
export function textOf(box: Element): string {
  const copy = box.cloneNode(true) as Element;
  for (const field of copy.querySelectorAll("textarea, svg")) field.remove();
  return (copy.textContent ?? "").replace(/\s+/g, "");
}

/** The words on a sheet's buttons and links, in order (a button with no words, such as the sheet's close mark, is not one). */
export function buttonsOf(box: Element): string[] {
  return [...box.querySelectorAll("button, a[href], summary")]
    .map((b) => (b.textContent ?? "").replace(/\s+/g, ""))
    .filter((x) => x !== "");
}
