// Draws what an app drew (view.ts) into DOM nodes, for the shell's hand-made
// pages: `renderView` builds fresh nodes from a checked tree, and `redrawInto`
// puts them in place of the last ones, carrying over what the person had
// there. What may be drawn, and what each element comes to, is view.ts's
// `checkView`; @pol/ui's TreeView draws the same checked tree with React.

import {
  type CheckedElement,
  type CheckedIcon,
  type CheckedQr,
  type CheckedSigil,
  type CheckedView,
  checkView,
  guard,
  PAGER_HAND_MS,
  PAGER_SETTLE_MS,
  type Pager,
  pagerAt,
  type View,
} from "./view.ts";

const SVG = "http://www.w3.org/2000/svg";

/**
 * Draws a view into DOM nodes. `report` receives what an app's callback
 * throws or rejects with, so one broken button does not break the page;
 * `after` runs once a callback has finished, for the shell to draw again.
 */
export function renderView(view: View, doc: Document, report: (err: unknown) => void = () => {}, after: () => void = () => {}): Node {
  return draw(checkView(view, doc.baseURI), doc, report, after);
}

const isList = (view: CheckedView): view is readonly CheckedView[] => Array.isArray(view);

function draw(view: CheckedView, doc: Document, report: (err: unknown) => void, after: () => void): Node {
  if (view === null) return doc.createTextNode("");
  if (typeof view === "string") return doc.createTextNode(view);
  if (isList(view)) {
    const fragment = doc.createDocumentFragment();
    for (const child of view) fragment.append(draw(child, doc, report, after));
    return fragment;
  }
  switch (view.kind) {
    case "icon":
      return drawIcon(view, doc);
    case "qr":
      return drawQr(view, doc);
    case "sigil":
      return drawSigil(view, doc);
    case "element":
      return drawElement(view, doc, report, after);
  }
}

function drawElement(element: CheckedElement, doc: Document, report: (err: unknown) => void, after: () => void): Node {
  const node = doc.createElement(element.tag);
  // `then` runs once the callback is done. Typing does not draw again by itself, so a field is not replaced under
  // every keystroke; an app whose page follows the text asks to be drawn (slots.refresh), and redrawInto keeps the caret.
  const guarded = <A extends unknown[]>(fn: (...args: A) => unknown, then: () => void = after): ((...args: A) => void) =>
    guard(fn, report, then);
  let value: string | undefined;
  for (const prop of element.props) {
    switch (prop.name) {
      case "class":
        node.className = prop.value;
        break;
      case "title":
      case "placeholder":
      case "type":
      case "accept":
        node.setAttribute(prop.name, prop.value);
        break;
      case "href":
        node.setAttribute("href", prop.value);
        node.setAttribute("rel", "noopener noreferrer");
        break;
      case "value":
        value = prop.value;
        (node as HTMLInputElement).value = prop.value;
        break;
      case "checked":
        (node as HTMLInputElement).checked = prop.value;
        break;
      case "disabled":
        (node as HTMLButtonElement).disabled = prop.value;
        break;
      case "onClick": {
        // The innermost handler takes the click: an app has no event to stop it on,
        // and a button inside a clickable card means the button.
        const onClick = guarded(prop.value);
        node.addEventListener("click", (event) => {
          event.stopPropagation();
          onClick();
        });
        if (element.pressable) {
          // Something clickable that is not a button is still reached and pressed from the keyboard.
          node.setAttribute("role", "button");
          node.tabIndex = 0;
          node.addEventListener("keydown", (event) => {
            const { key } = event as KeyboardEvent;
            if (key !== "Enter" && key !== " ") return;
            event.preventDefault();
            event.stopPropagation();
            onClick();
          });
        }
        break;
      }
      case "onInput": {
        // While an input method composes (pinyin, kana), the text in the field is not yet what the person means,
        // and a redraw then would end the composition: the app hears the text once it is composed.
        const onInput = guarded(prop.value, () => {});
        const send = (): void => onInput((node as HTMLInputElement).value);
        node.addEventListener("input", (event) => {
          if (!(event as InputEvent).isComposing) send();
        });
        node.addEventListener("compositionend", send);
        break;
      }
      case "onToggle": {
        const onToggle = guarded(prop.value);
        node.addEventListener("change", () => onToggle((node as HTMLInputElement).checked));
        break;
      }
      case "onFile": {
        const onFile = guarded(prop.value);
        node.addEventListener("change", () => {
          const file = (node as HTMLInputElement).files?.[0];
          if (!file) return;
          void file.text().then(
            (text) => onFile({ name: file.name, size: file.size, text }),
            (err: unknown) => report(err),
          );
          // The same file picked again is a change too.
          (node as HTMLInputElement).value = "";
        });
        break;
      }
      case "pager":
        makePager(node, prop.value, guarded);
        break;
      case "vars":
        for (const [key, number] of prop.value) node.style.setProperty(key, number);
        break;
    }
  }
  for (const child of element.children) node.append(draw(child, doc, report, after));
  // A select shows the option its value names, and the options are only there now.
  if (element.tag === "select" && value !== undefined) (node as HTMLSelectElement).value = value;
  return node;
}

