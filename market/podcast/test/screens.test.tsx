// @vitest-environment happy-dom
//
// Each screen of `@pol-market/podcast` drawn from the same fake studio, compared
// word for word with the HTML kept in `screens/` (KEEP_SCREENS=1 rewrites them).

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { SNAPSHOT } from "./fixture.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { PodcastPage } = await import("../src/client/page.tsx");

const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;

afterEach(() => document.body.replaceChildren());

async function draw(sub: string): Promise<string> {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const kit = standardKit({ useApps: hookOf([{ id: "pod", name: "podcast", title: "播客", publisher: "pol", enabled: true }]) });
  const none = async (): Promise<void> => {};
  await act(async () =>
    root.render(
      <PodcastPage
        {...kit}
        sub={sub}
        renderSlot={(_name, _owner, opts) => opts?.fallback ?? null}
        useStudio={hookOf(SNAPSHOT)}
        useRecorder={hookOf({ active: false, elapsedMs: 0, levelDb: -60, marks: [] })}
        usePlayer={hookOf({ playing: false, positionMs: 280_000, loading: false })}
        useWaves={hookOf(new Map<string, readonly number[]>())}
        useInputs={hookOf([])}
        useWork={hookOf(cell({ kind: "" as const, share: 0 }).getSnapshot())}
        createDraft={async () => "ep-43"}
        setFields={none}
        edit={none}
        undo={none}
        redo={none}
        bin={none}
        unbin={none}
        deleteDraft={none}
        addFiles={none}
        importTapeTake={none}
        addKitMusic={none}
        refreshInputs={none}
        startRecording={none}
        markRecording={() => undefined}
        stopRecording={none}
        play={none}
        pause={() => undefined}
        seek={none}
        preparePlay={none}
        exportEpisode={none}
        saveExport={none}
        copyNotes={async () => true}
        uploadImage={async () => ({ cid: "c", hash: "h", mime: "image/png", size: 1, path: "p" })}
        saveShow={none}
        setKit={none}
        t={domain("podcast")}
      />,
    ),
  );
  const html = lines(box.innerHTML);
  act(() => root.unmount());
  return html;
}

for (const [name, sub] of [
  ["home", ""],
  ["editor", "e/ep-42"],
  ["empty", "e/ep-41"],
  ["bin", "bin"],
] as const) {
  test(`podcast screen ${name} matches its snapshot`, async () => {
    const dir = join(import.meta.dirname, "screens");
    const p = join(dir, `${name}.html`);
    const got = await draw(sub);
    if (process.env.KEEP_SCREENS) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(p, got);
    }
    expect(got).toBe(readFileSync(p, "utf8"));
  });
}
