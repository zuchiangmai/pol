// What the workshop's page (packages/app-workshop, the slot workshop.page) is
// given: where in the workshop the address is, where in it the page was
// opened from, and the ways to move. Each of its pages has an address of its
// own under /workshop: the list, 已装 (/workshop/installed), and an app's page
// (/workshop/<name> for one that came with pol, where V0.2's /kiln/<name>
// leads; /workshop/app/<ID> for any). The layout keeps the history (ctx.layout go,
// back.ts), so a page can be linked, and both the browser's back button and
// the page's own way back return to the list where it was scrolled to.
//
// 工坊 itself (/workshop) for now: the data tree packages/app-workshop draws
// into workshop.page, under the shell's bar (workshopPage). Transitional
// (P1b): this file goes, with its test (test/pages-workshop.test.ts) and its
// one line in index.tsx, once 工坊's own interface plugin registers its page in
// `main` and its addresses with ctx.layout (feat/ui-workshop).

import type { AppsService } from "@pol/device";
import type { PanelInfo } from "@pol/ui-layout";
import { cameFrom } from "@pol/ui-layout/back";
import { domain } from "../words.ts";
import type { ShellPages } from "./shell.ts";

const tKiln = domain("kiln");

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
 * layout's own move to an address (ctx.layout go).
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

/**
 * The app a person came to the workshop for: the workshop was opened from the address of one of V0.2's apps
 * (ui-notes' 前往工坊, `from`) and that app is not here yet. Once it is installed, the page goes back to that
 * address. Undefined otherwise.
 */
export function cameForApp(
  from: string | undefined,
  appOf: (address: string) => string | undefined,
  has: (name: string) => boolean,
): string | undefined {
  if (from === undefined) return undefined;
  const name = appOf(from);
  return name !== undefined && !has(name) ? name : undefined;
}

/**
 * 工坊's pages under /workshop, drawn by its data tree under the shell's bar. The workshop opened from the address of
 * one of V0.2's apps that is not here (ui-notes' 前往工坊) goes back there once that app is installed.
 */
export function workshopPage(shell: ShellPages): void {
  const { ctx, layout } = shell;
  shell.page({ key: "shell.workshop", exact: ["/workshop"], prefixes: ["/workshop/"], title: () => tKiln("工坊"), wide: true });
  shell.treePage("shell.workshop", {
    slot: "workshop.page",
    trees: (at: PanelInfo) => shell.drawn("workshop.page", { ...workshopAt(at.path, at, (address) => layout.go(address)) }),
    // 工坊 and 出品 are the two halves of V0.2's 工坊: both stand under its picture, on its ground.
    head: shell.headOf(
      () => tKiln("工坊"),
      (city) => city.dot("stoa", "kiln"),
    ),
  });

  const has = (name: string): boolean => ((ctx.get("apps") as AppsService | undefined)?.list() ?? []).some((a) => a.name === name);
  const v02AppAt = (address: string): string | undefined => {
    const lead = layout.lead(address);
    return lead.kind === "app" ? lead.name : undefined;
  };
  let wanted: { readonly name: string; readonly move: number } | undefined;
  let seen = -1;
  const arrive = (): void => {
    const at = layout.panelInfo.getSnapshot();
    if (at.move === seen) return;
    seen = at.move;
    const name = at.activePanelId === "shell.workshop" ? cameForApp(at.from, v02AppAt, has) : undefined;
    wanted = name === undefined ? undefined : { name, move: at.move };
  };
  ctx.effect(() => layout.panelInfo.subscribe(arrive), "ui.pages.workshop");
  arrive();
  ctx.on("apps/changed", () => {
    if (wanted === undefined || !has(wanted.name) || layout.panelInfo.getSnapshot().move !== wanted.move) return;
    wanted = undefined;
    history.back();
  });
}
