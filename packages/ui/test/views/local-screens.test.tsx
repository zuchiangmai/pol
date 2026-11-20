// @vitest-environment happy-dom
//
// 在地传输's screens as V0.2's view draws them, under the made-up data in
// market/local/test/screens/data.ts: the HTML of each is kept in that folder
// in the form html.ts says (SCREENS=write writes it), so that the view
// rewritten after DeepSeek Harness can be held to the same HTML. The sheet to
// write a text is kept as the HTML handed to V0.2's sheet.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LocalApi, LocalEntry, LocalOpen, LocalSession } from "@pol/app-kit/views/local";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import * as data from "../../../../market/local/test/screens/data.ts";
import { kept } from "../../../../market/local/test/screens/html.ts";
import { standInOs } from "../../src/testing.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { views } = await import("../../src/views/local/index.ts");

const DIR = join(import.meta.dirname, "../../../../market/local/test/screens");

afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, "geolocation");
  document.body.replaceChildren();
});

/** V0.2's framing of one thing handed over: the length of a JSON head, the head, then the bytes. */
function packed(head: object, body: Uint8Array): Uint8Array {
  const h = new TextEncoder().encode(JSON.stringify(head));
  const out = new Uint8Array(4 + h.length + body.length);
  new DataView(out.buffer).setUint32(0, h.length);
  out.set(h, 4);
  out.set(body, 4 + h.length);
  return out;
}

/** Where the device is, as a test gives it: somewhere (data.SPOT), waiting for ever, or no way to know. */
type Place = "here" | "waiting" | "none";

function locate(place: Place): void {
  if (place === "none") return;
  const geolocation = {
    watchPosition: (found: (p: { coords: { latitude: number; longitude: number } }) => void) => {
      if (place === "here") found({ coords: data.SPOT });
      return 1;
    },
    clearWatch: () => {},
  };
  Object.defineProperty(navigator, "geolocation", { value: geolocation, configurable: true });
}

interface Shape {
  /** No identity on this device. */
  readonly guest?: boolean;
  /** What this device kept. */
  readonly history?: readonly LocalEntry[];
  /** How 同网 answers: no 同网, never, or a session. */
  readonly near?: "none" | "never" | "open";
}

/** The page as V0.2's view draws it, over `shape`; what the test then does to it, given the parts it needs. */
async function screen(
  shape: Shape,
  then?: (page: { box: HTMLElement; how: LocalOpen; sheets: string[]; mounts: ((box: HTMLElement) => void)[] }) => Promise<void>,
): Promise<string> {
  const history = [...(shape.history ?? [])];
  const listeners = new Set<() => void>();
  let made = history.length;
  let how: LocalOpen | undefined;
  const session: LocalSession = {
    place: async () => {},
    // 鲍勃's device takes what it is given at once; Cat's never says.
    send: (endpoint) => (endpoint === data.BOB_AT ? Promise.resolve("direct") : new Promise(() => {})),
    close: () => {},
  };
  const api: LocalApi = {
    history: () => history,
    note: async (given) => {
      made += 1;
      const entry: LocalEntry = { ...given, id: `e${made}`, at: data.AT + made * 1000 };
      history.unshift(entry);
      for (const listener of listeners) listener();
      return entry;
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    open: async (given) => {
      how = given;
      if (shape.near === "none") throw new Error("a nearby transport is not given to apps yet");
      if (shape.near === "never") return new Promise<LocalSession>(() => {});
      return session;
    },
  };
  const sheets: string[] = [];
  const mounts: ((box: HTMLElement) => void)[] = [];
  const os = standInOs({
    me: () => ({ id: shape.guest ? "" : data.ME, name: "" }),
    title: () => "在地传输",
    name: data.nameOf,
    sheet: (html, mount) => {
      sheets.push(html);
      mounts.push((box) => void mount?.(box, () => {}));
      return () => {};
    },
  });
  const View = (await views.local?.load()) as NonNullable<Awaited<ReturnType<NonNullable<typeof views.local>["load"]>>>;
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () => root.render(<View os={os} api={api as never} sub="" renderSlot={() => null} />));
  await act(async () => {});
  if (then && how) await then({ box, how, sheets, mounts });
  // The element V0.2's code drew into is the view's own box, inside the one the test gave.
  const html = kept(box.firstElementChild as Element);
  act(() => root.unmount());
  return html;
}

