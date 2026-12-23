import { isPlainRecord } from "./model.ts";

export const PREVIEW_ESCAPE_MESSAGE_TYPE = "demos:preview-escape" as const;

interface PreviewEscapeMessage {
  readonly type: typeof PREVIEW_ESCAPE_MESSAGE_TYPE;
}

export const BLOCKED_PREVIEW_TAGS = ["iframe", "frame", "object", "embed", "fencedframe", "portal"] as const;

export function isPreviewEscapeMessage(data: unknown): data is PreviewEscapeMessage {
  return isPlainRecord(data) && data.type === PREVIEW_ESCAPE_MESSAGE_TYPE;
}

const SANDBOX_STYLE =
  "iframe,frame,object,embed,fencedframe,portal{display:none!important;visibility:hidden!important;pointer-events:none!important;width:0!important;height:0!important;border:0!important}";

const SANDBOX_IIFE = `(() => {
  const apply = Reflect.apply;
  const getOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
  const defineProperty = Object.defineProperty;
  const freeze = Object.freeze;
  const toLowerCase = String.prototype.toLowerCase;
  const trim = String.prototype.trim;
  const parentWindow = window.parent;
  const postMessage = parentWindow && parentWindow !== window ? parentWindow.postMessage : null;
  const addEventListener = window.addEventListener;
  const remove = Element.prototype.remove;
  const setAttribute = Element.prototype.setAttribute;
  const removeAttribute = Element.prototype.removeAttribute;
  const querySelectorAll = Element.prototype.querySelectorAll;
  const createElement = Document.prototype.createElement;
  const createElementNS = Document.prototype.createElementNS;
  const tagNameGetter = getOwnPropertyDescriptor(Element.prototype, "tagName")?.get;
  const keyGetter = typeof KeyboardEvent !== "undefined" ? getOwnPropertyDescriptor(KeyboardEvent.prototype, "key")?.get : undefined;
  const composingGetter = typeof KeyboardEvent !== "undefined" ? getOwnPropertyDescriptor(KeyboardEvent.prototype, "isComposing")?.get : undefined;
  const keyCodeGetter = typeof KeyboardEvent !== "undefined" ? getOwnPropertyDescriptor(KeyboardEvent.prototype, "keyCode")?.get : undefined;
  const blocked = freeze({ iframe: 1, frame: 1, object: 1, embed: 1, fencedframe: 1, portal: 1 });
  const selector = "iframe,frame,object,embed,fencedframe,portal";
  const attrs = freeze(["src", "srcdoc", "data", "codebase"]);
  const tagOf = (value) => apply(toLowerCase, apply(trim, String(value ?? ""), []), []);
  const isBlocked = (name) => blocked[tagOf(name)] === 1;
  const neutralize = (node) => {
    if (!node || typeof node !== "object") return;
    for (let i = 0; i < attrs.length; i += 1) {
      try {
        apply(removeAttribute, node, [attrs[i]]);
      } catch {}
    }
    try {
      apply(setAttribute, node, ["hidden", ""]);
    } catch {}
    try {
      apply(remove, node, []);
    } catch {}
  };
  const sweep = (root) => {
    if (!root || typeof root !== "object") return;
    const ownTag = tagNameGetter ? apply(tagNameGetter, root, []) : root.tagName;
    if (ownTag && isBlocked(ownTag)) {
      neutralize(root);
      return;
    }
    try {
      const list = apply(querySelectorAll, root, [selector]);
      for (let i = 0; i < list.length; i += 1) {
        neutralize(list[i]);
      }
    } catch {}
  };
  const lockProps = (ctor, names) => {
    if (typeof ctor !== "function" || !ctor.prototype) return;
    for (let i = 0; i < names.length; i += 1) {
      try {
        defineProperty(ctor.prototype, names[i], {
          configurable: false,
          enumerable: true,
          get() {
            return "";
          },
          set() {},
        });
      } catch {}
    }
  };
  lockProps(globalThis.HTMLIFrameElement, ["src", "srcdoc"]);
  lockProps(globalThis.HTMLFrameElement, ["src"]);
  lockProps(globalThis.HTMLObjectElement, ["data", "codebase"]);
  lockProps(globalThis.HTMLEmbedElement, ["src"]);
  try {
    Document.prototype.createElement = function (name, options) {
      if (isBlocked(name)) {
        const div = apply(createElement, this, ["div"]);
        apply(setAttribute, div, ["hidden", ""]);
        apply(setAttribute, div, ["data-blocked-tag", tagOf(name)]);
        return div;
      }
      return options !== undefined ? apply(createElement, this, [name, options]) : apply(createElement, this, [name]);
    };
    Document.prototype.createElementNS = function (ns, name, options) {
      const local = String(name ?? "").split(":").pop();
      if (isBlocked(local)) {
        const div = apply(createElement, this, ["div"]);
        apply(setAttribute, div, ["hidden", ""]);
        apply(setAttribute, div, ["data-blocked-tag", tagOf(local)]);
        return div;
      }
      return options !== undefined ? apply(createElementNS, this, [ns, name, options]) : apply(createElementNS, this, [ns, name]);
    };
  } catch {}
  if (typeof MutationObserver === "function") {
    const observer = new MutationObserver((records) => {
      for (let i = 0; i < records.length; i += 1) {
        const added = records[i].addedNodes;
        for (let j = 0; j < added.length; j += 1) {
          const item = added[j];
          if (item && item.nodeType === 1) sweep(item);
        }
      }
    });
    if (document.documentElement) {
      sweep(document.documentElement);
      observer.observe(document.documentElement, { childList: true, subtree: true });
    }
  }
  apply(addEventListener, window, [
    "DOMContentLoaded",
    () => {
      if (document.documentElement) sweep(document.documentElement);
    },
    true,
  ]);
  apply(addEventListener, window, [
    "keydown",
    (event) => {
      const key = keyGetter ? apply(keyGetter, event, []) : event?.key;
      const composing = composingGetter ? apply(composingGetter, event, []) : Boolean(event?.isComposing);
      const code = keyCodeGetter ? apply(keyCodeGetter, event, []) : Number(event?.keyCode ?? 0);
      if (key === "Escape" && !composing && code !== 229 && postMessage) {
        apply(postMessage, parentWindow, [freeze({ type: "${PREVIEW_ESCAPE_MESSAGE_TYPE}" }), "*"]);
      }
    },
    true,
  ]);
})();`;

