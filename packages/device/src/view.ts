// What an app draws (zumind 0132): plain data, drawn by the kernel. An app
// never touches the DOM, so it holds no element, no ref and no raw HTML. The
// renderer takes only the tags and properties listed here, and links only to
// http(s) addresses; anything else fails as it is drawn.

export const TAGS = [
  "div",
  "section",
  "header",
  "footer",
  "p",
  "span",
  "strong",
  "em",
  "small",
  "code",
  "h1",
  "h2",
  "h3",
  "ul",
  "ol",
  "li",
  "a",
  "button",
  "input",
  "label",
  "textarea",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
] as const;

export type Tag = (typeof TAGS)[number];

export interface ViewProps {
  readonly class?: string;
  readonly href?: string;
  readonly title?: string;
  readonly value?: string;
  readonly placeholder?: string;
  readonly type?: "text" | "number" | "checkbox" | "password" | "search";
  readonly checked?: boolean;
  readonly disabled?: boolean;
  readonly onClick?: () => void;
  readonly onInput?: (value: string) => void;
  readonly onToggle?: (checked: boolean) => void;
}

export interface ViewElement {
  readonly tag: Tag;
  readonly props: ViewProps;
  readonly children: readonly View[];
}

export type View = string | number | boolean | null | undefined | ViewElement | readonly View[];

/** Builds a view element. */
export function v(tag: Tag, props: ViewProps = {}, ...children: View[]): ViewElement {
  return { tag, props, children };
}

export class RenderError extends Error {
  override name = "RenderError";
}

const ALLOWED_TAGS: ReadonlySet<string> = new Set(TAGS);

/**
 * Draws a view into DOM nodes. `report` receives what an app's callback
 * throws or rejects with, so one broken button does not break the page;
 * `after` runs once a callback has finished, for the shell to draw again.
 */
export function renderView(view: View, doc: Document, report: (err: unknown) => void = () => {}, after: () => void = () => {}): Node {
  if (view === null || view === undefined || typeof view === "boolean") return doc.createTextNode("");
  if (typeof view === "string" || typeof view === "number") return doc.createTextNode(String(view));
  if (Array.isArray(view)) {
    const fragment = doc.createDocumentFragment();
    for (const child of view as readonly View[]) fragment.append(renderView(child, doc, report, after));
    return fragment;
  }
  const element = view as ViewElement;
  if (!ALLOWED_TAGS.has(element.tag)) throw new RenderError(`the renderer does not draw <${String(element.tag)}>`);
  const node = doc.createElement(element.tag);
  // `then` runs once the callback is done; typing does not draw again, or the caret would be lost.
  const guard =
    <A extends unknown[]>(fn: (...args: A) => unknown, then: () => void = after) =>
    (...args: A): void => {
      try {
        void Promise.resolve(fn(...args)).then(then, (err: unknown) => {
          report(err);
          then();
        });
      } catch (err) {
        report(err);
        then();
      }
    };
  for (const [name, value] of Object.entries(element.props)) {
    if (value === undefined) continue;
    switch (name) {
      case "class":
        node.className = String(value);
        break;
      case "title":
      case "placeholder":
        node.setAttribute(name, String(value));
        break;
      case "href":
        if (element.tag !== "a") throw new RenderError(`<${element.tag}> takes no href`);
        node.setAttribute("href", safeHref(String(value), doc));
        node.setAttribute("rel", "noopener noreferrer");
        break;
      case "value":
        (node as HTMLInputElement).value = String(value);
        break;
      case "type":
        if (element.tag !== "input") throw new RenderError(`<${element.tag}> takes no type`);
        node.setAttribute("type", String(value));
        break;
      case "checked":
        (node as HTMLInputElement).checked = Boolean(value);
        break;
      case "disabled":
        (node as HTMLButtonElement).disabled = Boolean(value);
        break;
      case "onClick":
        node.addEventListener("click", guard(value as () => void));
        break;
      case "onInput": {
        const onInput = guard(value as (text: string) => void, () => {});
        node.addEventListener("input", () => onInput((node as HTMLInputElement).value));
        break;
      }
      case "onToggle": {
        const onToggle = guard(value as (checked: boolean) => void);
        node.addEventListener("change", () => onToggle((node as HTMLInputElement).checked));
        break;
      }
      default:
        throw new RenderError(`<${element.tag}> takes no ${name}`);
    }
  }
  for (const child of element.children) node.append(renderView(child, doc, report, after));
  return node;
}

/** Only http(s) addresses, relative ones included; never javascript:, data: or the like. */
function safeHref(href: string, doc: Document): string {
  let url: URL;
  try {
    url = new URL(href, doc.baseURI);
  } catch {
    throw new RenderError(`not an address: ${href}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new RenderError(`links go to http(s) only, not ${url.protocol}`);
  return url.href;
}
