// The workshop end to end, both trees booted from their shipped profiles: the
// host (dev, operating an open city that loads no services) and the device
// with the workshop loaded through the loader. An app whose newer version asks
// for more than the person agreed to keeps running the version installed; the
// workshop says what more it asks for, in 已装 and on the app's page, and the
// one button there updates it. A service an app can do without does not stop
// it being installed in a city that has not loaded it. Each page has an
// address of its own, given by the shell, which here is FakeShell.

import { mkdtempSync, rmSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CityAppsApi } from "@pol/app-kit/views/city-apps";
import { type App, boot, type Layer } from "@pol/boot";
import { profiles } from "@pol/cli";
import {
  appId,
  deviceModules,
  LISTING_TYPE,
  type Listing,
  listingBody,
  marketOf,
  type RecordClient,
  readCity,
  type View,
  type ViewElement,
} from "@pol/device";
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
/** The page's catalogue of the apps that came with pol (market/dist), as the page serves it: empty unless a test fills it. */
let catalog: Server;
let served: Record<string, string | boolean | string[]>[] = [];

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
  const [hostPort, dirPort, catalogPort] = [await freePort(), await freePort(), await freePort()];
  served = [];
  catalog = createHttpServer((req, res) => {
    const name = /^\/market\/([a-z-]+)\.js$/.exec(req.url ?? "")?.[1];
    if (req.url === "/market/index.json") res.end(JSON.stringify(served));
    else if (name && served.some((entry) => entry.name === name)) res.end(bundle(["views"], {}));
    else res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => catalog.listen(catalogPort, "127.0.0.1", resolve));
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
      // A city whose name is in Latin letters, as Zuzalu ChiangMai's is.
      {
        op: "config",
        id: "app-workshop",
        config: { city, label: "Zuzalu ChiangMai", catalog: `http://127.0.0.1:${catalogPort}/market/index.json` },
      },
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
  await new Promise((resolve) => catalog.close(resolve));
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

const draw = (props: Readonly<Record<string, unknown>> = {}): View =>
  device.ctx
    .get("views")
    ?.draw("workshop.page", props)
    .map((d) => d.view) ?? [];

async function shows(wanted: string, props: () => Readonly<Record<string, unknown>> = () => ({})): Promise<View> {
  await vi.waitFor(() => expect(text(draw(props()))).toContain(wanted), { timeout: 4000 });
  return draw(props());
}

/**
 * The shell's side of the workshop's addresses (apps/web src/shell/workshop.ts), as a history of the paths after
 * /workshop/: `go` is a new entry, opened from the one before; `back` is a step back to it.
 */
class FakeShell {
  path = "";
  from: string | undefined;
  readonly went: string[] = [];
  private readonly entries: { path: string; from: string | undefined }[] = [];
  /** An address opened straight from a link: nothing before it. */
  open(path: string): void {
    this.path = path;
    this.from = undefined;
    this.entries.length = 0;
  }
  readonly props = (): Readonly<Record<string, unknown>> => ({
    path: this.path,
    from: this.from,
    go: (path: string) => {
      this.went.push(`go:${path}`);
      this.entries.push({ path: this.path, from: this.from });
      this.from = this.path;
      this.path = path;
    },
    back: () => {
      this.went.push("back");
      const before = this.entries.pop();
      if (before) ({ path: this.path, from: this.from } = before);
    },
  });
  draw = (): View => draw(this.props());
  shows = (wanted: string): Promise<View> => shows(wanted, this.props);
}

/** The element of `view` with this class whose text has `has` in it. */
const withClass = (view: View, cls: string, has = ""): ViewElement | undefined =>
  elements(view).find((e) => e.props.class === cls && text(e).includes(has));

/** The rows (.r) anywhere on the page. */
const allRows = (view: View): string[] =>
  elements(view)
    .filter((e) => typeof e.props.class === "string" && /^r( |$)/.test(e.props.class))
    .map(text);

/** Clicks the element whose own text is `label`; the last of them with `last`, as the card's button below the page's own. */
function click(view: View, label: string, last = false): void {
  const all = elements(view).filter((e) => e.props.onClick && text(e) === label);
  const target = last ? all.at(-1) : all[0];
  if (!target?.props.onClick) throw new Error(`nothing to click called ${label}: ${text(view)}`);
  target.props.onClick();
}

const button = (view: View, label: string): ViewElement | undefined => elements(view).find((e) => e.tag === "button" && text(e) === label);

/** The rows of the card on the page that asks to agree to a newer version. */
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
  await publish("aide", "助手", "0.1.1", bundle(["views"], {}), {});
  click(await shows("助手"), "安装");
  const id = appId(me, "aide");
  await vi.waitFor(() => expect(device.ctx.get("apps")?.installed(id)).toMatchObject({ version: "0.1.1", error: undefined }));
  withClass(draw(), "card", "助手")?.props.onClick?.();

  // One version: the page says it once, in its facts, with no 历史版本.
  expect(text(draw())).not.toContain("历史版本");
  expect(text(withClass(draw(), "facts"))).toContain("版本0.1.1");

  const thread = { data: { read: ["aide/thread"], write: ["aide/thread"] }, keys: { types: ["aide/share"] } };
  await publish("aide", "助手", "0.1.2", bundle(["views"], thread), thread);
  // The app's page, open as the market is read again: the line, only what is new, and one button.
  const page = await shows("新版本 0.1.2 多要了这些");
  const apps = device.ctx.get("apps");
  expect(apps?.installed(id)).toMatchObject({ version: "0.1.1", grants: {}, error: undefined });
  // What signing aide/share means, in V0.2's words (its lib/perm.js): a type of the app's own.
  expect(rows(page)).toEqual(["写入应用自身的记录 aide/share以你的身份", "读 aide/thread本机数据", "写 aide/thread本机数据"]);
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
  await publish("notes", "笔记", "1.0.0", bundle({ required: ["views"], optional: ["svc.llm"] }, {}), {}, ["llm"]);
  await publish("minutes", "会议纪要", "1.0.0", bundle(["views", "svc.llm"], {}), {}, ["llm"]);
  const browse = await shows("会议纪要");
  // Every app in one list: no categories to pick from.
  expect(withClass(browse, "chips")).toBeUndefined();
  const cards = elements(browse).filter((e) => e.props.class === "card");
  expect(cards).toHaveLength(2);
  const card = (title: string): string => text(cards.find((c) => text(c).includes(title)) as View);
  // A name in Latin letters put into a Chinese sentence is spaced from it (packages/ui i18n.js).
  expect(card("会议纪要")).toContain("本城未加载 llm");
  expect(card("会议纪要")).toContain("无法安装");
  expect(card("笔记")).not.toContain("本城未加载");

  // The app's page says which service it can do without, and its 安装 installs it with nothing more to agree to.
  (cards.find((c) => text(c).includes("笔记")) as ViewElement).props.onClick?.();
  const page = draw();
  expect(allRows(page)).toContain("可选服务 llm不可用");
  // No ID among the facts: it is code.
  expect(text(withClass(page, "facts"))).not.toContain("ID");
  expect(button(page, "安装")?.props.disabled).toBe(false);
  click(page, "安装");
  const id = appId(me, "notes");
  await vi.waitFor(() => expect(device.ctx.get("apps")?.installed(id)).toMatchObject({ version: "1.0.0", error: undefined }));
  // Installed, the app's page offers to open it, at the address the desktop's tile leads to.
  const opened = await shows("卸载");
  expect(elements(opened).find((e) => e.tag === "a" && text(e) === "打开")?.props.href).toBe(`/app/${id}`);
  // The city's name in Latin letters stands apart from the Chinese around it.
  expect(text(withClass(opened, "facts"))).toContain("Zuzalu ChiangMai 工坊");
  // Who published it is said once, under 作者, not again among the facts; when it was published is a fact.
  expect(text(opened).split("作者").length).toBe(2);
  expect(text(withClass(opened, "facts"))).toContain("更新刚刚");
  // With no longer description than its summary, the page says it once, under its name, with no 介绍.
  expect(text(opened).split("笔记的简介").length).toBe(2);
  expect(text(opened)).not.toContain("介绍");
});

