// What the pages' tests draw them with: the props their registrations would
// give them (src/face.ts), made up, each part a test may give its own. The
// words are the source words (zh-Hans), as the tests pin them.

import { cell } from "@pol/app-kit/source";
import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import type { PanelInfo } from "@pol/ui-layout";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { NotesProps, Words } from "../src/face.ts";
import type { AppWait } from "../src/missing.ts";
import { MissingPage } from "../src/missing-page.tsx";
import type { Notes } from "../src/notes.ts";
import { NotesPage } from "../src/notes-page.tsx";

export const words: Words = { os: domain("os"), log: domain("log") };

/** Where the page is, as the layout says it: the desktop's address unless `over` says. */
export function at(over: Partial<PanelInfo> = {}): PanelInfo {
  return {
    activePanelId: null,
    app: null,
    rest: "",
    missing: null,
    path: "/",
    search: "",
    hash: "",
    from: undefined,
    move: 1,
    moved: false,
    y: 0,
    ...over,
  };
}

/** A page drawn into a box in the body; `root` unmounts it. */
export interface Drawn {
  readonly box: HTMLElement;
  /** Where it moved (`go`), and how many times its way back was pressed. */
  readonly went: string[];
  readonly factories: [string, unknown][];
  readonly backs: () => number;
  unmount(): void;
}

function mount(
  draw: (went: string[], back: () => void, factories: [string, unknown][]) => Parameters<ReturnType<typeof createRoot>["render"]>[0],
): Drawn {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const went: string[] = [];
  const factories: [string, unknown][] = [];
  let backs = 0;
  act(() =>
    root.render(
      draw(
        went,
        () => {
          backs += 1;
        },
        factories,
      ),
    ),
  );
  return { box, went, factories, backs: () => backs, unmount: () => act(() => root.unmount()) };
}

export interface NotesShape {
  readonly notes: ReturnType<typeof cell<Notes>> | Notes;
  readonly write?: NotesProps["write"];
  readonly draft?: ReturnType<typeof cell<{ draft: string }>>;
  readonly info?: PanelInfo;
}

/** 日志's page with made-up notes, the store's draft in a cell its actions write. */
export function drawNotes({ notes, write = async () => true, draft = cell({ draft: "" }), info = at() }: NotesShape): Drawn {
  return mount((went, back, factories) => (
    <NotesPage
      {...standardKit({
        usePanelInfo: hookOf(info),
        go: (path: string) => void went.push(path),
        renderFactorySlot: (name, props, options) => {
          factories.push([name, props]);
          return options?.fallback ?? null;
        },
      })}
      sub=""
      useNotes={hookOf(notes)}
      write={write}
      back={back}
      words={words}
      useStore={hookOf(draft)}
      actions={{ type: (text) => draft.set({ draft: text }), sent: () => draft.set({ draft: "" }) }}
      t={domain("pol-shell")}
    />
  ));
}

/** The page for an address that leads nowhere, at `info`, with the wait as `wait` says. */
export function drawMissing(info: PanelInfo, wait: ReturnType<typeof cell<AppWait>> | AppWait): Drawn {
  return mount((went, back, factories) => (
    <MissingPage
      {...standardKit({
        usePanelInfo: hookOf(info),
        go: (path: string) => void went.push(path),
        renderFactorySlot: (name, props, options) => {
          factories.push([name, props]);
          return options?.fallback ?? null;
        },
      })}
      sub=""
      useAppWait={hookOf(wait)}
      back={back}
      words={words}
      t={domain("pol-shell")}
    />
  ));
}
