// @vitest-environment happy-dom
//
// Each screen of `@pol-market/podcast` drawn from the same fake studio, compared
// word for word with the HTML kept in `screens/` (KEEP_SCREENS=1 rewrites them).

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cell, type Source } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import type { CityNow } from "@pol/ui";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { SNAPSHOT } from "./fixture.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { PodcastPage } = await import("../src/client/page.tsx");
const { podcastStore } = await import("../src/client/store.ts");

const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;

afterEach(() => document.body.replaceChildren());

function page(sub: string, city?: Source<CityNow>): ReactNode {
  const store = podcastStore().create();
  const kit = standardKit({
    useApps: hookOf([{ id: "pod", name: "podcast", title: "播客", publisher: "pol", enabled: true }]),
    ...(city ? { useCity: hookOf(city) } : {}),
  });
  const none = async (): Promise<void> => {};
  return (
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
      useNoise={hookOf({ model: { state: "ready" as const, share: 1 }, tracks: new Map() })}
      useStore={hookOf(store)}
      actions={store.actions}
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
      setDenoise={none}
      prepareNoise={none}
      exportEpisode={none}
      saveExport={none}
      copyNotes={async () => true}
      uploadImage={async () => ({ cid: "c", hash: "h", mime: "image/png", size: 1, path: "p" })}
      saveShow={none}
      setKit={none}
      t={domain("podcast")}
    />
  );
}

async function draw(sub: string): Promise<string> {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () => root.render(page(sub)));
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

test("in a closed city the show's details are shown and cannot be changed, the music on this device still can; reopened, the form is back", async () => {
  const open: CityNow = { did: "did:zu:city", name: "测试城", loaded: true, resident: true, roles: [] };
  const city = cell<CityNow>({ ...open, closed: Date.UTC(2026, 10, 20) });
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () => root.render(page("", city)));
  // The home lists the episodes as before.
  expect(box.textContent).toContain("山谷来信");
  const details = [...box.querySelectorAll("button")].find((b) => b.textContent === "节目资料") as HTMLButtonElement;
  await act(async () => details.click());
  const sheet = document.body.querySelector('[role="dialog"]') as HTMLElement;
  expect(sheet.textContent).toContain("这座城已关闭，不能再修改节目资料。");
  expect(sheet.textContent).toContain("山谷来信");
  expect(sheet.textContent).toContain("阿泽");
  expect(sheet.querySelector("input[type=text], textarea, select")).toBeNull();
  expect([...sheet.querySelectorAll("button")].map((b) => b.textContent)).not.toContain("保存");
  expect([...sheet.querySelectorAll("button")].map((b) => b.textContent)).not.toContain("选择图片");
  // The music for every episode is kept on this device: it stays.
  expect(sheet.textContent).toContain("片头音乐");
  expect([...sheet.querySelectorAll("button")].some((b) => b.textContent === "选择音频" || b.textContent === "换一段")).toBe(true);

  // Opened again: the same sheet, not drawn anew, has the form again.
  act(() => city.set(open));
  const again = document.body.querySelector('[role="dialog"]') as HTMLElement;
  expect(again.textContent).not.toContain("这座城已关闭");
  expect(again.querySelector("textarea")).not.toBeNull();
  expect([...again.querySelectorAll("button")].map((b) => b.textContent)).toContain("保存");
  act(() => root.unmount());
});