test("each page of the workshop has an address of its own, and its way back returns to the list it was opened from", async () => {
  await publish("aide", "助手", "0.1.1", bundle(["views"], {}), {});
  const id = appId(me, "aide");
  const shell = new FakeShell();
  // A card opens the app's page at the app's address.
  withClass(await shell.shows("助手"), "card", "助手")?.props.onClick?.();
  expect(shell.went).toEqual([`go:app/${id}`]);
  const page = shell.draw();
  expect(button(page, "安装")).toBeDefined();
  expect(rows(page)).toEqual([]);
  // Its way back is a step back in history: the list comes back as it was left, where it was scrolled to.
  click(page, "工坊");
  expect(shell.went.at(-1)).toBe("back");
  expect(shell.path).toBe("");
  // The card's own button installs the app where it is (0150): the list stays, and no card asks to agree first.
  const moves = shell.went.length;
  click(shell.draw(), "安装");
  await vi.waitFor(() => expect(device.ctx.get("apps")?.installed(id)).toBeDefined());
  expect(shell.went.length).toBe(moves);
  expect(shell.path).toBe("");
  expect(withClass(shell.draw(), "confirm")).toBeUndefined();
  expect(text(withClass(shell.draw(), "card", "助手"))).toContain("已安装");

  // 已装 is an address too; a row there opens the app's page, whose way back returns to 已装.
  click(shell.draw(), "已装 1");
  expect(shell.went.at(-1)).toBe("go:installed");
  const installed = shell.draw();
  expect(text(withClass(installed, "item", "助手"))).toContain("0.1.1 · Zuzalu ChiangMai 工坊");
  click(installed, "助手0.1.1 · Zuzalu ChiangMai 工坊");
  expect(shell.path).toBe(`app/${id}`);
  click(shell.draw(), "工坊");
  expect(shell.path).toBe("installed");

  // Opened straight from a link, the way back moves to the list.
  shell.open(`app/${id}`);
  click(shell.draw(), "工坊");
  expect(shell.went.at(-1)).toBe("go:");
  // An address that names no app here says so.
  shell.open("app/nothing");
  expect(text(shell.draw())).toContain("工坊中没有此应用");
  shell.open("x07bb8043272d");
  expect(text(shell.draw())).toContain("工坊中没有此应用");
});

