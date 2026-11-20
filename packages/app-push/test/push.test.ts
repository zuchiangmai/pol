// 出品 end to end, both trees booted from their shipped profiles: the host
// (dev, operating an open city) and the device with 出品 and the workshop
// loaded through the loader. A resident picks a code file, publishes it, and
// the workshop shows it at once; a new version lists what it adds; withdrawing
// takes it out of the workshop while devices that have it keep it; the city's
// takedown stops new versions. No signature asks in a dialog (zumind 0142),
// and the workshop has no way to publish. With the two types listed as
// sensitive again, the dialog says what 出品 describes.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer as createHttp, type Server } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot, type Layer } from "@pol/boot";
import { profiles } from "@pol/cli";
import {
  appId,
  type Confirmer,
  type ConfirmRequest,
  deviceModules,
  LISTING_TYPE,
  type Listing,
  marketOf,
  parseListing,
  type RecordClient,
  readCity,
  TAKEDOWN_TYPE,
  type View,
  type ViewElement,
} from "@pol/device";
import {
  createGenesis,
  fromHex,
  ROLE_TYPE,
  randomRotationSecret,
  randomSecretKey,
  rotationKey,
  secretKeySigner,
  submitOperation,
} from "@pol/zu";
import { type Context, Service } from "cordis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

