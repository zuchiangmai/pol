// How 现场's screens are kept: the HTML a box holds, in one canonical form, so
// that V0.2's view (partly drawn from HTML strings: the seats, and the two
// boxes it filled on an event's page) and the view rewritten after DeepSeek
// Harness (drawn by React) can be held to the same text. The form changes
// nothing a person sees:
//
// - adjacent text is one text (React may give a sentence and the space after it as two);
// - text of nothing but white space between two elements is left out: V0.2's HTML strings
//   were indented, and every place they were (between blocks, inside a flex row) draws none;
// - each element's attributes are in the order of their names;
// - a style is as the page's CSSOM writes it back (React sets a style through the CSSOM,
//   where V0.2 wrote it into a string).
//
// Then each tag starts a line, as the other apps' kept screens do.
//
// A sheet is kept as its words and its controls (sheetOf): V0.2's view made it
// of HTML, the rewritten page draws the parts library's Sheet, framed
// differently, whose close button is its own.

const ELEMENT = 1;
const TEXT = 3;

function tidyStyle(style: string): string {
  const probe = document.createElement("div");
  probe.setAttribute("style", style);
  return probe.style.cssText;
}

function tidy(node: Node): void {
  for (const child of [...node.childNodes]) {
    if (child.nodeType === TEXT) {
      const between = child.previousSibling?.nodeType === ELEMENT || child.nextSibling?.nodeType === ELEMENT;
      if (between && (child.textContent ?? "").trim() === "") child.remove();
      continue;
    }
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

/** What a control says: its text, else its label, else its placeholder. */
const said = (el: Element): string =>
  (el.textContent ?? "").replace(/\s+/g, " ").trim() || el.getAttribute("aria-label") || el.getAttribute("placeholder") || "";

/**
 * A sheet as kept: its words without spaces on the first line, then each control (button, link, field) on a line of
 * its own, in order, with what it says and whether it is off or ticked; `close` is the selector of the sheet's own
 * close button, which is left out.
 */
export function sheetOf(sheet: Element, close: string): string {
  const copy = sheet.cloneNode(true) as Element;
  for (const x of copy.querySelectorAll(close)) x.remove();
  const controls = [...copy.querySelectorAll("button, a, input, textarea")].map((el) => {
    const kind = el.tagName.toLowerCase() === "input" ? `input:${el.getAttribute("type") ?? "text"}` : el.tagName.toLowerCase();
    const off = el.hasAttribute("disabled") ? " (off)" : "";
    const on = el.getAttribute("aria-pressed") === "true" || (el as HTMLInputElement).checked ? " (on)" : "";
    const value = el.tagName === "INPUT" || el.tagName === "TEXTAREA" ? ` =${(el as HTMLInputElement).value}` : "";
    return `${kind} ${said(el)}${value}${on}${off}`;
  });
  return `${(copy.textContent ?? "").replace(/\s+/g, "")}\n${controls.join("\n")}\n`;
}
