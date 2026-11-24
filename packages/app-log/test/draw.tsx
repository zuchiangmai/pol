// 日志's page as its registration would draw it, for the page's tests: the
// made-up data of screens/data.ts given as sources, the store's state in a
// cell, and actions that say what they were asked. A test file that uses it
// pins the time zone (UTC) and the source words (zh-Hans) first.

import { cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { PAGE } from "../src/client/face.ts";
import { kindOf } from "../src/client/kinds.ts";
import { LogPage } from "../src/client/page.tsx";
import type { LogBook, LogImport, LogRecord } from "../src/model.ts";
import * as data from "./screens/data.ts";

/** The book the model would read from these records. */
export function bookOf(records: readonly LogRecord[]): LogBook {
  return {
    records,
    byId: new Map(records.map((r) => [r.id, r])),
    stats: records.length ? data.STATS : { authors: 0, mine: 0, pending: 0, refused: 0 },
    signers: records.length ? data.SIGNERS : {},
  };
}

export const settle = async (): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => setTimeout(resolve, 10));
  });
};

export interface Options {
  /** The page is in a frame: an export is handed back to be shown. */
  readonly framed?: boolean;
  /** What reading a file finds, or why it cannot be read. */
  readonly imported?: LogImport | Error;
  /** Whether the browser copies. */
  readonly copies?: boolean;
}

/** The page over `records` at `sub`; the actions are made-up, and say what they were asked. */
export async function draw(
  records: readonly LogRecord[],
  sub = "",
  { framed = false, imported = data.IMPORTED, copies = true }: Options = {},
) {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const asked: string[] = [];
  const said: [string, boolean | undefined][] = [];
  const t = domain("log");
  const ui = cell({ type: "", limit: PAGE });
  const book = cell(bookOf(records));
  const scrolled = { list: 0, frame: 0 };
  const imports = async (text: string): Promise<LogImport> => {
    asked.push(`import ${text}`);
    if (imported instanceof Error) throw imported;
    return imported;
  };
  await act(async () =>
    root.render(
      <LogPage
        {...standardKit({
          useName: ((did: string, pick?: (name: string) => unknown) => (pick ? pick(data.nameOf(did)) : data.nameOf(did))) as never,
          toast: (text, bad) => void said.push([text, bad]),
        })}
        sub={sub}
        useBook={hookOf(book)}
        useStore={hookOf(ui)}
        actions={{
          pick: (type) => ui.set({ type, limit: PAGE }),
          drop: () => ui.set({ ...ui.getSnapshot(), type: "" }),
          more: () => ui.set({ ...ui.getSnapshot(), limit: ui.getSnapshot().limit + PAGE }),
        }}
        kindOf={kindOf}
        scrolled={scrolled}
        json={async (id) => {
          asked.push(`json ${id.slice(-8)}`);
          return data.jsonOf(id);
        }}
        check={async () => {
          asked.push("check");
          return data.CHECKED;
        }}
        give={async () => {
          asked.push("give");
          throw new Error("暂不支持当面传递，请使用导出和导入。");
        }}
        take={async () => {
          asked.push("take");
          throw new Error("暂不支持当面传递，请使用导出和导入。");
        }}
        importText={imports}
        importFile={async (file) => imports(await file.text())}
        exportFile={async (kind, name) => {
          asked.push(`export ${kind} ${name}`);
          return framed ? { name, text: data.FILE } : undefined;
        }}
        copy={async (text) => {
          asked.push(`copy ${text.length}`);
          return copies;
        }}
        t={(s, v) => t(s, v)}
      />,
    ),
  );
  await settle();
  return { box, asked, said, book, ui, root, scrolled };
}

/** The page's HTML, a tag to a line. */
export const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;

/** The text of a sheet: the words and the buttons, in order. */
export const textOf = (html: string): string => {
  const box = document.createElement("div");
  box.innerHTML = html;
  return (box.textContent ?? "").replace(/\s+/g, "");
};

/** The sheet open over the page. */
export const sheet = (): HTMLElement => document.querySelector(".ui-sheet") as HTMLElement;

export const click = async (el: Element | null | undefined): Promise<void> => {
  await act(async () => (el as HTMLElement).click());
  await settle();
};

/** Types `text` into a text box, as a person would. */
export const type = async (area: HTMLTextAreaElement, text: string): Promise<void> => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(area, text);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
