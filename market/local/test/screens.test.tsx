// @vitest-environment happy-dom

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cell, type Source } from "@pol/app-kit";
import { appWords } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { createLocalFace } from "../src/client/bridge.ts";
import { localCommands } from "../src/commands.ts";
import { type Head, pack, unpack } from "../src/frame.ts";
import type { LocalEntry, LocalModel, LocalNearbyState, LocalPeer, LocalSpot } from "../src/model.ts";

interface LocalArrival {
  readonly who: string;
  readonly name: string;
  readonly data: Uint8Array;
  readonly via: string;
}

interface LocalOpen {
  readonly topic: string;
  onPeers(peers: readonly LocalPeer[]): void;
  onGot(got: LocalArrival): void;
}

interface LocalSession {
  place(where: { readonly code: string; readonly cell: string }): Promise<void>;
  send(endpoint: string, data: Uint8Array): Promise<string>;
  close(): void;
}

import * as data from "./screens/data.ts";
import { kept, textOf } from "./screens/html.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { LocalPage } = await import("../src/client/page.tsx");

const keptAs = (name: string): string => readFileSync(join(import.meta.dirname, "screens", `${name}.html`), "utf8");

afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, "geolocation");
  document.body.replaceChildren();
});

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
  readonly guest?: boolean;
  readonly history?: readonly LocalEntry[];
  readonly near?: "none" | "never" | "open";
}

function modelOf(shape: Shape): { readonly model: LocalModel; readonly how: () => LocalOpen | undefined } {
  const history = cell<readonly LocalEntry[]>(shape.history ?? []);
  const now = cell<LocalNearbyState>({ state: "opening", peers: [], busy: {}, code: "", spot: "", receivedIds: [] });
  let made = history.getSnapshot().length;
  let how: LocalOpen | undefined;
  let session: LocalSession | undefined;
  let where = "";
  const bodies = new Map<string, Uint8Array>();

  const change = (part: Partial<LocalNearbyState>): void => {
    now.set({ ...now.getSnapshot(), ...part });
  };

  const note = async (given: Omit<LocalEntry, "id" | "at">): Promise<LocalEntry> => {
    made += 1;
    const entry: LocalEntry = { ...given, id: `e${made}`, at: data.AT + made * 1000 };
    history.set([entry, ...history.getSnapshot()]);
    return entry;
  };

  const fakeSession: LocalSession = {
    place: async () => {},
    send: (endpoint) => (endpoint === data.BOB_AT ? Promise.resolve("direct") : new Promise(() => {})),
    close: () => {},
  };

  const openRaw = async (given: LocalOpen): Promise<LocalSession> => {
    how = given;
    if (shape.near === "none") throw new Error("a nearby transport is not given to apps yet");
    if (shape.near === "never") return new Promise<LocalSession>(() => {});
    return fakeSession;
  };

  const takeArrival = (got: LocalArrival): void => {
    const { head, body } = unpack(got.data);
    const type = String(head.type || "");
    void note({
      dir: "in",
      who: got.who,
      name: got.name,
      via: got.via,
      kind: head.kind,
      file: String(head.name || "").slice(0, 200),
      type,
      size: body.length,
      text: head.kind === "text" ? new TextDecoder().decode(body) : "",
    }).then((keptItem) => {
      bodies.set(keptItem.id, body);
      change({ receivedIds: [...now.getSnapshot().receivedIds, keptItem.id] });
    });
  };

  let watchers = 0;
  const nearby: Source<LocalNearbyState> = {
    getSnapshot: now.getSnapshot,
    subscribe(listener) {
      const off = now.subscribe(listener);
      watchers += 1;
      if (watchers === 1 && !shape.guest) {
        void openRaw({
          topic: "local",
          onPeers: (list) => change({ peers: list }),
          onGot: takeArrival,
        }).then(
          (opened) => {
            session = opened;
            change({ state: "open" });
          },
          () => change({ state: "none" }),
        );
      }
      return () => {
        off();
        watchers -= 1;
        if (watchers === 0) {
          session?.close();
          session = undefined;
          bodies.clear();
        }
      };
    },
  };

  const commands = localCommands({
    available: () => shape.near !== "none",
    readNearby: () => now.getSnapshot(),
    readHistory: async () => history.getSnapshot(),
    bodyOf: (id) => bodies.get(id),
    async openSession() {
      session = await openRaw({ topic: "local", onPeers: (list) => change({ peers: list }), onGot: takeArrival });
      change({ state: "open" });
      const snap = now.getSnapshot();
      return { state: snap.state, code: snap.code, cell: where, peers: snap.peers };
    },
    closeSession() {
      session?.close();
      session = undefined;
    },
    async setPlace(input) {
      const prev = now.getSnapshot();
      const nextCode = input.code !== undefined ? input.code : prev.code;
      where = nextCode ? (input.cell ?? where) : "";
      const nextSpot: LocalSpot = nextCode === "" ? "" : input.spot !== undefined ? input.spot : prev.spot;
      change({ code: nextCode, spot: nextSpot });
      await session?.place({ code: nextCode, cell: where });
      return { code: nextCode, cell: where, spot: nextSpot };
    },
    async sendFramed(req) {
      const active = session;
      if (!active) throw Object.assign(new Error("closed"), { code: "closed" });
      const head: Head = req.kind === "file" ? { kind: "file", name: req.name ?? "file", type: req.mime ?? "" } : { kind: "text" };
      change({ busy: { ...now.getSnapshot().busy, [req.endpoint]: "sending" } });
      const peer = now.getSnapshot().peers.find((p) => p.endpoint === req.endpoint);
      const via = await active.send(req.endpoint, pack(head, req.data));
      change({ busy: { ...now.getSnapshot().busy, [req.endpoint]: via } });
      if (peer) {
        const isFile = req.kind === "file";
        await note({
          dir: "out",
          who: peer.who,
          name: peer.name,
          via,
          kind: req.kind,
          file: isFile ? String(req.name ?? "") : "",
          type: isFile ? String(req.mime ?? "") : "",
          size: req.data.byteLength,
          text: isFile ? "" : new TextDecoder().decode(req.data),
        });
      }
      return { via, kind: req.kind, size: req.data.byteLength, endpoint: req.endpoint };
    },
  });

  return {
    model: { sources: { history, nearby }, commands },
    how: () => how,
  };
}

