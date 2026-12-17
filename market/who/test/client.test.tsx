// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { type Framed, framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import { whoCommands } from "../src/commands.ts";
import type { WhoBoard, WhoModel } from "../src/model.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const CITY = "did:zu:city";
const [ADA, BOB] = ["did:zu:ada", "did:zu:bob"] as const;
const AT = Date.UTC(2026, 10, 18, 12, 0);

let root: Context | undefined;
afterEach(async () => {
  await root?.fiber.dispose();
  root = undefined;
  document.body.replaceChildren();
});

const BOARD: WhoBoard = {
  loaded: true,
  cityReady: true,
  can: true,
  closed: 0,
  me: ADA,
  residents: [
    { did: ADA, roles: ["coordinator"], since: AT, handle: "ada" },
    { did: BOB, roles: [], since: AT, handle: "bob" },
  ],
  guests: [],
  seats: [{ cid: "bafyseat", name: "lin", by: ADA, at: AT, until: 8.64e15, state: "open", pending: false }],
  old: [],
};

function modelOf(
  board: WhoBoard,
  over?: { readonly codeOf?: (cid: string) => Promise<string | undefined> },
): {
  model: WhoModel;
  asked: string[];
} {
  const asked: string[] = [];
  const names = cell<ReadonlyMap<string, string>>(new Map());
  const spaces = cell<ReadonlyMap<string, { readonly used: number; readonly quota: number }>>(new Map());
  const issue = async (name: string) => {
    asked.push(`issue ${name}`);
    return { cid: "bafynew", code: "bafynew.00" };
  };
  const codeOf = over?.codeOf ?? (async () => undefined);
  const linkOf = async (cid: string) => {
    asked.push(`link ${cid}`);
    return `${cid}.${"11".repeat(32)}`;
  };
  const assign = async (cid: string, did: string) => void asked.push(`assign ${cid} ${did}`);
  const withdraw = async (cid: string) => void asked.push(`withdraw ${cid}`);
  const revokeGarden = async (did: string, reason?: string) => void asked.push(`revoke ${did} ${reason ?? ""}`.trim());
  const commands = whoCommands({
    readBoard: async () => board,
    readNames: () => names.getSnapshot(),
    readSpaces: () => spaces.getSnapshot(),
    now: () => AT,
    issue,
    codeOf,
    linkOf,
    assign,
    withdraw,
    revokeGarden,
  });
  const model: WhoModel = {
    sources: { board: cell(board), names, spaces },
    commands,
  };
  return { model, asked };
}

async function up(model: WhoModel): Promise<{ app: ReturnType<Context["use"]>; frame: Framed }> {
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root, { city: CITY, label: "本城" });
  await root.use(client);
  const app = root.use(guarded({ apply: (c: Context) => void c.provide("model.who", model) }, "who"));
  await app;
  await vi.waitFor(() => expect(root?.slots.entriesOfSlot("main").some((e) => e.options.key === "who")).toBe(true));
  return { app, frame };
}

test("who lists open visas first and then residents, opens a person's detail, and leaves with the app", async () => {
  const { model } = modelOf(BOARD);
  const { app, frame } = await up(model);
  frame.open("who");
  await vi.waitFor(() => expect(frame.box.querySelectorAll(".who-rows li")).toHaveLength(3));
  const names = [...frame.box.querySelectorAll(".who-rows b")].map((b) => b.textContent);
  expect(names[0]).toBe("@lin");
  expect(frame.box.querySelector(".who-head h2")?.textContent).toBe("Who");
  expect(frame.box.querySelector(".who-head")?.textContent).toContain("签发待领签证");

  frame.open("who", "@lin");
  await vi.waitFor(() => expect(frame.box.querySelector(".who-person h2")?.textContent).toBe("@lin"));

  frame.open("who", encodeURIComponent("visa:bafyseat"));
  await vi.waitFor(() => expect(frame.box.querySelector(".who-person h2")?.textContent).toBe("@lin"));
  expect(frame.box.querySelector(".who-acts")?.textContent).toContain("分配给已注册的人");
  expect(frame.box.querySelector(".who-acts")?.textContent).toContain("撤回");

  frame.open("who", "@ada");
  await vi.waitFor(() => expect(frame.box.querySelector(".who-person")?.textContent).toContain("@ada"));

  await app.dispose();
  await vi.waitFor(() => expect(frame.box.querySelector(".who")).toBeNull());
});

test("someone who is not a coordinator is told only coordinators can open who", async () => {
  const { model } = modelOf({ ...BOARD, can: false, me: BOB });
  const { frame } = await up(model);
  frame.open("who");
  await vi.waitFor(() => expect(frame.box.textContent).toContain("仅协调者可打开 who。"));
  expect(frame.box.querySelector(".who-rows")).toBeNull();
});

