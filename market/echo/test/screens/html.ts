// How 回声's screens are kept: the HTML a box holds, in one canonical form, so
// that V0.2's page (partly drawn from HTML strings: the small theatres) and
// the page rewritten after DeepSeek Harness (drawn by React) can be held to
// the same text. The form changes nothing a person sees:
//
// - adjacent text is one text (React may give a sentence and the space after it as two);
// - each element's attributes are in the order of their names;
// - a style is written one way: `name: value;`, separated by a space, a length with no
//   zero after its point (45.0px is 45px), as React writes it.
//
// Then each tag starts a line, as the other apps' kept screens do.
//
// A sheet is kept as its words and its controls (sheetOf): V0.2's view drew
// its own, the rewritten page draws the parts library's Sheet, framed
// differently, whose close button is its own.

const ELEMENT = 1;

function tidyStyle(style: string): string {
  return style
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .map((part) => {
      const at = part.indexOf(":");
      const value = part
        .slice(at + 1)
        .trim()
        .replace(/(\d)\.0+px\b/g, "$1px");
      return `${part.slice(0, at).trim()}: ${value};`;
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

/** What a control says: its text, else its label, else its placeholder. */
const said = (el: Element): string =>
  (el.textContent ?? "").replace(/\s+/g, " ").trim() || el.getAttribute("aria-label") || el.getAttribute("placeholder") || "";

/**
 * A sheet as kept: its words without spaces on the first line, then each control (button, link, field) on a line of
 * its own, in order, with what it says and whether it is off; `close` is the selector of the sheet's close button,
 * which is left out.
 */
export function sheetOf(sheet: Element, close: string): string {
  const copy = sheet.cloneNode(true) as Element;
  for (const x of copy.querySelectorAll(close)) x.remove();
  const controls = [...copy.querySelectorAll("button, a, input, textarea")].map((el) => {
    const kind = el.tagName.toLowerCase() === "input" ? `input:${el.getAttribute("type") ?? "text"}` : el.tagName.toLowerCase();
    const off = el.hasAttribute("disabled") || el.classList.contains("off") ? " (off)" : "";
    const on = el.getAttribute("aria-pressed") === "true" || (el as HTMLInputElement).checked ? " (on)" : "";
    const value = el.tagName === "INPUT" || el.tagName === "TEXTAREA" ? ` =${(el as HTMLInputElement).value}` : "";
    return `${kind} ${said(el)}${value}${on}${off}`;
  });
  return `${(copy.textContent ?? "").replace(/\s+/g, "")}\n${controls.join("\n")}\n`;
}
