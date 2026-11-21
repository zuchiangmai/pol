// The page's addresses are paths (/push, /workshop/app/<id>, /@name), kept
// with the History API: the shell draws each one without loading the page
// again, and the host answers every path with index.html (nginx try_files,
// Vite's own fallback in development). What is here decides, without a DOM,
// which page an address is, what the page is called, and which links the
// shell keeps to itself.

/** Paths that belong to the host and the directory, never to a page. */
const SERVED = ["/.well-known/", "/directory/"] as const;

/** The path an old #/ address stands for (#/push is /push); undefined when the hash is not one. */
export function legacyPath(hash: string): string | undefined {
  return hash.startsWith("#/") ? hash.slice(1) : undefined;
}

/**
 * Whether a click on a link to `href` stays in the shell: the same origin, a
 * path the shell draws, opened in this window with no modifier key. Anything
 * else is left to the browser.
 */
export function keepsInShell(
  href: URL,
  here: URL,
  click: { button: number; modified: boolean; target: string; download: boolean },
): boolean {
  if (click.button !== 0 || click.modified || click.download) return false;
  if (click.target !== "" && click.target !== "_self") return false;
  if (href.origin !== here.origin) return false;
  return !SERVED.some((prefix) => href.pathname.startsWith(prefix));
}

/** Which page draws a path: an exact route, else the longest prefix it starts with, else the fallback. */
export function pageFor<P>(path: string, exact: Readonly<Record<string, P>>, prefixed: readonly (readonly [string, P])[], fallback: P): P {
  if (Object.hasOwn(exact, path)) return exact[path] as P;
  const trimmed = path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
  if (Object.hasOwn(exact, trimmed)) return exact[trimmed] as P;
  return longestPrefix(path, prefixed)?.[1] ?? fallback;
}

/**
 * The longest of the prefixes that `path` starts with, and what it leads to; undefined when none does. Which one
 * answers does not depend on the order the prefixes came in: /settings/log/ answers before /settings/ whichever page
 * registered first.
 */
export function longestPrefix<P>(path: string, prefixed: readonly (readonly [string, P])[]): readonly [string, P] | undefined {
  let best: readonly [string, P] | undefined;
  for (const entry of prefixed) {
    if (path.startsWith(entry[0]) && (best === undefined || entry[0].length > best[0].length)) best = entry;
  }
  return best;
}

/**
 * What follows a page's address, each part decoded: "a%20b/c" is "a b/c". A part that is no well-formed escape stays
 * as it is. A page that hands `rest` to its entry as `sub` hands it so.
 */
export function decodedRest(rest: string): string {
  return rest
    .split("/")
    .map((part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    })
    .join("/");
}

/** A page of the shell: how it is drawn, and its name for the tab and for screen readers (undefined: the city's own name). */
export interface Route<D> {
  readonly draw: D;
  readonly title: (path: string) => string | undefined;
}

/** The tab's title: the page's name and the city's, or the city's alone on the desktop. */
export function documentTitle(page: string | undefined, city: string): string {
  return page === undefined || page === "" || page === city ? city : `${page} · ${city}`;
}

/** Where a page was scrolled to, kept in its history entry so going back returns there. */
export function scrollOf(state: unknown): number {
  const y = (state as { y?: unknown } | null)?.y;
  return typeof y === "number" && Number.isFinite(y) && y > 0 ? y : 0;
}