test("an app that came with pol is at its name, where V0.2's /kiln/<name> leads", async () => {
  served = [{ name: "events", title: "活动", summary: "城里的活动", version: "1.0.0", category: "活动", icon: "a-cal", color: "blue" }];
  const shell = new FakeShell();
  shell.open("events");
  const page = await shell.shows("城里的活动");
  // Each fact once: the version among the facts, and where it comes from, 内置应用. No person made it: no 作者, and
  // no pol, a word of the code's. It has no time of its own, so no 更新, and one version, so no 历史版本; it uses no
  // service, so no 服务 over nothing.
  expect(text(page).split("1.0.0").length).toBe(2);
  expect(text(withClass(page, "facts"))).toContain("版本1.0.0");
  expect(text(withClass(page, "facts"))).toContain("来源内置应用");
  expect(text(page)).not.toContain("作者");
  expect(text(page)).not.toContain("pol");
  expect(text(withClass(page, "facts"))).not.toContain("更新");
  expect(text(page)).not.toContain("历史版本");
  expect(text(page)).not.toContain("服务");
  // Its card in the list says neither the version nor pol.
  shell.open("");
  const card = text(withClass(shell.draw(), "card", "活动") ?? null);
  expect(card).not.toContain("1.0.0");
  expect(card).not.toContain("pol");
  // It leads to the same address.
  withClass(shell.draw(), "card", "活动")?.props.onClick?.();
  expect(shell.went).toEqual(["go:events"]);
  // Its ID is an address of it as well, as 出品 links to it.
  shell.open(`app/${appId("pol", "events")}`);
  expect(text(shell.draw())).toContain("城里的活动");
});

