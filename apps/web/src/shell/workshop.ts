// What the workshop's page (packages/app-workshop, the slot workshop.page) is
// given: where in the workshop the address is, where in it the page was
// opened from, and the ways to move. Each of its pages has an address of its
// own under /workshop: the list, 已装 (/workshop/installed), and an app's page
// (/workshop/<name> for one that came with pol, where V0.2's /kiln/<name>
// leads; /workshop/app/<ID> for any). The shell keeps the history (main.ts go,
// back.ts), so a page can be linked, and both the browser's back button and
// the page's own way back return to the list where it was scrolled to.
// Nothing here touches the DOM.

import { cameFrom } from "@pol/ui-layout/back";

export interface WorkshopAt {
  /** Where in the workshop the address is: what follows /workshop/, each part decoded; "" for the list. */
  readonly path: string;
  /** Where in the workshop this page was opened from, as `path`; undefined when it was opened from elsewhere, or straight from a link. */
  readonly from: string | undefined;
  /** Moves to another page of the workshop, `path` as above: a new history entry. */
  readonly go: (path: string) => void;
  /** One step back in history, to `from` as it was left. */
  readonly back: () => void;
}

const decoded = (part: string): string => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

/** Where in the workshop an address's path is (what follows /workshop/, decoded); undefined for one outside it. */
export function inWorkshop(pathname: string): string | undefined {
  const match = /^\/workshop(?:\/(.*))?$/.exec(pathname);
  if (!match) return undefined;
  return (match[1] ?? "")
    .split("/")
    .filter((part) => part !== "")
    .map(decoded)
    .join("/");
}

/**
 * What the workshop's page is given at `pathname`, in the history entry whose state is `state`; `move` is the
 * shell's own move to an address (main.ts go).
 */
export function workshopAt(
  pathname: string,
  state: unknown,
  move: (address: string) => void,
  h: Pick<History, "back"> = history,
): WorkshopAt {
  const came = cameFrom(state);
  return {
    path: inWorkshop(pathname) ?? "",
    from: came === undefined ? undefined : inWorkshop(came.replace(/[?#].*$/, "")),
    go: (path) => move(path === "" ? "/workshop" : `/workshop/${path.split("/").map(encodeURIComponent).join("/")}`),
    back: () => h.back(),
  };
}
