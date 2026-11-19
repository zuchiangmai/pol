// The workshop end to end, both trees booted from their shipped profiles: the
// host (dev, operating an open city that loads no services) and the device
// with the workshop loaded through the loader. An app whose newer version asks
// for more than the person agreed to keeps running the version installed; the
// workshop says what more it asks for, in 已装 and on the app's page, and the
// one button there updates it. A service an app can do without does not stop
// it being installed in a city that has not loaded it.

import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot, type Layer } from "@pol/boot";
import { profiles } from "@pol/cli";
import { appId, deviceModules, LISTING_TYPE, listingBody, type RecordClient, readCity, type View, type ViewElement } from "@pol/device";
import { createGenesis, ROLE_TYPE, randomRotationSecret, randomSecretKey, rotationKey, secretKeySigner, submitOperation } from "@pol/zu";
import type { Context } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

// The page reads the person's words (@pol/ui/words); these tests read the source words, so the person reads Simplified Chinese.
vi.hoisted(() => {
  Object.defineProperty(globalThis.navigator, "languages", { value: ["zh-Hans"], configurable: true });
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

let dir: string;
let host: App;
let device: App;
let city: string;
let me: string;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

/** Runs `fn` as a kernel-side plugin whose row grants it these record types. */
async function granted<T>(types: readonly string[], fn: (store: RecordClient) => Promise<T>): Promise<T> {
  let out!: Promise<T>;
  await device.ctx.intercept("keys", { types }).plugin({
    name: "tester",
    inject: ["store"],
    apply(ctx: Context) {
      out = fn(ctx.store);
    },
  });
  return out;
}

const store = (): RecordClient => device.ctx.get("store") as RecordClient;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-workshop-"));
  const [hostPort, dirPort] = [await freePort(), await freePort()];
  const origin = `http://127.0.0.1:${hostPort}`;
  const directory = `http://127.0.0.1:${dirPort}`;
  host = await boot(profiles.dev, [
    {
      source: "test",
      patches: [
        { op: "config", id: "log", config: { level: 0 } },
        { op: "config", id: "devdir", config: { port: dirPort, hostname: "127.0.0.1" } },
        { op: "config", id: "http", config: { port: hostPort, hostname: "127.0.0.1", origins: [] } },
        { op: "config", id: "did", config: { data: dir, directory, dev: true } },
        { op: "config", id: "records", config: { data: dir } },
        { op: "config", id: "cities", config: { keyFile: join(dir, "city.json"), create: true, endpoint: origin, admit: "open" } },
      ],
    },
  ]);
  city = host.ctx.get("cities")?.city() as string;
  const layer: Layer = {
    source: "test",
    patches: [
      { op: "config", id: "log", config: { level: 0 } },
      { op: "disabled", id: "host", disabled: true },
      { op: "disabled", id: "confirm", disabled: true },
      { op: "disabled", id: "app-push", disabled: true },
      { op: "disabled", id: "app-passport", disabled: true },
      { op: "config", id: "link", config: { origin } },
      { op: "config", id: "store", config: { directory, dev: true } },
      { op: "config", id: "app-workshop", config: { city, label: "本城" } },
    ],
  };
  device = await boot(profiles.device, [layer], {
    modules: {
      ...deviceModules,
      "@pol/app-workshop": () => import("../src/index.ts"),
      "@pol/app-services": () => import("@pol/app-services"),
      "@pol/garden/device": () => import("@pol/garden/device"),
    },
  });
  const signer = secretKeySigner(randomSecretKey());
  const { did, op } = await createGenesis({ rotation: rotationKey("p256", randomRotationSecret("p256")), zuKeys: [signer.pub] });
  await submitOperation(directory, did, op);
  me = did;
  device.ctx.get("keys")?.load({ did, signer });
  await granted([ROLE_TYPE], async (s) => {
    const latest = (await readCity(s, city)).chain.at(-1)?.cid;
    return s.write({
      type: ROLE_TYPE,
      key: "join",
      to: city,
      body: { who: did, kind: "resident", ok: true },
      prev: latest ? [latest] : [],
    });
  });
  await vi.waitFor(async () => expect((await readCity(store(), city)).state.residents.has(did)).toBe(true));
});

afterEach(async () => {
  await device.dispose();
  await host.dispose();
  rmSync(dir, { recursive: true, force: true });
});

// ---- reading what the page draws ----

function elements(view: View, out: ViewElement[] = []): ViewElement[] {
  if (Array.isArray(view)) for (const child of view as readonly View[]) elements(child, out);
  else if (view !== null && typeof view === "object") {
    const element = view as ViewElement;
    out.push(element);
    elements(element.children as View, out);
  }
  return out;
}

function text(view: View): string {
  if (Array.isArray(view)) return (view as readonly View[]).map(text).join("");
  if (typeof view === "string" || typeof view === "number") return String(view);
  if (view !== null && typeof view === "object") return text((view as ViewElement).children as View);
  return "";
}