/** An icon (a-, i-) or a picture (p-) from the page's own sprite. */
function drawIcon(icon: CheckedIcon, doc: Document): Node {
  const svg = doc.createElementNS(SVG, "svg");
  if (icon.class !== undefined) svg.setAttribute("class", icon.class);
  svg.setAttribute("aria-hidden", "true");
  const use = doc.createElementNS(SVG, "use");
  use.setAttribute("href", icon.href);
  svg.append(use);
  return svg;
}

/** A QR code: one path of dark squares. */
function drawQr(qr: CheckedQr, doc: Document): Node {
  const { size, path } = qr.figure;
  const svg = doc.createElementNS(SVG, "svg");
  if (qr.class !== undefined) svg.setAttribute("class", qr.class);
  svg.setAttribute("viewBox", `0 0 ${size} ${size}`);
  svg.setAttribute("shape-rendering", "crispEdges");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "QR");
  const d = doc.createElementNS(SVG, "path");
  d.setAttribute("d", path);
  d.setAttribute("fill", "currentColor");
  svg.append(d);
  return svg;
}

/** V0.2's mark of an identity: its ground, then its cells. */
function drawSigil(sigil: CheckedSigil, doc: Document): Node {
  const { ground, ink, cells } = sigil.figure;
  const svg = doc.createElementNS(SVG, "svg");
  svg.setAttribute("class", sigil.class);
  svg.setAttribute("viewBox", "-1 -1 7 7");
  svg.setAttribute("width", String(sigil.size));
  svg.setAttribute("height", String(sigil.size));
  svg.setAttribute("aria-hidden", "true");
  const back = doc.createElementNS(SVG, "rect");
  for (const [k, v] of [
    ["x", "-1"],
    ["y", "-1"],
    ["width", "7"],
    ["height", "7"],
    ["rx", "1.2"],
    ["fill", ground],
  ])
    back.setAttribute(k as string, v as string);
  const group = doc.createElementNS(SVG, "g");
  group.setAttribute("fill", ink);
  group.setAttribute("shape-rendering", "crispEdges");
  for (const [x, y] of cells) {
    const r = doc.createElementNS(SVG, "rect");
    for (const [k, v] of [
      ["x", x],
      ["y", y],
      ["width", 1],
      ["height", 1],
    ] as const)
      r.setAttribute(k, String(v));
    group.append(r);
  }
  svg.append(back, group);
  return svg;
}

/** A pager's state lives on its own element (AGENTS.md: shared state has an owner); a redraw hands it to the new element. */
const PAGER = Symbol("pol.pager");

interface PagerState {
  readonly page: number;
  readonly per: number;
  readonly onPage: (page: number, per: number) => void;
  /** When the person last moved it by hand; a redraw then does not pull it back. */
  movedAt: number;
}

type PagerElement = Element & { [PAGER]?: PagerState };

const pagerOf = (el: Element): PagerState | undefined => (el as PagerElement)[PAGER];

function makePager(
  node: HTMLElement,
  pager: Pager,
  guarded: <A extends unknown[]>(fn: (...args: A) => unknown) => (...args: A) => void,
): void {
  const state: PagerState = { page: pager.page, per: pager.per, onPage: guarded(pager.onPage), movedAt: 0 };
  (node as PagerElement)[PAGER] = state;
  node.tabIndex = 0;
  for (const kind of ["wheel", "touchstart", "pointerdown"])
    node.addEventListener(
      kind,
      () => {
        state.movedAt = Date.now();
      },
      { passive: true },
    );
  let settle: ReturnType<typeof setTimeout> | undefined;
  node.addEventListener("scroll", () => {
    clearTimeout(settle);
    settle = setTimeout(() => {
      // A redraw may have replaced this element meanwhile; a detached one measures nothing.
      if (!node.isConnected) return;
      const at = whereIs(node);
      if (at.page !== pager.page || at.per !== pager.per) state.onPage(at.page, at.per);
    }, PAGER_SETTLE_MS);
  });
  node.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    state.movedAt = Date.now();
    node.scrollBy({ left: (event.key === "ArrowRight" ? 1 : -1) * node.clientWidth, behavior: "smooth" });
  });
}