// The page reads the person's words (@pol/ui/words); these tests read the source words, so the person reads Simplified Chinese.
vi.hoisted(() => {
  Object.defineProperty(globalThis.navigator, "languages", { value: ["zh-Hans"], configurable: true });
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const deviceVersion = (JSON.parse(readFileSync(new URL("../../device/package.json", import.meta.url), "utf8")) as { version: string })
  .version;
const pushVersion = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;

let dir: string;
let host: App;
let device: App;
let city: string;
let me: { did: string; signer: ReturnType<typeof secretKeySigner> };
let directory: string;
let catalog: Server;

/** Whether the device's layer lists 出品's two record types as sensitive again, so the dialog asks. */
let asking = false;

/** How long after the device is up its workshop first reads the market by itself; 0, as the plugin's default is, for never. */
let followAfterMs = 0;
/** How many times the page's catalogue was asked for since the device was booted. */
let catalogReads = 0;

/** The person's dialog, in a test: it keeps what it was asked and answers `answer`. */
class Dialog extends Service implements Confirmer {
  static answer = true;
  static asked: ConfirmRequest[] = [];
  constructor(ctx: Context) {
    super(ctx, "confirm");
  }
  async confirm(request: ConfirmRequest): Promise<boolean> {
    Dialog.asked.push(request);
    return Dialog.answer;
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

async function person(): Promise<{ did: string; signer: ReturnType<typeof secretKeySigner> }> {
  const signer = secretKeySigner(randomSecretKey());
  const { did, op } = await createGenesis({ rotation: rotationKey("p256", randomRotationSecret("p256")), zuKeys: [signer.pub] });
  await submitOperation(directory, did, op);
  return { did, signer };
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

async function becomeResident(): Promise<void> {
  await granted([ROLE_TYPE], async (s) => {
    const latest = (await readCity(s, city)).chain.at(-1)?.cid;
    return s.write({
      type: ROLE_TYPE,
      key: "join",
      to: city,
      body: { who: me.did, kind: "resident", ok: true },
      prev: latest ? [latest] : [],
    });
  });
  await vi.waitFor(async () => expect((await readCity(store(), city)).state.residents.has(me.did)).toBe(true));
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-push-"));
  const [hostPort, dirPort, catalogPort] = [await freePort(), await freePort(), await freePort()];
  // The page's own catalogue of the apps that came with pol: an index, and each app's code beside it.
  catalog = createHttp((req, res) => {
    if (req.url === "/index.json") {
      catalogReads += 1;
      res.end(JSON.stringify([SHIPPED]));
    } else if (req.url === "/almanac.js") res.end(ALMANAC);
    else res.writeHead(404).end();
  }).listen(catalogPort, "127.0.0.1");
  const origin = `http://127.0.0.1:${hostPort}`;
  directory = `http://127.0.0.1:${dirPort}`;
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
      ...(asking ? [{ op: "config" as const, id: "keys", config: { sensitive: ["cap/grant", "app/listing", "app/withdrawal"] } }] : []),
      { op: "config", id: "link", config: { origin } },
      { op: "config", id: "store", config: { directory, dev: true } },
      {
        op: "config",
        id: "app-push",
        config: { city, label: "本城", refresh: 100, catalog: `http://127.0.0.1:${catalogPort}/index.json` },
      },
      {
        op: "config",
        id: "app-workshop",
        config: { city, label: "本城", catalog: `http://127.0.0.1:${catalogPort}/index.json`, followAfterMs },
      },
    ],
  };
  device = await boot(profiles.device, [layer], {
    modules: {
      ...deviceModules,
      "@pol/app-push": () => import("../src/index.ts"),
      "@pol/app-workshop": () => import("@pol/app-workshop"),
    },
  });
  catalogReads = 0;
  Dialog.answer = true;
  Dialog.asked = [];
  await device.ctx.plugin(Dialog);
  me = await person();
  device.ctx.get("keys")?.load(me);
});

afterEach(async () => {
  await device.dispose();
  await host.dispose();
  catalog.close();
  rmSync(dir, { recursive: true, force: true });
});

// ---- reading what a slot draws ----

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

function draw(slot: "push.page" | "workshop.page"): View {
  return (
    device.ctx
      .get("views")
      ?.draw(slot)
      .map((d) => d.view) ?? []
  );
}

/** Waits until the page has read the city's records and shows `wanted`. */
async function shows(slot: "push.page" | "workshop.page", wanted: string): Promise<View> {
  await vi.waitFor(() => expect(text(draw(slot))).toContain(wanted), { timeout: 4000 });
  return draw(slot);
}

/** Clicks the element whose own text (or title) is `label`. */
function click(view: View, label: string): void {
  const target = elements(view).find((e) => e.props.onClick && (text(e) === label || e.props.title === label));
  if (!target?.props.onClick) throw new Error(`nothing to click called ${label}: ${text(view)}`);
  target.props.onClick();
}

function button(view: View, label: string): ViewElement | undefined {
  return elements(view).find((e) => e.tag === "button" && text(e) === label);
}

function pick(view: View, file: string, code: string): void {
  const input = elements(view).find((e) => e.props.type === "file");
  if (!input?.props.onFile) throw new Error("no file input");
  input.props.onFile({ name: file, size: code.length, text: code });
}

/** Types into the input of the field labelled `label`. */
function type(view: View, label: string, value: string): void {
  const field = elements(view).find((e) => e.props.class === "fld" && text(e.children[0] as View) === label);
  const input = field && elements(field.children as View).find((e) => e.tag === "input");
  if (!input?.props.onInput) throw new Error(`no field ${label}`);
  input.props.onInput(value);
}

const bundle = (inject: string[], grants: object): string =>
  `(require) => ({ inject: ${JSON.stringify(inject)}, grants: ${JSON.stringify(grants)}, apply(ctx) {} })`;

const MINUTES = bundle(["views", "svc.llm"], { data: { read: ["events/event", "minutes/note"], write: ["minutes/note"] } });

async function publishMinutes(): Promise<void> {
  click(await shows("push.page", "你还没有发布应用"), "新应用");
  pick(draw("push.page"), "minutes-1.2.0.js", MINUTES);
  type(draw("push.page"), "名称", "会议纪要");
  type(draw("push.page"), "简介", "录音转写，整理要点与待办。");
  click(draw("push.page"), "发布");
  await shows("push.page", "在工坊查看");
}

const ALMANAC = bundle(["views", "store"], { keys: { types: ["almanac/day"] } });
const SHIPPED = { name: "almanac", title: "历书", summary: "每天一条", version: "0.1.0", category: "工具", icon: "a-cal", color: "teal" };

// ---- the tests ----

test("someone who is not a resident sees why, and cannot start a new app", async () => {
  const page = await shows("push.page", "仅本城居民可发布");
  expect(button(page, "新应用")?.props.disabled).toBe(true);
});

test("a resident picks an app file; what it needs is read from it and said in people's words, and its workshop card is drawn as they type", async () => {
  await becomeResident();
  click(await shows("push.page", "你还没有发布应用"), "新应用");
  // Before a file, only the file box.
  expect(text(draw("push.page"))).toContain("选择应用文件");
  expect(text(draw("push.page"))).not.toContain("网址");
  pick(draw("push.page"), "minutes-1.2.0.js", MINUTES);
  expect(button(draw("push.page"), "发布")?.props.disabled).toBe(true);
  type(draw("push.page"), "名称", "会议纪要");
  expect(button(draw("push.page"), "发布")?.props.disabled).toBe(false);
  const page = text(draw("push.page"));
  // The short name and version come from the file's name; the short name is the app's address, said as one.
  expect(page).toContain("网址/可用");
  expect(page).toContain("发布后不可更改");
  // What the app needs: services by their names, records as V0.2 said them, the types small after; no ID, no CID.
  expect(page).toContain("llm本城未加载");
  expect(page).toContain("可以发布，安装者使用时报错");
  expect(page).toContain("读取应用自身的记录 events/event minutes/note本机数据");
  expect(page).toContain("写入应用自身的记录 minutes/note本机数据");
  for (const word of ["读和写", "代码", "短名", "从代码读出", appId(me.did, "minutes").slice(0, 4), "bafkrei"])
    expect(page).not.toContain(word);
  expect(page).toContain("工坊里的样子");
  expect(
    elements(draw("push.page"))
      .filter((e) => e.tag === "h4")
      .map(text),
  ).toContain("会议纪要");
});

test("the new-app form follows typing: the page asks to be drawn, and the count, the name and the publish button keep up", async () => {
  await becomeResident();
  click(await shows("push.page", "你还没有发布应用"), "新应用");
  pick(draw("push.page"), "a.js", MINUTES);
  const page = draw("push.page");
  // Once what the page read has been drawn, nothing asks for a draw until the person types.
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  await pause(400);
  let drawn = 0;
  const unwatch = device.ctx.get("views")?.watch(() => {
    drawn += 1;
  });
  await pause(30);
  expect(drawn).toBe(0);
  type(page, "简介", "录音转写");
  await pause(30);
  unwatch?.();
  expect(drawn).toBeGreaterThan(0);
  expect(text(draw("push.page"))).toContain("4 / 40");
  // A name that cannot be an address says why; one that can says so.
  expect(text(draw("push.page"))).toContain("网址/");
  type(draw("push.page"), "网址", "Minutes");
  expect(text(draw("push.page"))).toContain("不可用");
  expect(text(draw("push.page"))).toContain("只能用小写字母、数字和连字符，以字母开头");
  type(draw("push.page"), "网址", "minutes");
  type(draw("push.page"), "名称", "会议纪要");
  expect(text(draw("push.page"))).toContain("可用");
  expect(button(draw("push.page"), "发布")?.props.disabled).toBe(false);
});

test("a summary over the limit is kept as typed: its count turns red and it cannot be published", async () => {
  await becomeResident();
  click(await shows("push.page", "你还没有发布应用"), "新应用");
  pick(draw("push.page"), "minutes-1.2.0.js", MINUTES);
  type(draw("push.page"), "名称", "会议纪要");
  const long = "录".repeat(41);
  type(draw("push.page"), "简介", long);
  const page = draw("push.page");
  expect(elements(page).find((e) => e.tag === "input" && e.props.value === long)).toBeDefined();
  expect(elements(page).find((e) => e.tag === "span" && text(e) === "41 / 40")?.props.class).toBe("end bad");
  expect(button(page, "发布")?.props.disabled).toBe(true);
  type(draw("push.page"), "简介", long.slice(1));
  expect(button(draw("push.page"), "发布")?.props.disabled).toBe(false);
});

test("each input is named by its caption, and the workshop card comes before the publish button and has no button of its own", async () => {
  await becomeResident();
  click(await shows("push.page", "你还没有发布应用"), "新应用");
  pick(draw("push.page"), "minutes-1.2.0.js", MINUTES);
  const all = elements(draw("push.page"));
  // A text input sits in a label whose first child is its caption.
  const labels = all.filter(
    (e) => e.tag === "label" && elements(e.children as View).some((x) => x.tag === "input" && x.props.type !== "file"),
  );
  expect(labels.map((e) => text(e.children[0] as View))).toEqual(["名称", "网址", "简介", "版本"]);
  // The file input is in the label that shows what it picks.
  expect(
    all.find((e) => e.tag === "label" && e.props.class === "file")?.children.some((c) => (c as ViewElement)?.props?.type === "file"),
  ).toBe(true);
  // Reading order: the card, then the publish button; the card is to look at, with nothing to press.
  const card = all.findIndex((e) => e.tag === "article");
  const publishAt = all.findIndex((e) => e.tag === "button" && text(e) === "发布");
  expect(card).toBeGreaterThan(-1);
  expect(card).toBeLessThan(publishAt);
  expect(text(all[card] ?? null)).not.toContain("安装");
  expect(elements(all[card]?.children as View).some((e) => e.tag === "button" || e.props.onClick)).toBe(false);
  // The categories are said through the page's words; the one picked is kept as written.
  expect(
    all
      .filter((e) => e.props.class === "chip" || e.props.class === "chip on")
      .map(text)
      .join(" "),
  ).toBe("活动 记录 AI 空间 工具");
});

test("the workshop's 已装 also lists what came with pol, with what each may sign", async () => {
  click(await shows("workshop.page", "历书"), "已装 0");
  // They are folded under one row, 系统, until it is opened.
  const folded = draw("workshop.page");
  expect(text(elements(folded).find((e) => e.props.class === "item fold") ?? null)).toMatch(/^系统/);
  expect(text(folded)).not.toContain("app-push");
  elements(folded)
    .find((e) => e.props.class === "item fold")
    ?.props.onClick?.();
  const page = draw("workshop.page");
  const items = elements(page)
    .filter((e) => e.props.class === "item")
    .map(text);
  // Each line carries the plugin's own name, its package's version and its row.
  expect(items).toContain(`签名${deviceVersion} · keys`);
  expect(items).toContain(`出品${pushVersion} · app-push`);
  expect(items).toContain(`数据${deviceVersion} · data`);
  // The health space's data has a name of its own, so that no two lines read the same.
  expect(items).toContain(`健康数据${deviceVersion} · data-health`);
  // Nothing on these lines switches or removes them.
  expect(elements(page).some((e) => typeof e.props.class === "string" && e.props.class.startsWith("switch"))).toBe(false);

  // A line opens the plugin's page: what it is, what it uses, and what it may sign.
  click(page, `出品${pushVersion} · app-push`);
  const opened = draw("workshop.page");
  expect(text(opened)).toContain("发布自己的应用、发布新版本、撤下应用");
  const rows = elements(opened)
    .filter((e) => typeof e.props.class === "string" && e.props.class.startsWith("r"))
    .map(text);
  expect(rows).toContain(`版本 ${pushVersion}随 pol 发布`);
  expect(rows).toContain("包 @pol/app-pushapp-push");
  expect(rows).toContain("用到 keys");
  expect(rows).toContain("签 app/listing以你的身份");
  // 打开 is a link to the plugin's own page, which the shell draws without loading the page again.
  expect(elements(opened).find((e) => e.tag === "a" && text(e) === "打开")?.props.href).toBe("/push");
  click(opened, "已装");
  expect(text(draw("workshop.page"))).toContain("系统");
});

test("code that is not a pol app says so, and nothing can be published", async () => {
  await becomeResident();
  click(await shows("push.page", "你还没有发布应用"), "新应用");
  pick(draw("push.page"), "notes.zip", "PK\u0003\u0004 not a bundle");
  // It says what to choose instead.
  expect(text(draw("push.page"))).toContain("这不是 pol 应用文件。请选择打包好的应用文件（.js）。");
  expect(button(draw("push.page"), "发布")?.props.disabled).toBe(true);
});

test("publishing asks nothing in a dialog, and the workshop shows the app at once", async () => {
  await becomeResident();
  // The workshop has been drawn before: what 出品 writes still shows at its next draw.
  await shows("workshop.page", "历书");
  await publishMinutes();
  expect(Dialog.asked).toEqual([]);

  const workshop = await shows("workshop.page", "会议纪要");
  expect(text(workshop)).toContain("录音转写");
  const [listing] = marketOf(city, await store().query({ to: city, type: "app/*" }), (await readCity(store(), city)).state).listings;
  expect(listing).toMatchObject({ name: "minutes", version: "1.2.0", services: ["llm"], publisher: me.did });
  expect(listing?.grants).toEqual({ data: { read: ["events/event", "minutes/note"], write: ["minutes/note"] } });

  click(draw("push.page"), "出品");
  const list = text(await shows("push.page", "已发布"));
  expect(list).toContain("minutes");
  expect(list).toContain("1.2.0");
});

test("a short name already used is refused, pointing to 发新版本", async () => {
  await becomeResident();
  await publishMinutes();
  click(draw("push.page"), "出品");
  click(await shows("push.page", "已发布"), "新应用");
  pick(draw("push.page"), "minutes-2.0.0.js", MINUTES);
  type(draw("push.page"), "名称", "会议纪要");
  expect(text(draw("push.page"))).toContain("你已有同名应用");
  expect(button(draw("push.page"), "发布")?.props.disabled).toBe(true);
  // The way on is a button, not an error line; the file picked comes along, and its version with it.
  expect(button(draw("push.page"), "发新版本")?.props.class).toBe("btn sm");
  click(draw("push.page"), "发新版本");
  const next = text(draw("push.page"));
  expect(next).toContain("minutes-2.0.0.js");
  expect(next).toContain("上一版 1.2.0");
  expect(button(draw("push.page"), "发布 2.0.0")?.props.disabled).toBe(false);
});

test("a short name that is one of the page's own addresses is refused, by publishing as well as by the form", async () => {
  await becomeResident();
  click(await shows("push.page", "你还没有发布应用"), "新应用");
  pick(draw("push.page"), "settings-1.0.0.js", MINUTES);
  type(draw("push.page"), "名称", "设置");
  // It says why: the name is the system's own.
  expect(text(draw("push.page"))).toContain("网址/系统保留");
  expect(button(draw("push.page"), "发布")?.props.disabled).toBe(true);
  // Pressed all the same, publishing itself refuses, and nothing is written.
  click(draw("push.page"), "发布");
  await vi.waitFor(() => expect(text(draw("push.page"))).toContain("settings is an address of the page's own"));
  expect(await store().query({ to: city, type: "app/*" })).toEqual([]);
});

test("a new version lists what it adds; a device that has the app follows it", async () => {
  await becomeResident();
  await publishMinutes();
  const id = appId(me.did, "minutes");
  const listings = async (): Promise<readonly Listing[]> =>
    marketOf(city, await store().query({ to: city, type: "app/*" }), (await readCity(store(), city)).state).listings;
  await device.ctx.get("apps")?.install((await listings())[0] as Listing, city, {});

  click(draw("push.page"), "发新版本");
  const next = bundle(["views", "svc.llm", "svc.image"], {
    data: { read: ["events/event", "minutes/note", "recording/file"], write: ["minutes/note"] },
  });
  // The form starts with what the app's listing says, and the current code until another file is picked.
  expect(elements(draw("push.page")).find((e) => e.tag === "input" && e.props.value === "会议纪要")).toBeDefined();
  expect(text(draw("push.page"))).toContain("当前版本的应用文件1.2.0");
  pick(draw("push.page"), "minutes-1.3.0.js", next);
  type(draw("push.page"), "更新说明", "纪要可配图");
  const page = text(draw("push.page"));
  expect(page).toContain("新增服务 image本城未加载");
  expect(page).toContain("读取应用自身的记录 recording/file新增读取");
  expect(page).not.toContain("新增服务 llm");
  click(draw("push.page"), "发布 1.3.0");
  const app = text(await shows("push.page", "纪要可配图"));
  expect(app).toContain("纪要可配图");
  expect(app).toContain("1.2.0");

  // 1.3.0 asks for more than the person agreed to: 1.2.0 runs until they agree in the workshop (zumind 0108).
  await device.ctx.get("apps")?.follow(await listings());
  expect(device.ctx.get("apps")?.installed(id)).toMatchObject({ version: "1.2.0", waiting: { version: "1.3.0" } });
  await device.ctx.get("apps")?.update(id);
  expect(device.ctx.get("apps")?.installed(id)?.version).toBe("1.3.0");

  // The same code under a new picture and name: the device shows those, the app is the one that was running, and the shell hears of it.
  const [now] = await listings();
  let heard = 0;
  device.ctx.on("apps/changed", () => {
    heard += 1;
  });
  await device.ctx.get("apps")?.follow([{ ...(now as Listing), icon: "p-heroes", title: "纪要" }]);
  expect(heard).toBe(1);
  expect(device.ctx.get("apps")?.installed(id)).toMatchObject({ icon: "p-heroes", title: "纪要", version: "1.3.0", error: undefined });
});

test("an app's name and category change without a new file: the version stays, listed once, and a device that has it shows the change", async () => {
  await becomeResident();
  await publishMinutes();
  const id = appId(me.did, "minutes");
  const listings = async (): Promise<readonly Listing[]> =>
    marketOf(city, await store().query({ to: city, type: "app/*" }), (await readCity(store(), city)).state).listings;
  const [before] = await listings();
  // Installed with what it asks for, so a new listing of it is taken without asking again.
  await device.ctx.get("apps")?.install(before as Listing, city, (before as Listing).grants);

  click(draw("push.page"), "编辑");
  // Nothing changed yet: nothing to save, and no version to describe.
  expect(button(draw("push.page"), "保存")?.props.disabled).toBe(true);
  expect(text(draw("push.page"))).not.toContain("更新说明");
  expect(text(draw("push.page"))).toContain("当前版本的应用文件");
  type(draw("push.page"), "名称", "纪要");
  click(draw("push.page"), "活动");
  click(draw("push.page"), "保存");
  await vi.waitFor(async () => expect((await listings())[0]?.title).toBe("纪要"));
  expect((await listings())[0]).toMatchObject({ category: "活动", version: "1.2.0", code: before?.code, summary: before?.summary });

  await shows("push.page", "在工坊查看");
  expect(elements(draw("push.page")).filter((e) => e.props.class === "ver")).toHaveLength(1);
  await device.ctx.get("apps")?.follow(await listings());
  expect(device.ctx.get("apps")?.installed(id)).toMatchObject({ title: "纪要", version: "1.2.0" });
});

test("a new version keeps the current code unless another file is picked", async () => {
  await becomeResident();
  await publishMinutes();
  click(draw("push.page"), "发新版本");
  expect(button(draw("push.page"), "发布")?.props.disabled).toBe(true);
  type(draw("push.page"), "版本", "1.2.0");
  expect(text(draw("push.page"))).toContain("当前版本");
  type(draw("push.page"), "版本", "1.2.1");
  type(draw("push.page"), "更新说明", "改了简介");
  type(draw("push.page"), "简介", "录音转写，整理要点。");
  click(draw("push.page"), "发布 1.2.1");
  const app = text(await shows("push.page", "改了简介"));
  expect(app).toContain("1.2.1");
  const [now] = marketOf(city, await store().query({ to: city, type: "app/*" }), (await readCity(store(), city)).state).listings;
  expect(now).toMatchObject({ version: "1.2.1", summary: "录音转写，整理要点。", code: MINUTES, notes: "改了简介" });
});

test("a listing's icon is one of the page's icons or one of its pictures; anything else is the plain sheet", () => {
  const listing = (icon: string): string | undefined =>
    parseListing({
      cid: { toString: () => "c" },
      header: { type: LISTING_TYPE, key: "a", by: "did:zu:x", at: 1n },
      body: { name: "a", title: "A", summary: "", version: "1", code: "", grants: {}, icon },
    } as unknown as Parameters<typeof parseListing>[0])?.icon;
  expect(listing("a-quote")).toBe("a-quote");
  expect(listing("p-heroes")).toBe("p-heroes");
  expect(listing("p-nothing")).toBe("a-sheet");
  expect(listing('p-heroes"/><script>')).toBe("a-sheet");
});

test("withdrawing takes the app out of the workshop; devices that have it keep it and stop following; putting it back shows it again", async () => {
  await becomeResident();
  await publishMinutes();
  const id = appId(me.did, "minutes");
  const market = async () => marketOf(city, await store().query({ to: city, type: "app/*" }), (await readCity(store(), city)).state);
  await device.ctx.get("apps")?.install((await market()).listings[0] as Listing, city, {});

  click(draw("push.page"), "更多");
  click(draw("push.page"), "撤下");
  await shows("push.page", "已撤下");
  expect(Dialog.asked).toEqual([]);
  expect(button(draw("push.page"), "发新版本")).toBeUndefined();
  expect((await market()).listings).toEqual([]);
  expect((await market()).withdrawn.has(id)).toBe(true);
  expect(device.ctx.get("apps")?.installed(id)).toMatchObject({ version: "1.2.0", enabled: true });

  click(draw("push.page"), "更多");
  click(draw("push.page"), "重新发布");
  await shows("push.page", "发新版本");
  expect((await market()).listings.map((l) => l.id)).toEqual([id]);
});

test("an app the city took down shows so, and takes no new version", async () => {
  await becomeResident();
  await publishMinutes();
  const id = appId(me.did, "minutes");
  // The city takes it down, signed with its own key (marketOf: the city or a coordinator in office).
  const keys = JSON.parse(readFileSync(join(dir, "city.json"), "utf8")) as { did: string; secret: string };
  device.ctx.get("keys")?.load({ did: keys.did, signer: secretKeySigner(fromHex(keys.secret)) });
  await granted([TAKEDOWN_TYPE], (s) => s.write({ type: TAKEDOWN_TYPE, key: id, to: city, body: { app: id, ok: true } }));
  device.ctx.get("keys")?.load(me);

  click(draw("push.page"), "出品");
  await shows("push.page", "已在本城下架");
  const row = elements(draw("push.page")).find((e) => e.props.class === "li" && text(e).includes("minutes"));
  row?.props.onClick?.();
  const page = draw("push.page");
  expect(text(page)).toContain("已被本城下架，不能发新版本");
  expect(button(page, "发新版本")).toBeUndefined();
  expect(text(page)).not.toContain("在工坊查看");
});

test("the workshop offers no way to publish", async () => {
  await becomeResident();
  const page = text(await shows("workshop.page", "浏览"));
  expect(page).not.toContain("上架");
  expect(page).not.toContain("发布");
  expect(elements(draw("workshop.page")).some((e) => e.tag === "textarea")).toBe(false);
});

test("unloading 出品's row takes its page away", async () => {
  expect(
    device.ctx
      .get("views")
      ?.draw("push.page")
      .map((d) => d.plugin),
  ).toEqual(["app-push"]);
  device.loader.remove("app-push");
  await device.loader.await();
  expect(device.ctx.get("views")?.draw("push.page")).toEqual([]);
});

test("an app that came with pol is published from the page's catalogue with one press", async () => {
  await becomeResident();
  const page = await shows("push.page", "随 pol 来的应用");
  expect(text(page)).toContain("历书");
  click(page, "发布");
  await shows("push.page", "已发布");
  expect(Dialog.asked).toEqual([]);
  const listed = marketOf(city, await store().query({ to: city, type: "app/*" }), (await readCity(store(), city)).state).listings;
  expect(listed.map((l: Listing) => [l.name, l.version, l.grants])).toEqual([["almanac", "0.1.0", { keys: { types: ["almanac/day"] } }]]);
  // Published at this version: it is no longer offered.
  await vi.waitFor(() => expect(text(draw("push.page"))).not.toContain("随 pol 来的应用"));
});

test("the workshop shows the apps that came with pol without anyone publishing them, and installs one with what it asks for", async () => {
  const page = await shows("workshop.page", "历书");
  // Its card names neither the version nor pol.
  expect(text(page)).not.toContain("0.1.0");
  expect(text(page)).not.toContain("随 pol");
  expect(Dialog.asked).toHaveLength(0);
  // The card's button installs it at once, with what it asks for: nothing more to agree to, no dialog (zumind 0150).
  click(page, "安装");
  const id = appId("pol", "almanac");
  await vi.waitFor(() =>
    expect(device.ctx.get("apps")?.installed(id)).toMatchObject({ version: "0.1.0", enabled: true, publisher: "pol" }),
  );
  expect(device.ctx.get("apps")?.installed(id)?.grants).toEqual({ keys: { types: ["almanac/day"] } });
  expect(device.ctx.get("apps")?.installed(id)?.error).toBeUndefined();
  expect(Dialog.asked).toHaveLength(0);
});

test("a device that opens no page of the workshop does not read the market by itself", async () => {
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(catalogReads).toBe(0);
});

describe("on a device whose page has the workshop follow from the start", () => {
  beforeAll(() => {
    followAfterMs = 50;
  });
  afterAll(() => {
    followAfterMs = 0;
  });

  test("the market is read a moment after the device is up, with no page of the workshop opened", async () => {
    await becomeResident();
    const deadline = Date.now() + 5_000;
    while (catalogReads === 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));
    expect(catalogReads).toBeGreaterThan(0);
  });
});

describe("on a device whose layer lists 出品's two record types as sensitive again", () => {
  beforeAll(() => {
    asking = true;
  });
  afterAll(() => {
    asking = false;
  });

  test("publishing asks in the kernel's dialog, with what 出品 says of the record being signed", async () => {
    await becomeResident();
    await publishMinutes();
    const asked = Dialog.asked.filter((x) => x.plugin === "app-push");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ plugin: "app-push", record: { type: "app/listing", key: "minutes" } });
    expect(asked[0]?.prompt).toMatchObject({ title: "发布会议纪要", yes: "签名并发布" });
  });

  test("when the person says no, nothing is written", async () => {
    await becomeResident();
    Dialog.answer = false;
    click(await shows("push.page", "你还没有发布应用"), "新应用");
    pick(draw("push.page"), "minutes-1.2.0.js", MINUTES);
    type(draw("push.page"), "名称", "会议纪要");
    click(draw("push.page"), "发布");
    await shows("push.page", "did not confirm app/listing");
    expect(await store().query({ to: city, type: "app/listing" })).toEqual([]);
  });

  test("withdrawing asks too, saying what it does", async () => {
    await becomeResident();
    await publishMinutes();
    click(draw("push.page"), "更多");
    click(draw("push.page"), "撤下");
    await shows("push.page", "已撤下");
    expect(Dialog.asked.at(-1)).toMatchObject({ record: { type: "app/withdrawal" }, prompt: { yes: "签名并撤下" } });
  });
});