test("the app's page sums up what it may do in one line, the rows of it folded under that line", async () => {
  const pptx = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
  const grants = {
    keys: { types: ["memo/note", "ev/join", "memo/share"] },
    data: { read: ["memo/pref"], write: ["memo/pref", "memo/note"] },
    files: { write: ["image/*", pptx] },
  };
  await publish("memo", "备忘", "1.0.0", bundle({ required: ["views"], optional: ["svc.llm"] }, grants), grants, ["llm"]);
  const shell = new FakeShell();
  shell.open(`app/${appId(me, "memo")}`);
  // Four kinds of records, one of them sensitive as V0.2 judged it (signing up to events as the person); two kinds
  // of files. The services it uses stay open.
  const page = await shell.shows("备忘");
  expect(allRows(page)).toEqual(["可读写 4 类记录 · 1 类敏感 · 可存 2 类文件权限", "可选服务 llm不可用"]);
  withClass(page, "r sum key")?.props.onClick?.();
  expect(allRows(shell.draw())).toEqual([
    "可读写 4 类记录 · 1 类敏感 · 可存 2 类文件权限",
    // One line per sentence, in V0.2's words, the sensitive first; the types it covers after it.
    "以你的身份主办活动、报名、签到 ev/join敏感",
    "写入应用自身的记录 memo/note memo/share以你的身份",
    "读 memo/pref本机数据",
    "写 memo/pref本机数据",
    "写 memo/note本机数据",
    "存 image/*文件，先存本机再送到本城",
    `存 ${pptx}文件，先存本机再送到本城`,
    "可选服务 llm不可用",
  ]);
  // Another page and back: it opens folded again.
  click(shell.draw(), "工坊");
  expect(text(shell.draw())).toContain("浏览");
  shell.open(`app/${appId(me, "memo")}`);
  expect(allRows(shell.draw())).toHaveLength(2);
});

test("已装 folds what came with pol under one row, 系统; their names are in the person's words, their IDs code", async () => {
  const shell = new FakeShell();
  shell.open("installed");
  const page = await shell.shows("系统");
  const shipped = device.ctx.get("apps")?.shipped() ?? [];
  expect(shipped.length).toBeGreaterThan(5);
  // One row in people's words: not how many parts it has, and no pol.
  // (Here one part is not running, the upgrade's, which this tree does not load; the row says so.)
  expect(text(withClass(page, "item fold"))).toBe("系统没有运行");
  expect(text(page)).not.toContain("pol");
  expect(text(page)).not.toContain("插槽");
  withClass(page, "item fold")?.props.onClick?.();
  const open = shell.draw();
  const views = withClass(open, "item", "插槽");
  expect(elements(views ?? null).find((e) => e.tag === "code")).toMatchObject({ children: ["views"] });
  // No two parts share a name, and none that runs is named by its package (one that did not load has said nothing).
  const names = elements(open)
    .filter((e) => e.tag === "b")
    .map((e) => text(e));
  const parts = names.slice(names.indexOf("系统") + 1);
  expect(parts.length).toBe(shipped.length);
  expect(new Set(parts).size).toBe(parts.length);
  expect(parts.filter((n, i) => shipped[i]?.running && n.includes("/"))).toEqual([]);
  // Its page is an address under 已装, and its way back returns there; it says what the part does in people's words.
  click(open, text(elements(views ?? null).find((e) => e.props.onClick) ?? null));
  expect(shell.path).toBe("installed/views");
  expect(text(withClass(shell.draw(), "tagline"))).toBe("应用在页面上放置内容的位置");
  click(shell.draw(), "已装");
  expect(shell.path).toBe("installed");
  expect(text(shell.draw())).toContain("插槽");
});

test("an app that comes with pol as a default is the city's default until the city says it is not", async () => {
  served = [
    {
      name: "events",
      title: "活动",
      summary: "城里的活动",
      version: "1.0.0",
      category: "活动",
      icon: "a-cal",
      color: "blue",
      default: true,
    },
    { name: "clock", title: "水钟", summary: "只存在本机", version: "1.0.0", category: "工具", icon: "a-sheet", color: "blue" },
  ];
  const shell = new FakeShell();
  shell.open("");
  await shell.shows("城里的活动");
  await vi.waitFor(() => expect(text(withClass(shell.draw(), "card", "活动"))).toContain("本城默认"));
  expect(text(withClass(shell.draw(), "card", "水钟"))).not.toContain("本城默认");
  // Nothing was signed for it, and the device installed it as a default.
  const events = appId("pol", "events");
  await vi.waitFor(() => expect(device.ctx.get("apps")?.installed(events)?.byDefault).toBe(true), { timeout: 4000 });
  expect(await store().query({ to: city, type: "app/default" })).toEqual([]);
});

