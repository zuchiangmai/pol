// @vitest-environment happy-dom
//
// 录制's page given made-up sources (the desk, the take under way, the clock)
// and actions that note what they were asked: the red key starts the event
// shown, and the next one once it is pressed; what an action throws is said at
// the foot of the page; while recording, 标重点, 停止, a photo and 重试 reach
// the recorder; in a closed city none of them is there but 停止.

import { cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import type { CityNow } from "@pol/ui";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { TapeProps } from "../src/client/page.tsx";
import type { Rec } from "../src/client/recorder.ts";
import type { TapeDesk, TapeEvent } from "../src/model.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const { TapePage } = await import("../src/client/page.tsx");
const { tapeStore } = await import("../src/client/store.ts");

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
});

const DESK: TapeDesk = {
  me: data.ME,
  city: data.CITY,
  resident: true,
  stt: true,
  events: new Map(data.EVENTS.map((e) => [e.id, e])),
  candidates: [data.OPEN, data.CLOSE],
  takes: [],
};

/** The page over a take that may be under way; what it asked of the recorder, and what it said. */
const HOME: CityNow = { did: data.CITY, name: data.CITY_NAME, loaded: true, resident: true, roles: [] };

async function page(rec: Rec | null, fail = false, city = cell<CityNow>(HOME)) {
  const did: string[] = [];
  const said: string[] = [];
  const now = cell<Rec | null>(rec);
  const store = tapeStore().create();
  const props = {
    ...standardKit({ toast: (text: string, bad?: boolean) => void said.push(bad ? `! ${text}` : text), useCity: hookOf(city) }),
    sub: "",
    useDesk: hookOf(DESK),
    useRec: hookOf(now),
    useClock: hookOf(data.NOW),
    useOnline: hookOf(true),
    useStore: hookOf(store),
    actions: store.actions,
    start: async (e: TapeEvent) => {
      did.push(`start ${e.id}`);
      if (fail) throw new Error("此浏览器不支持录音");
    },
    stop: async () => void did.push("stop"),
    mark: async () => void did.push("mark"),
    photo: async (file: File) => void did.push(`photo ${file.name}`),
    retry: () => void did.push("retry"),
    t: domain("tape"),
  } as unknown as TapeProps;
  const box = document.createElement("div");
  document.body.append(box);
  const made = createRoot(box);
  root = made;
  await act(async () => made.render(<TapePage {...props} />));
  return { box, did, said, now };
}

const press = async (box: HTMLElement, selector: string): Promise<void> => {
  const found = box.querySelector<HTMLElement>(selector);
  if (!found) throw new Error(`nothing to press: ${selector}`);
  await act(async () => found.click());
};

test("the red key starts the event shown, the next one once it is pressed; what it throws is said", async () => {
  const { box, did, said } = await page(null, true);
  await press(box, ".tp-rec");
  expect(did).toEqual([`start ${data.OPEN.id}`]);
  expect(said).toEqual(["! 此浏览器不支持录音"]);

  await press(box, ".tp-ev");
  expect(box.querySelector(".tp-ev-t b")?.textContent).toBe("闭幕");
  await press(box, ".tp-rec");
  expect(did).toEqual([`start ${data.OPEN.id}`, `start ${data.CLOSE.id}`]);
  // Pressed again, the first comes round.
  await press(box, ".tp-ev");
  expect(box.querySelector(".tp-ev-t b")?.textContent).toBe("开幕夜");
});

test("while recording, 标重点, 停止, a photo and 重试 reach the recorder; when it is done, the page is the recorder's again", async () => {
  const { box, did, now } = await page({ ...data.REC, stt: "failed", why: "转写服务出错" });
  await press(box, '.tp-round[aria-label="标记重点"]');
  await press(box, ".tp-why-b");
  const input = box.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error("no file input");
  Object.defineProperty(input, "files", { configurable: true, value: [new File(["x"], "现场.jpg", { type: "image/jpeg" })] });
  await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
  await press(box, ".tp-rec.stop");
  expect(did).toEqual(["mark", "retry", "photo 现场.jpg", "stop"]);

  await act(async () => now.set(null));
  expect(box.querySelector(".tp-home")).not.toBeNull();
});

test("in a closed city the takes and the event stay and there is no red key, one line says why; reopened, the key is back", async () => {
  const city = cell<CityNow>({ ...HOME, closed: data.NOW });
  const { box } = await page(null, false, city);
  expect(box.querySelector(".tp-rec")).toBeNull();
  expect(box.querySelector(".tp-to")).toBeNull();
  expect(box.querySelector(".tp-main .tp-quiet")?.textContent).toBe("这座城已关闭，不能再录制。");
  expect(box.querySelector(".tp-ev-t b")?.textContent).toBe("开幕夜");
  await act(async () => city.set(HOME));
  expect(box.querySelector(".tp-rec")).not.toBeNull();
  expect(box.querySelector(".tp-quiet")).toBeNull();
});

test("a take under way when the city closes keeps only 停止, and says why", async () => {
  const city = cell<CityNow>(HOME);
  const { box, did } = await page({ ...data.REC, stt: "failed", why: "转写服务出错" }, false, city);
  await act(async () => city.set({ ...HOME, closed: data.NOW }));
  expect(box.querySelector('.tp-round[aria-label="标记重点"]')).toBeNull();
  expect(box.querySelector('.tp-round[aria-label="拍照"]')).toBeNull();
  expect(box.querySelector(".tp-why-b")).toBeNull();
  expect(box.querySelector(".tp-why")?.textContent).toBe("这座城已关闭，不能再录制。");
  expect(box.querySelector(".tp-clock")).not.toBeNull();
  await press(box, ".tp-rec.stop");
  expect(did).toEqual(["stop"]);
});