/** Where a pager element is: view.ts's pagerAt, measured. */
function whereIs(node: Element): { page: number; per: number } {
  return pagerAt(
    node.getBoundingClientRect(),
    [...node.children].map((child) => child.getBoundingClientRect()),
  );
}

/**
 * After a redraw: go on to the page the app asked for (a redraw may have cut
 * the last move short), or tell the app how many pages fit now. While the
 * person is moving it by hand, leave it: its scroll tells the app where it is.
 */
function placePagers(box: Element, before: ReadonlyMap<string, number>): void {
  for (const node of box.querySelectorAll("*")) {
    const pager = pagerOf(node);
    if (!pager) continue;
    const movedAt = before.get(pathOf(box, node).join("/"));
    if (movedAt !== undefined) pager.movedAt = movedAt;
    const at = whereIs(node);
    const el = node as HTMLElement;
    if (pager.page !== at.page && Date.now() - pager.movedAt >= PAGER_HAND_MS) {
      const fresh = movedAt === undefined;
      node.children[pager.page]?.scrollIntoView({ behavior: fresh ? "instant" : "smooth", block: "nearest", inline: "start" });
      // Snapping comes back once the move has stopped; on the way it would pull the page back to where it was.
      let back: ReturnType<typeof setTimeout> | undefined;
      const snap = (): void => {
        clearTimeout(back);
        el.style.removeProperty("scroll-snap-type");
      };
      el.addEventListener("scrollend", snap, { once: true });
      back = setTimeout(snap, 900);
      continue;
    }
    el.style.removeProperty("scroll-snap-type");
    if (pager.page === at.page && pager.per !== at.per) pager.onPage(at.page, at.per);
  }
}

/**
 * Puts freshly drawn nodes in `box` in place of what was there, keeping what
 * the person had: how far each part was scrolled (a passport's pages, a long
 * list), and which field had the caret. A redraw builds new nodes, so both
 * carry over by position: the element at the same child path.
 */
export function redrawInto(box: Element, nodes: readonly Node[]): void {
  const scrolled: [path: number[], left: number, top: number][] = [];
  for (const el of box.querySelectorAll("*")) {
    if (el.scrollLeft !== 0 || el.scrollTop !== 0) scrolled.push([pathOf(box, el), el.scrollLeft, el.scrollTop]);
  }
  const active = box.ownerDocument.activeElement;
  const focused = active && active !== box && box.contains(active) ? pathOf(box, active) : undefined;
  const caret = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement ? caretOf(active) : undefined;
  // Each pager's hand-moved time, by position, for the element that takes its place.
  const pages = new Map<string, number>();
  for (const el of box.querySelectorAll("*")) {
    const pager = pagerOf(el);
    if (pager) pages.set(pathOf(box, el).join("/"), pager.movedAt);
  }

  box.replaceChildren(...nodes);

  for (const [path, left, top] of scrolled) {
    const el = at(box, path);
    // Put a pager back where it was without snapping: a snap now would cut short a move a redraw is carrying on.
    if (el && pagerOf(el)) (el as HTMLElement).style.setProperty("scroll-snap-type", "none");
    el?.scrollTo({ left, top, behavior: "instant" });
  }
  placePagers(box, pages);
  const again = focused && at(box, focused);
  if (again instanceof HTMLElement) {
    again.focus({ preventScroll: true });
    if (caret && (again instanceof HTMLInputElement || again instanceof HTMLTextAreaElement)) {
      again.setSelectionRange(caret[0], caret[1]);
    }
  }
}

function pathOf(box: Element, el: Element): number[] {
  const path: number[] = [];
  for (let node: Element = el; node !== box && node.parentElement; node = node.parentElement) {
    path.unshift(Array.prototype.indexOf.call(node.parentElement.children, node));
  }
  return path;
}

function at(box: Element, path: readonly number[]): Element | undefined {
  let node: Element | undefined = box;
  for (const i of path) node = node?.children[i];
  return node;
}

/** The selection in a field, where the field has one (a checkbox does not). */
function caretOf(field: HTMLInputElement | HTMLTextAreaElement): [number, number] | undefined {
  try {
    const { selectionStart, selectionEnd } = field;
    return selectionStart === null || selectionEnd === null ? undefined : [selectionStart, selectionEnd];
  } catch {
    return undefined;
  }
}