test("an app pol published that the page's catalogue no longer lists goes from the device once the workshop reads it, as no choice of the person's", async () => {
  const apps = device.ctx.get("apps");
  const shippedOnce = (name: string, title: string): Listing => ({
    id: appId("pol", name),
    cid: `cid-${name}`,
    publisher: "pol",
    name,
    title,
    summary: "",
    version: "0.1.0",
    notes: "",
    code: bundle(["views"], {}),
    grants: {},
    services: [],
    category: "工具",
    icon: "a-sheet",
    color: "blue",
    for: [],
    desk: true,
    at: 0,
  });
  // Before pol stopped shipping them (zumind 0167): 睡眠 came as a default, 友人 the person installed.
  await apps?.install(shippedOnce("sleep", "睡眠"), city, {}, true);
  await apps?.install(shippedOnce("friends", "友人"), city, {});
  const choices = apps?.choices();
  served = [
    {
      name: "events",
      title: "活动",
      summary: "城里的活动",
      version: "1.0.0",
      category: "活动",
      icon: "a-cal",
      color: "blue",
      default: true,
    },
  ];
  const shell = new FakeShell();
  shell.open("");
  await shell.shows("城里的活动");
  await vi.waitFor(() => expect(apps?.installed(appId("pol", "events"))).toBeDefined(), { timeout: 4000 });
  expect(apps?.installed(appId("pol", "sleep"))).toBeUndefined();
  expect(apps?.installed(appId("pol", "friends"))).toBeUndefined();
  expect(apps?.choices()).toEqual(choices);
  click(shell.draw(), "已装 1");
  expect(text(shell.draw())).not.toContain("睡眠");
  expect(text(shell.draw())).not.toContain("友人");
});

test("the apps for the people who run the city are not offered to anyone else, as in V0.2: their catalogue entry says whom they are for", async () => {
  const office = { category: "工具", icon: "a-sheet", color: "blue" };
  served = [
    { name: "embassy", title: "大使馆", summary: "城的职务", version: "1.0.0", ...office, for: ["coordinator", "inviter"] },
    { name: "echo", title: "回声", summary: "活动的统计", version: "1.0.0", ...office, for: ["coordinator"] },
    { name: "events", title: "活动", summary: "城里的活动", version: "1.0.0", category: "活动", icon: "a-cal", color: "blue" },
  ];
  const shell = new FakeShell();
  shell.open("");
  // A resident with no office: 活动 is offered; 大使馆 and 回声 are not, in the list or by a search for them.
  await shell.shows("城里的活动");
  expect(text(shell.draw())).not.toContain("大使馆");
  expect(text(shell.draw())).not.toContain("回声");
});

test("大使馆's 本城的应用 gets every app in the city's workshop with whether the city installs it for everyone; only a coordinator turns them", async () => {
  served = [
    {
      name: "events",
      title: "活动",
      summary: "城里的活动",
      version: "1.0.0",
      category: "活动",
      icon: "a-cal",
      color: "blue",
      default: true,
    },
    { name: "clock", title: "水钟", summary: "只存在本机", version: "1.0.0", category: "工具", icon: "a-sheet", color: "blue" },
  ];
  const shell = new FakeShell();
  shell.open("");
  await shell.shows("城里的活动");
  const shown = device.ctx
    .get("views")
    ?.shown()
    .find((x) => x.view === "city-apps.list");
  const api = shown?.api as CityAppsApi;
  await vi.waitFor(() =>
    expect(api.apps().map((a) => [a.title, a.byDefault, a.down])).toEqual(
      expect.arrayContaining([
        ["活动", true, false],
        ["水钟", false, false],
      ]),
    ),
  );
  // The person here holds no coordinator's office.
  expect(api.coordinator()).toBe(false);
  // The workshop itself offers no way to turn them to someone who holds no coordinator's office.
  expect(text(shell.draw())).not.toContain("在大使馆管理");
});

