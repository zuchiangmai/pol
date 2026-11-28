// @vitest-environment happy-dom
//
// 在地传输's page draws each screen as kept in screens/, under the made-up
// data in screens/data.ts: the page given the model's history and the
// interface plugin's hold on 同网 (client/nearby.ts) over a made-up channel,
// driven as a person would. A change to how a screen looks shows here, and its
// kept HTML is changed with it, on purpose. The sheet to write a text is the
// parts library's Sheet (its frame, its title): of it, the words and the
// buttons are held to what is kept.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { LocalEntry, LocalModel, LocalOpen, LocalSession } from "../src/model.ts";
import * as data from "./screens/data.ts";
import { kept, textOf } from "./screens/html.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { LocalPage } = await import("../src/client/page.tsx");
const { nearbyOf } = await import("../src/client/nearby.ts");
const { pack } = await import("../src/client/frame.ts");

const keptAs = (name: string): string => readFileSync(join(import.meta.dirname, "screens", `${name}.html`), "utf8");

afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, "geolocation");
  document.body.replaceChildren();
});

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

/** The model as 在地传输 hands it over, over `shape`, kept in memory; `how` is what the page asked of 同网. */
function modelOf(shape: Shape): { readonly model: LocalModel; readonly how: () => LocalOpen | undefined } {
  const history = cell<readonly LocalEntry[]>(shape.history ?? []);
  let made = history.getSnapshot().length;
  let how: LocalOpen | undefined;
  const session: LocalSession = {
    place: async () => {},
    // 鲍勃's device takes what it is given at once; Cat's never says.
    send: (endpoint) => (endpoint === data.BOB_AT ? Promise.resolve("direct") : new Promise(() => {})),
    close: () => {},
  };
  const model: LocalModel = {
    sources: { history },
    note: async (given) => {
      made += 1;
      const entry: LocalEntry = { ...given, id: `e${made}`, at: data.AT + made * 1000 };
      history.set([entry, ...history.getSnapshot()]);
      return entry;
    },
    open: async (given) => {
      how = given;
      if (shape.near === "none") throw new Error("a nearby transport is not given to apps yet");
      if (shape.near === "never") return new Promise<LocalSession>(() => {});
      return session;
    },
  };
  return { model, how: () => how };
}

/** The page over `shape`, as its registration draws it; what the test then does to it, given the parts it needs. */
async function screen(shape: Shape, then?: (page: { box: HTMLElement; how: LocalOpen }) => Promise<void>): Promise<string> {
  const { model, how } = modelOf(shape);
  const hold = nearbyOf(model, () => (shape.guest ? undefined : data.ME));
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const kit = standardKit({
    useMe: hookOf({ did: shape.guest ? undefined : data.ME }),
    useApps: hookOf([{ id: "l", name: "local", title: "在地传输", publisher: "pol", enabled: true }]),
    useName: ((did: string) => data.NAMES[did] ?? data.short(did)) as ReturnType<typeof standardKit>["useName"],
  });
  await act(async () =>
    root.render(
      <LocalPage
        {...kit}
        sub=""
        useHistory={hookOf(model.sources.history)}
        useNearby={hookOf(hold.source)}
        setCode={hold.setCode}
        sendFile={hold.sendFile}
        sendText={hold.sendText}
        save={hold.save}
        copy={hold.copy}
        t={domain("local")}
      />,
    ),
  );
  await act(async () => {});
  const asked = how();
  if (then && asked) await then({ box, how: asked });
  const html = kept(box);
  act(() => root.unmount());
  hold.dispose();
  return html;
}

const typeCode = async (box: HTMLElement, code: string): Promise<void> => {
  const input = box.querySelector("[data-code]") as HTMLInputElement;
  input.value = code;
  await act(async () => void input.dispatchEvent(new Event("input", { bubbles: true })));
};

const peers = (how: LocalOpen, list: readonly (typeof data.PEERS)[number][] = data.PEERS): Promise<void> =>
  act(async () => how.onPeers(list.map((p) => ({ ...p }))));

/** The sheet open on the page. */
const sheetOf = (): HTMLElement => document.querySelector(".ui-sheet") as HTMLElement;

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
    screen({ near: "open", history: data.HISTORY }, async ({ box, how }) => {
      await peers(how);
      vi.spyOn(URL, "createObjectURL").mockReturnValue(data.PICTURE_URL);
      vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
      const picture = pack({ kind: "file", name: data.PICTURE.file, type: data.PICTURE.type }, new Uint8Array(data.PICTURE.bytes));
      await act(async () => how.onGot({ who: data.PICTURE.who, name: data.PICTURE.name, data: picture, via: data.PICTURE.via }));
      await act(async () => (box.querySelector(`[data-text="${data.BOB_AT}"]`) as HTMLElement).click());
      const area = sheetOf().querySelector("textarea") as HTMLTextAreaElement;
      const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      await act(async () => {
        setValue?.call(area, "收到了");
        area.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => (sheetOf().querySelector("[data-yes]") as HTMLElement).click());
      expect(sheetOf()).toBeNull();
      await act(async () => (box.querySelector(`[data-file="${data.CAT_AT}"]`) as HTMLElement).click());
      const pick = box.querySelector("[data-pick]") as HTMLInputElement;
      Object.defineProperty(pick, "files", { value: [new File([new Uint8Array([1, 2, 3])], "b.bin")], configurable: true });
      await act(async () => void pick.dispatchEvent(new Event("change", { bubbles: true })));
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
};

for (const [name, draw] of Object.entries(SCREENS)) {
  test(`在地传输's screen ${name} is as kept`, async () => {
    const out = await draw();
    if (process.env.POL_SCREENS === "write") writeFileSync(join(import.meta.dirname, "screens", `${name}.html`), out);
    expect(out).toBe(keptAs(name));
  });
}

test("文字 opens a sheet to write to the person, with the words and buttons kept", async () => {
  await screen({ near: "open" }, async ({ box, how }) => {
    await peers(how);
    await act(async () => (box.querySelector(`[data-text="${data.BOB_AT}"]`) as HTMLElement).click());
    const sheet = sheetOf();
    expect(sheet.querySelector(".ui-sheet-title")?.textContent).toBe("向 鲍勃 发送文字");
    const area = sheet.querySelector("textarea") as HTMLTextAreaElement;
    expect([area.className, area.getAttribute("rows"), area.getAttribute("spellcheck"), area.getAttribute("aria-label")]).toEqual([
      "ui-field-box",
      "6",
      "false",
      "文字",
    ]);
    expect([...sheet.querySelectorAll(".ld-sheet-acts button")].map((b) => [b.getAttribute("data-variant"), b.textContent])).toEqual([
      ["primary", "发送"],
      ["ghost", "取消"],
    ]);
    expect(textOf(sheet)).toBe(textOf(Object.assign(document.createElement("div"), { innerHTML: keptAs("text-sheet") })));
    await act(async () => (sheet.querySelector("[data-close]") as HTMLElement).click());
    expect(sheetOf()).toBeNull();
  });
});