async function screen(shape: Shape, then?: (page: { box: HTMLElement; how: LocalOpen }) => Promise<void>): Promise<string> {
  const { model, how } = modelOf(shape);
  const { face, dispose } = createLocalFace(model);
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
        useHistory={hookOf(face.hooks.history)}
        useNearby={hookOf(face.hooks.nearby)}
        setCode={face.setCode}
        sendFile={face.sendFile}
        sendText={face.sendText}
        save={face.save}
        copy={face.copy}
        t={appWords("local")}
      />,
    ),
  );
  await act(async () => {});
  const asked = how();
  if (then && asked) await then({ box, how: asked });
  const html = kept(box);
  act(() => root.unmount());
  dispose();
  return html;
}

const typeCode = async (box: HTMLElement, code: string): Promise<void> => {
  const input = box.querySelector("[data-code]") as HTMLInputElement;
  input.value = code;
  await act(async () => void input.dispatchEvent(new Event("input", { bubbles: true })));
};

const peers = (how: LocalOpen, list: readonly (typeof data.PEERS)[number][] = data.PEERS): Promise<void> =>
  act(async () => how.onPeers(list.map((p) => ({ ...p }))));

const sheetOf = (): HTMLElement => document.querySelector(".ui-sheet") as HTMLElement;

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  guest: () => screen({ guest: true, history: data.HISTORY }),
  none: () => screen({ near: "none" }),
  opening: () => screen({ near: "never", history: data.HISTORY }),
  alone: () => screen({ near: "open" }),
  people: () =>
    screen({ near: "open", history: data.HISTORY }, async ({ box, how }) => {
      await peers(how);
      vi.spyOn(URL, "createObjectURL").mockReturnValue(data.PICTURE_URL);
      vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
      const picture = pack({ kind: "file", name: data.PICTURE.file, type: data.PICTURE.type }, new Uint8Array(data.PICTURE.bytes));
      await act(async () => {
        how.onGot({ who: data.PICTURE.who, name: data.PICTURE.name, data: picture, via: data.PICTURE.via });
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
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
  "code-waiting": () =>
    screen({ near: "open" }, async ({ box }) => {
      locate("waiting");
      await typeCode(box, "1234");
    }),
  "code-near": () =>
    screen({ near: "open" }, async ({ box, how }) => {
      locate("here");
      await typeCode(box, "1234");
      await peers(how, [data.PEERS[0]]);
    }),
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
