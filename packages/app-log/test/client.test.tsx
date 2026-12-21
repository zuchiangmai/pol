// @vitest-environment happy-dom

import { cell, refusal } from "@pol/app-kit";
import * as locale from "@pol/locale";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import type { LogFace } from "../src/client/page.tsx";
import { logCommands } from "../src/commands.ts";
import type { LogBook, LogExportKind, LogModel } from "../src/model.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

let root: Context;
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await root.fiber.dispose();
  document.body.replaceChildren();
});

const BOOK: LogBook = {
  records: data.RECORDS,
  byId: new Map(data.RECORDS.map((r) => [r.id, r])),
  stats: data.STATS,
  signers: data.SIGNERS,
};

function modelOf() {
  const asked: string[] = [];
  const bookSource = cell(BOOK);
  const json = async (id: string) => data.jsonOf(id);
  const check = async () => data.CHECKED;
  const exportText = async (kind: LogExportKind) => {
    asked.push(`export ${kind}`);
    return data.FILE;
  };
  const importText = async (text: string) => {
    asked.push(`import ${text}`);
    return data.IMPORTED;
  };
  const give = async () => {
    throw refusal("Transfer in person isn’t supported yet. Use export and import instead.");
  };
  const take = async () => {
    throw refusal("Transfer in person isn’t supported yet. Use export and import instead.");
  };
  const model: LogModel = {
    sources: { book: bookSource },
    commands: logCommands({
      readBook: async () => bookSource.getSnapshot(),
      json,
      check,
      exportText,
      importText,
      give,
      take,
    }),
  };
  return { model, asked };
}

const ours = (): boolean => root.slots.entriesOfSlot("main").some((entry) => entry.options.key === "app-log");

async function up() {
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  await root.use(client);
  expect(ours()).toBe(false);
  const { model, asked } = modelOf();
  const provider = root.use({ name: "app-log", apply: (ctx: Context) => void ctx.provide("model.log", model) });
  await provider;
  await vi.waitFor(() => expect(ours()).toBe(true));
  const entry = root.slots.entriesOfSlot("main").find((e) => e.options.key === "app-log");
  const face = entry?.inject?.() as unknown as LogFace;
  return { frame, provider, face, asked };
}

test("the plugin comes up with 日志's model, draws the page in main, and goes with the model", async () => {
  const { frame, provider } = await up();
  const { box } = frame;
  frame.open("app-log");
  await vi.waitFor(() => expect(box.querySelector(".lg-cols")).not.toBeNull(), { timeout: 5000 });
  expect(box.querySelector(".v2bar h1")?.textContent).toBe("签名记录");
  expect(box.querySelector(".lg > .city-line")).not.toBeNull();
  expect(box.querySelectorAll(".lg-row")).toHaveLength(data.RECORDS.length);
  expect([...box.querySelectorAll(".lg-type span")].map((s) => s.textContent)).toContain("备忘录");
  frame.open("app-log", data.cid(6));
  await vi.waitFor(() => expect(box.querySelector(".lg-json")?.textContent).toContain('"memo/note"'));

  await provider.dispose();
  await vi.waitFor(() => expect(box.querySelector(".lg")).toBeNull());
  expect(ours()).toBe(false);
});

test("a file picked is read and handed to the model", async () => {
  const { face, asked } = await up();
  const file = new File(['{"format":"pol/records"}'], "记录.json", { type: "application/json" });
  expect(await face.importFile(file)).toEqual(data.IMPORTED);
  expect(asked).toEqual(['import {"format":"pol/records"}']);
});

test("an export downloads a file; in a frame it is handed back to be shown", async () => {
  const { face, asked } = await up();
  const clicked: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push(this.download);
  });
  expect(await face.exportFile("mine", "本人签名的记录.json")).toBeUndefined();
  expect(clicked).toEqual(["本人签名的记录.json"]);

  vi.stubGlobal("top", {});
  expect(await face.exportFile("all", "全部记录.json")).toEqual({ name: "全部记录.json", text: data.FILE });
  expect(asked).toEqual(["export mine", "export all"]);
});

test("what an action throws reaches the page in the person's words", async () => {
  const { face } = await up();
  await expect(face.give()).rejects.toThrow("暂不支持当面传递，请使用导出和导入。");
});

test("an idle event deep link keeps the log page unloaded until navigation", async () => {
  history.replaceState(null, "", "/events/sunrise");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const { frame } = await up();
    const slot = () => root.slots.entriesOfSlot("main").find((entry) => entry.options.key === "app-log");
    const initial = slot();
    await vi.advanceTimersByTimeAsync(3000);
    await vi.dynamicImportSettled();
    expect(slot()).toBe(initial);
    vi.useRealTimers();
    frame.open("app-log");
    await vi.waitFor(() => expect(frame.box.querySelector(".lg-cols")).not.toBeNull());
    expect(slot()).not.toBe(initial);
  } finally {
    vi.useRealTimers();
    history.replaceState(null, "", "/");
  }
});
