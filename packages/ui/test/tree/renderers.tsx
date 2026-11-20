// The two renderers of an app's tree, driven the same way: the kernel's DOM
// renderer as the shell drives it now (renderView into a box, redrawInto on
// each redraw, `after` drawing again), and TreeView in a React root. A test
// that runs against both shows the two do the same.

import { redrawInto, renderView, type View } from "@pol/device";
import { act, useReducer } from "react";
import { createRoot } from "react-dom/client";
import { TreeView } from "../../src/tree/index.ts";

// React's act() warns unless the test says it is one.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A page with an app's tree drawn on it. */
export interface Page {
  readonly box: HTMLElement;
  /** Does what the person does, then waits for what it set going: the callback, and the redraw after it. */
  act(fn: () => unknown): Promise<void>;
  /** The app asks to be drawn again (slots.refresh): the shell draws its tree anew. */
  redraw(): Promise<void>;
  close(): void;
}

export interface Renderer {
  readonly name: string;
  /** Draws `tree()` into a box on the page, and again after each callback; what a callback throws goes to `report`. */
  open(tree: () => View, report?: (err: unknown) => void): Promise<Page>;
}

export const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

export const dom: Renderer = {
  name: "renderView",
  async open(tree, report = () => {}) {
    const box = document.createElement("div");
    document.body.append(box);
    const draw = (): void => redrawInto(box, [renderView(tree(), document, report, draw)]);
    draw();
    return {
      box,
      async act(fn) {
        await fn();
        await settle();
      },
      async redraw() {
        draw();
      },
      close: () => box.remove(),
    };
  },
};

export const react: Renderer = {
  name: "TreeView",
  async open(tree, report = () => {}) {
    const box = document.createElement("div");
    document.body.append(box);
    const root = createRoot(box);
    let again: () => void = () => {};
    function Shell() {
      const [, bump] = useReducer((n: number) => n + 1, 0);
      again = bump;
      return <TreeView view={tree()} report={report} after={bump} />;
    }
    await act(async () => root.render(<Shell />));
    return {
      box,
      async act(fn) {
        await act(async () => {
          await fn();
          await settle();
        });
      },
      async redraw() {
        await act(async () => again());
      },
      close() {
        act(() => root.unmount());
        box.remove();
      },
    };
  },
};

export const RENDERERS: readonly Renderer[] = [dom, react];

/** What the kernel's DOM renderer draws for a tree (see `shown`). */
export function shownByDom(view: View): string {
  const box = document.createElement("div");
  box.append(renderView(view, document));
  return shown(box);
}

/** What TreeView draws for a tree (see `shown`); what it throws as it renders is thrown here. */
export async function shownByReact(view: View): Promise<string> {
  const box = document.createElement("div");
  document.body.append(box);
  let thrown: { error: unknown } | undefined;
  const root = createRoot(box, {
    onUncaughtError: (error) => {
      thrown = { error };
    },
  });
  await act(async () => root.render(<TreeView view={view} report={() => {}} after={() => {}} />));
  const html = shown(box);
  act(() => root.unmount());
  box.remove();
  if (thrown) throw thrown.error;
  return html;
}

const fields = (box: Element): (HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement)[] => [
  ...box.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("input, textarea, select"),
];

/**
 * What a box shows, the same however it was drawn: its HTML with each element's attributes in one order (the DOM
 * renderer sets them in the app's order, React in its own), and the state of each field, which is not markup.
 */
export function shown(box: Element): string {
  const copy = box.cloneNode(true) as Element;
  for (const el of [copy, ...copy.querySelectorAll("*")]) {
    const attributes = [...el.attributes].map((a) => [a.name, a.value] as const).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    for (const [name] of attributes) el.removeAttribute(name);
    for (const [name, value] of attributes) el.setAttribute(name, value);
  }
  const state = fields(box).map((field) => {
    const checked = field instanceof HTMLInputElement ? ` checked=${field.checked}` : "";
    const index = field instanceof HTMLSelectElement ? ` selected=${field.selectedIndex}` : "";
    return `${field.tagName.toLowerCase()} value=${JSON.stringify(field.value)}${checked}${index} disabled=${field.disabled}`;
  });
  return [copy.innerHTML, ...state].join("\n");
}