const draw = (): View =>
  device.ctx
    .get("slots")
    ?.draw("workshop.page")
    .map((d) => d.view) ?? [];

async function shows(wanted: string): Promise<View> {
  await vi.waitFor(() => expect(text(draw())).toContain(wanted), { timeout: 4000 });
  return draw();
}

/** Clicks the element whose own text is `label`; the last of them with `last`, as the card's button below the page's own. */
function click(view: View, label: string, last = false): void {
  const all = elements(view).filter((e) => e.props.onClick && text(e) === label);
  const target = last ? all.at(-1) : all[0];
  if (!target?.props.onClick) throw new Error(`nothing to click called ${label}: ${text(view)}`);
  target.props.onClick();
}

const button = (view: View, label: string): ViewElement | undefined => elements(view).find((e) => e.tag === "button" && text(e) === label);

/** The rows of the card on the page: install, or update. */
const rows = (view: View): string[] =>
  elements(elements(view).find((e) => e.props.class === "confirm") as View)
    .filter((e) => typeof e.props.class === "string" && /^r( |$)/.test(e.props.class))
    .map(text);

const bundle = (inject: unknown, grants: object): string =>
  `(require) => ({ inject: ${JSON.stringify(inject)}, grants: ${JSON.stringify(grants)}, apply(ctx) {} })`;

async function publish(name: string, title: string, version: string, code: string, grants: object, services: string[] = []): Promise<void> {
  await granted([LISTING_TYPE], (s) =>
    s.write({
      type: LISTING_TYPE,
      key: name,
      to: city,
      body: listingBody({ name, title, summary: `${title}的简介`, version, code, grants: grants as Record<string, unknown>, services }),
    }),
  );
}

// ---- the tests ----

test("a newer version that asks for more waits; the workshop says what more, and agreeing updates it", async () => {
  await publish("aide", "助手", "0.1.1", bundle(["slots"], {}), {});
  click(await shows("助手"), "安装");
  click(draw(), "安装", true);
  const id = appId(me, "aide");
  await vi.waitFor(() => expect(device.ctx.get("apps")?.installed(id)).toMatchObject({ version: "0.1.1", error: undefined }));

  const thread = { data: { read: ["aide/thread"], write: ["aide/thread"] }, keys: { types: ["aide/share"] } };
  await publish("aide", "助手", "0.1.2", bundle(["slots"], thread), thread);
  // The app's page, open as the market is read again: the line, only what is new, and one button.
  const page = await shows("新版本 0.1.2 多要了这些");
  const apps = device.ctx.get("apps");
  expect(apps?.installed(id)).toMatchObject({ version: "0.1.1", grants: {}, error: undefined });
  expect(rows(page)).toEqual(["签aide/share以你的身份", "读aide/thread本机数据", "写aide/thread本机数据"]);
  expect(button(page, "同意并更新")).toBeDefined();

  // 已装 says it too, and opens the page; nothing else asks.
  click(page, "工坊");
  click(draw(), "已装 1");
  const installed = draw();
  expect(text(installed)).toContain("新版本0.1.2 多要了授权，等你同意");
  click(installed, "查看");
  click(await shows("新版本 0.1.2 多要了这些"), "同意并更新");
  await vi.waitFor(() =>
    expect(apps?.installed(id)).toMatchObject({ version: "0.1.2", grants: thread, waiting: undefined, error: undefined }),
  );
  expect(text(draw())).not.toContain("多要了这些");
});

test("a service the app can do without does not stop it being installed where the city has not loaded it", async () => {
  await publish("notes", "笔记", "1.0.0", bundle({ required: ["slots"], optional: ["svc.llm"] }, {}), {}, ["llm"]);
  await publish("minutes", "会议纪要", "1.0.0", bundle(["slots", "svc.llm"], {}), {}, ["llm"]);
  const browse = await shows("会议纪要");
  const cards = elements(browse).filter((e) => e.props.class === "card");
  const card = (title: string): string => text(cards.find((c) => text(c).includes(title)) as View);
  expect(card("会议纪要")).toContain("本城未加载llm");
  expect(card("会议纪要")).toContain("无法安装");
  expect(card("笔记")).not.toContain("本城未加载");

  click(cards.find((c) => text(c).includes("笔记")) as View, "安装");
  const page = draw();
  expect(rows(page)).toContain("可选服务llm不可用");
  expect(button(page, "安装")?.props.disabled).toBe(false);
  click(page, "安装", true);
  const id = appId(me, "notes");
  await vi.waitFor(() => expect(device.ctx.get("apps")?.installed(id)).toMatchObject({ version: "1.0.0", error: undefined }));
  // Installed, the app's page offers to open it, at the address the desktop's tile leads to.
  const opened = await shows("卸载");
  expect(elements(opened).find((e) => e.tag === "a" && text(e) === "打开")?.props.href).toBe(`/app/${id}`);
});