test("who lists associated visitors, filters them, and shows visitor actions", async () => {
  const GUEST = "did:zu:hblpxlg6tulswmv624zrestl";
  const { model } = modelOf({
    ...BOARD,
    guests: [{ did: GUEST, handle: "lye", garden: true, services: ["garden", "storage"], full: [], monthMicros: 0, at: AT }],
  });
  const { frame } = await up(model);
  frame.open("who");
  await vi.waitFor(() => expect(frame.box.querySelectorAll(".who-rows li")).toHaveLength(4));
  expect(frame.box.querySelector(".who-rows")?.textContent).toContain("@lye");

  frame.open("who", encodeURIComponent(GUEST));
  await vi.waitFor(() => expect(frame.box.querySelector(".who-person")?.textContent).toContain("@lye"));
  expect(frame.box.querySelector(".who-acts")?.textContent).toContain("下架花园");
});

test("issuing or opening a reserved visa link uses /who/@handle and /@handle#<22-char-secret>", async () => {
  const secretHex = "1a2b3c4d5e6f708192a3b4c5d6e7f809";
  const { model } = modelOf(BOARD, { codeOf: async (cid) => `${cid}.${secretHex}` });
  const { frame } = await up(model);
  frame.open("who");
  await vi.waitFor(() => expect(frame.box.querySelectorAll(".who-rows li")).toHaveLength(3));
  frame.box.querySelector<HTMLButtonElement>(".who-rows li button")?.click();
  await vi.waitFor(() => expect(location.pathname).toBe("/who/@lin"));
  frame.open("who", "@lin");
  await vi.waitFor(() => expect(frame.box.querySelector(".who-person h2")?.textContent).toBe("@lin"));

  const linkBtn = [...frame.box.querySelectorAll<HTMLButtonElement>(".who-acts button")].find((b) => b.textContent?.includes("链接"));
  expect(linkBtn).toBeDefined();
  linkBtn?.click();

  await vi.waitFor(() =>
    expect(document.body.querySelector(".who-url")?.textContent).toMatch(/^http:\/\/localhost:3000\/@lin#[A-Za-z0-9_-]{22}$/),
  );
  expect(document.body.textContent).toContain("专属邀请函");

  const previewBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("预览邀请函"));
  expect(previewBtn).toBeDefined();
  previewBtn?.click();
  await vi.waitFor(() => expect(location.pathname).toBe("/@lin"));
});

test("open reserved visa rows and detail view render held role badges", async () => {
  const { model } = modelOf({
    ...BOARD,
    seats: [{ cid: "bafyseat", name: "lin", by: ADA, at: AT, until: 8.64e15, state: "open", roles: ["curator"], pending: false }],
  });
  const { frame } = await up(model);
  frame.open("who");
  await vi.waitFor(() => expect(frame.box.querySelectorAll(".who-rows li")).toHaveLength(3));
  const rowTags = [...frame.box.querySelectorAll(".who-rows li:first-child .who-tag")].map((t) => t.textContent);
  expect(rowTags).toEqual(["待领取", "策展人"]);

  frame.open("who", "@lin");
  await vi.waitFor(() => expect(frame.box.querySelector(".who-person h2")?.textContent).toBe("@lin"));
  expect(frame.box.querySelector(".who-person .who-facts")?.textContent).toContain("策展人");
});

test("refreshing Who holds the skeleton while local keys unlock instead of flashing the coordinator denial screen", async () => {
  const boardCell = cell<WhoBoard>({ ...BOARD, can: false, me: "" });
  const { model } = modelOf(BOARD);
  const pendingModel: WhoModel = { ...model, sources: { ...model.sources, board: boardCell } };
  let unlocking = true;
  root = new Context();
  root.provide("uiIdentity");
  root.set("uiIdentity", { hydrating: () => unlocking } as never);
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root, { city: CITY, label: "本城" });
  await root.use(client);
  await root.use(guarded({ apply: (c: Context) => void c.provide("model.who", pendingModel) }, "who"));

  frame.open("who");
  await vi.waitFor(() => expect(frame.box.querySelector(".who-detail")).not.toBeNull());
  expect(frame.box.querySelector(".who-denied")).toBeNull();

  unlocking = false;
  boardCell.set(BOARD);
  root.emit("keys/loaded" as never, ADA);
  await vi.waitFor(() => expect(frame.box.querySelectorAll(".who-rows li")).toHaveLength(3));
  expect(frame.box.querySelector(".who-denied")).toBeNull();
});