const INJECTED_SNIPPET = `<style data-demos-sandbox="1">${SANDBOX_STYLE}</style><script data-demos-sandbox="1">${SANDBOX_IIFE}</script>`;

function findTagOutsideComments(html: string, pattern: RegExp): { readonly index: number; readonly end: number } | undefined {
  let cursor = 0;
  while (cursor < html.length) {
    const commentStart = html.indexOf("<!--", cursor);
    const slice = commentStart >= 0 ? html.slice(cursor, commentStart) : html.slice(cursor);
    const match = pattern.exec(slice);
    if (match) {
      const index = cursor + match.index;
      return { index, end: index + match[0].length };
    }
    if (commentStart < 0) return undefined;
    const commentEnd = html.indexOf("-->", commentStart + 4);
    if (commentEnd < 0) return undefined;
    cursor = commentEnd + 3;
  }
  return undefined;
}

export function injectPreviewSandbox(html: string): string {
  if (html.includes('data-demos-sandbox="1"')) return html;
  const head = findTagOutsideComments(html, /<head\b[^>]*>/i);
  if (head) {
    return `${html.slice(0, head.end)}${INJECTED_SNIPPET}${html.slice(head.end)}`;
  }
  const root = findTagOutsideComments(html, /<html\b[^>]*>/i);
  if (root) {
    return `${html.slice(0, root.end)}<head>${INJECTED_SNIPPET}</head>${html.slice(root.end)}`;
  }
  const doctype = findTagOutsideComments(html, /<!doctype\b[^>]*>/i);
  if (doctype) {
    return `${html.slice(0, doctype.end)}<head>${INJECTED_SNIPPET}</head>${html.slice(doctype.end)}`;
  }
  return `${INJECTED_SNIPPET}${html}`;
}
