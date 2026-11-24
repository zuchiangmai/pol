// @vitest-environment happy-dom
//
// 出品's page draws each screen as kept in screens/, under the made-up data in
// screens/data.ts given as sources: a change to how a screen looks shows
// here, and its kept HTML is changed with it, on purpose. The screen and the
// form are set through the page's store, as the person's presses set them.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { manifestOf } from "@pol/device";
import { hookOf, standardKit } from "@pol/ui/testing";
import { domain } from "@pol/locale/words";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Code, Push, PushApp } from "../src/model.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { PushPage } = await import("../src/client/page.tsx");
const { BLANK, pushStore } = await import("../src/client/draft.ts");
const { draftOf } = await import("../src/client/form.tsx");
const { DOMAINS } = await import("../src/client/face.ts");
const { describe: said } = await import("@pol/locale/perm");

const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(data.NOW);
});
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

const apps: readonly PushApp[] = data.APPS.map((a) => ({ ...a, pending: false }));

function push(over: Partial<Push> = {}): Push {
  return {
    city: data.CITY,
    label: "本城",
    loaded: true,
    resident: true,
    myName: data.MY_NAME,
    apps,
    services: ["llm"],
    error: undefined,
    ...over,
  };
}

const code = (file: string, text: string): Code => {
  let manifest: Code["manifest"];
  try {
    manifest = manifestOf(text);
  } catch {
    manifest = undefined;
  }
  return { file, size: text.length, text, manifest };
};

type Store = ReturnType<ReturnType<typeof pushStore>["create"]>;

async function screen(state: Push, then?: (store: Store) => void): Promise<string> {
  const store = pushStore().create();
  then?.(store);
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const words = Object.fromEntries(DOMAINS.map((d) => [d, domain(d)]));
  await act(async () =>
    root.render(
      <PushPage
        {...standardKit({ useMe: hookOf({ did: data.ME }) })}
        sub=""
        usePush={hookOf(state)}
        useStore={hookOf(store)}
        actions={store.actions}
        words={words as never}
        describe={said}
        host={data.HOST}
        readFile={async () => code("a.js", data.MINUTES)}
        publish={async () => data.MINUTES_APP.id}
        release={async () => {}}
        withdraw={async () => {}}
        t={domain("pol-push")}
      />,
    ),
  );
  const html = lines(box.innerHTML);
  act(() => root.unmount());
  return html;
}

const minutes = apps[0] as PushApp;

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  "no-city": () => screen(push({ city: "" })),
  reading: () => screen(push({ loaded: false, resident: false, apps: [] })),
  visitor: () => screen(push({ resident: false, apps: [] })),
  "list-empty": () => screen(push({ apps: [] })),
  list: () => screen(push()),
  "read-failed": () => screen(push({ resident: false, apps: [], error: "the city's records could not be read" })),
  "new-empty": () => screen(push(), (s) => s.actions.start({ kind: "new" }, BLANK)),
  "new-file": () =>
    screen(push(), (s) => {
      s.actions.start({ kind: "new" }, BLANK);
      s.actions.write({
        code: code("minutes2-1.0.0.js", data.MINUTES),
        name: "minutes2",
        version: "1.0.0",
        title: "会议纪要",
        summary: "录音转写",
      });
    }),
  "new-not-an-app": () =>
    screen(push(), (s) => {
      s.actions.start({ kind: "new" }, BLANK);
      s.actions.write({ code: code("notes.zip", "PK\u0003\u0004 not a bundle") });
    }),
  "new-name-taken": () =>
    screen(push(), (s) => {
      s.actions.start({ kind: "new" }, BLANK);
      s.actions.write({
        code: code("minutes-2.0.0.js", data.MINUTES),
        name: "minutes",
        version: "2.0.0",
        title: "会议纪要",
        summary: "录".repeat(41),
      });
    }),
  "new-refused": () =>
    screen(push(), (s) => {
      s.actions.start({ kind: "new" }, BLANK);
      s.actions.write({ code: code("settings-1.0.0.js", data.MINUTES), name: "settings", version: "1.0.0", title: "设置" });
      s.actions.fail("settings is an address of the page's own");
    }),
  app: () => screen(push(), (s) => s.actions.open({ kind: "app", id: minutes.id })),
  "app-withdrawn": () => screen(push(), (s) => s.actions.open({ kind: "app", id: data.TAPE_APP.id })),
  "app-taken-down": () => screen(push(), (s) => s.actions.open({ kind: "app", id: data.QUIZ_APP.id })),
  edit: () => screen(push(), (s) => s.actions.start({ kind: "edit", id: minutes.id }, draftOf(minutes, false))),
  "new-version": () =>
    screen(push(), (s) => {
      s.actions.start({ kind: "edit", id: minutes.id }, draftOf(minutes, true, code("minutes-1.3.0.js", data.MINUTES_NEXT)));
      s.actions.write({ notes: "纪要可配图" });
    }),
  "app-unsent": () => screen(push({ apps: [{ ...minutes, pending: true }] }), (s) => s.actions.open({ kind: "app", id: minutes.id })),
};

for (const [name, draw] of Object.entries(SCREENS)) {
  test(`the screen ${name} is drawn as kept`, async () => {
    const kept = join(import.meta.dirname, "screens", `${name}.html`);
    const drawn = await draw();
    if (process.env.KEEP_SCREENS) {
      const { writeFileSync } = await import("node:fs");
      writeFileSync(kept, drawn);
    }
    expect(drawn).toBe(readFileSync(kept, "utf8"));
  });
}