const typeCode = async (box: HTMLElement, code: string): Promise<void> => {
  const input = box.querySelector("[data-code]") as HTMLInputElement;
  input.value = code;
  await act(async () => void input.dispatchEvent(new Event("input")));
};

const peers = (how: LocalOpen, list: readonly (typeof data.PEERS)[number][] = data.PEERS): Promise<void> =>
  act(async () => how.onPeers(list.map((p) => ({ ...p }))));

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  // No identity on this device: the two ways in.
  guest: () => screen({ guest: true, history: data.HISTORY }),
  // The device has no 同网.
  none: () => screen({ near: "none" }),
  // 同网 is being opened; what came in before is listed.
  opening: () => screen({ near: "never", history: data.HISTORY }),
  // Open, nobody else on the network, nothing kept.
  alone: () => screen({ near: "open" }),
  // Two people nearby; a picture comes in; a text has gone to 鲍勃 and a file is on its way to Cat.
  people: () =>
    screen({ near: "open", history: data.HISTORY }, async ({ box, how, sheets, mounts }) => {
      await peers(how);
      vi.spyOn(URL, "createObjectURL").mockReturnValue(data.PICTURE_URL);
      const picture = packed({ kind: "file", name: data.PICTURE.file, type: data.PICTURE.type }, new Uint8Array(data.PICTURE.bytes));
      await act(async () => how.onGot({ who: data.PICTURE.who, name: data.PICTURE.name, data: picture, via: data.PICTURE.via }));
      await act(async () => (box.querySelector(`[data-text="${data.BOB_AT}"]`) as HTMLElement).click());
      // The sheet as V0.2's shell would hold it: its HTML in a box, given to the view's mount.
      const sheet = document.createElement("div");
      document.body.append(sheet);
      sheet.innerHTML = sheets.at(-1) ?? "";
      mounts.at(-1)?.(sheet);
      (sheet.querySelector("textarea") as HTMLTextAreaElement).value = "收到了";
      await act(async () => (sheet.querySelector("[data-yes]") as HTMLElement).click());
      sheet.remove();
      await act(async () => (box.querySelector(`[data-file="${data.CAT_AT}"]`) as HTMLElement).click());
      const pick = box.querySelector("[data-pick]") as HTMLInputElement;
      Object.defineProperty(pick, "files", { value: [new File([new Uint8Array([1, 2, 3])], "b.bin")], configurable: true });
      await act(async () => void pick.dispatchEvent(new Event("change")));
    }),
  // A code typed, the device's place still being found: nobody with that code yet.
  "code-waiting": () =>
    screen({ near: "open" }, async ({ box }) => {
      locate("waiting");
      await typeCode(box, "1234");
    }),
  // A code typed and the device's place known: 鲍勃 typed it too.
  "code-near": () =>
    screen({ near: "open" }, async ({ box, how }) => {
      locate("here");
      await typeCode(box, "1234");
      await peers(how, [data.PEERS[0]]);
    }),
  // A code typed on a device that cannot say where it is.
  "code-nowhere": () =>
    screen({ near: "open" }, async ({ box }) => {
      locate("none");
      await typeCode(box, "1234");
    }),
  // The sheet to write a text to 鲍勃, as handed to V0.2's sheet.
  "text-sheet": async () => {
    let html = "";
    await screen({ near: "open" }, async ({ box, how, sheets }) => {
      await peers(how);
      await act(async () => (box.querySelector(`[data-text="${data.BOB_AT}"]`) as HTMLElement).click());
      html = sheets.at(-1) ?? "";
    });
    const sheet = document.createElement("div");
    sheet.innerHTML = html;
    return kept(sheet);
  },
};

for (const [name, draw] of Object.entries(SCREENS)) {
  test(`在地传输's screen ${name}`, async () => {
    const html = await draw();
    const file = join(DIR, `${name}.html`);
    if (process.env.SCREENS === "write") writeFileSync(file, html);
    expect(html).toBe(readFileSync(file, "utf8"));
  });
}
