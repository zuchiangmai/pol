// What 健康's view is given and says of itself, in the shape the views that came
// with pol were written against (index.ts says why only 健康 is left here).
// `os` is the part of V0.2's handle (sibian-os src/lib/os.d.ts, OsHandle) the
// view still asks for; what V0.2's handle did with records is the app's side,
// the `api` it is handed (@pol/app-kit views/health).

import type { ReactNode } from "react";

export interface ViewOs {
  /** The person on this device; no identity unlocked: an empty id. */
  me(): { id: string; name: string };
  /** Says one line at the foot of the page. */
  toast(text: string, bad?: boolean): void;
  /**
   * Moves to a V0.2 address without its first slash: "events/abc" is the
   * installed app named events at abc. An app that is not installed leads to
   * the workshop.
   */
  go(path: string, opts?: { replace?: boolean }): void;
}

/** What the view is given: the shell's `os`, the app's `api`, and `sub`, where in itself the app is. */
export interface ViewProps<Api = unknown> {
  readonly os: ViewOs;
  readonly api: Api;
  readonly sub: string;
}

export type ViewComponent = (props: ViewProps<never>) => ReactNode;

/** A view, by the name the app shows it under (ctx.views.show); its code loads the first time it is drawn. */
export interface ViewEntry {
  load(): Promise<ViewComponent>;
}

export type Views = Readonly<Record<string, ViewEntry>>;