test("已装 counts and groups the rows its list shows: not the apps for the city's offices, and by what the city installs for everyone now", async () => {
  served = [
    {
      name: "events",
      title: "活动",
      summary: "城里的活动",
      version: "1.0.0",
      category: "活动",
      icon: "a-cal",
      color: "blue",
      default: true,
    },
    {
      name: "embassy",
      title: "大使馆",
      summary: "城的职务",
      version: "1.0.0",
      category: "工具",
      icon: "a-sheet",
      color: "blue",
      default: true,
      for: ["coordinator"],
    },
  ];
  await publish("aide", "助手", "0.1.1", bundle(["views"], {}), {});
  const shell = new FakeShell();
  shell.open("");
  await shell.shows("助手");
  const apps = device.ctx.get("apps");
  await vi.waitFor(() => expect(apps?.installed(appId("pol", "embassy"))).toBeDefined(), { timeout: 4000 });
  await vi.waitFor(() => expect(apps?.installed(appId("pol", "events"))).toBeDefined(), { timeout: 4000 });
  // 助手 came as one of the city's defaults once; the city does not install it for everyone now.
  const market = marketOf(city, await store().query({ to: city, type: "app/*" }), (await readCity(store(), city)).state);
  const aide = market.listings.find((l) => l.name === "aide");
  if (!aide) throw new Error("no listing for 助手");
  await apps?.install(aide, city, aide.grants, true);
  expect(apps?.installed(aide.id)?.byDefault).toBe(true);

  // 大使馆 is installed and not listed to this resident: 已装 counts the two it lists.
  expect(text(withClass(shell.draw(), "toolbar"))).toContain("已装 2");
  click(shell.draw(), "已装 2");
  const installed = shell.draw();
  expect(text(installed)).not.toContain("大使馆");
  expect(text(withClass(installed, "group", "本城默认"))).toContain("活动");
  expect(text(withClass(installed, "group", "本城默认"))).not.toContain("助手");
  expect(text(withClass(installed, "group", "自行安装"))).toContain("助手");
});

test("a card names its publisher as their card does, or no one: never a piece of their DID", async () => {
  await publish("cast", "播客", "1.0.0", bundle(["views"], {}), {});
  const byline = (): string =>
    text(withClass(draw(), "card", "播客")?.children.find((c) => (c as ViewElement)?.props?.class === "by") ?? null);
  await shows("播客");
  // No card yet: when it was published, and nothing of who.
  expect(byline()).not.toContain("did:");
  expect(byline()).not.toContain("·");
  await granted(["site/card"], (s) => s.write({ type: "site/card", key: "card", to: city, body: { name: "阿明", bio: "", links: [] } }));
  // The name is read once a page asks, and the card is drawn with it from then on.
  await vi.waitFor(() => expect(byline()).toMatch(/^阿明 · /), { timeout: 4000 });
  // The search finds the app by the publisher's name.
  const search = elements(draw()).find((e) => e.tag === "input" && e.props.onInput);
  search?.props.onInput?.("阿明");
  expect(text(draw())).toContain("播客");
});

test("an app's page says its services and its author in people's words: 播客订阅 for feed, the author's name from their card", async () => {
  await granted(["site/card"], (s) => s.write({ type: "site/card", key: "card", to: city, body: { name: "阿明", bio: "", links: [] } }));
  await publish("cast", "播客", "1.0.0", bundle({ required: ["views"], optional: ["svc.feed"] }, {}), {}, ["feed"]);
  const shell = new FakeShell();
  shell.open(`app/${appId(me, "cast")}`);
  const page = await shell.shows("播客订阅");
  expect(allRows(page)).toEqual(["可选服务 播客订阅不可用"]);
  await vi.waitFor(() => expect(text(withClass(shell.draw(), "maker"))).toContain("阿明"));
  expect(text(withClass(shell.draw(), "maker"))).not.toContain("did:");
});
