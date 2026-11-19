// 出品 (push; zumind 0133, 0135): where a resident publishes their apps to the
// city's workshop, releases new versions, changes an app's name, summary,
// category and icon, and withdraws them. It writes
// app/listing and app/withdrawal records; the workshop reads them and
// publishes nothing itself, and neither package imports the other. What an
// app needs, services and record types, is read from its code (0135), not
// typed in. Only residents publish (0124); a coordinator's takedown and
// default install stay on the workshop's app page (0123). It follows the
// approved design (apps/web/design/push-ui.html). It belongs to the boot
// group, so it runs with its real ctx (0132), and draws through push.page.

import { field, fields } from "@pol/boot/config";
import {
  APP_ART,
  APP_ICONS,
  type Audience,
  appId,
  CATEGORIES,
  type City,
  COLORS,
  isPicture,
  LISTING_TYPE,
  type Listing,
  listingBody,
  type Manifest,
  manifestOf,
  marketOf,
  type PickedFile,
  type PublishedApp,
  type PublishedStatus,
  publishedBy,
  RESERVED_NAMES,
  type RecordAccess,
  readCity,
  recordAccess,
  SHORT_NAME,
  type View,
  v,
  WITHDRAWAL_TYPE,
  withdrawalBody,
} from "@pol/device";
import { describe } from "@pol/ui/perm";
import { domain, fmt } from "@pol/ui/words";
import type { Context } from "cordis";
import pkg from "../package.json" with { type: "json" };

export const name = "app-push";
export const about = { title: "出品", summary: "发布自己的应用、发新版本、撤下", version: pkg.version, home: "/push" };
export const inject = ["slots", "store", "projections", "services", "keys"];

export interface Config {
  /** The city this device lives in. */
  readonly city: string;
  /** Its name, as people say it. */
  readonly label: string;
  /** How long, in milliseconds, what was read from the city is drawn before it is read again. */
  readonly refresh: number;
  /** Where the page serves the apps that came with pol (market/dist): the address of its index.json; empty when it serves none. */
  readonly catalog: string;
}

/** One app that came with pol, as the catalogue lists it; its code is beside the index, at <name>.js. */
interface Shipped {
  readonly name: string;
  readonly title: string;
  readonly summary: string;
  readonly version: string;
  readonly category: string;
  readonly icon: string;
  readonly color: string;
  /** Whom it is for, from its package.json (scripts/check-market.ts holds it to AUDIENCES). */
  readonly for?: readonly Audience[];
  /** False for an app with no tile. */
  readonly desk?: boolean;
}

export const Config = fields<Config>({
  city: field.string(""),
  label: field.string("本城"),
  refresh: field.integer(0, 3_600_000, 10_000),
  catalog: field.string(""),
});

// The page's words (packages/ui words.ts): V0.2's sentences in their domains, so their translations apply; pol's own in pol-push.
const tPol = domain("pol-push");
const tKiln = domain("kiln");
const tKernel = domain("kernel");
const tEmbassy = domain("embassy");
const tGarden = domain("garden");
const tIdentity = domain("identity");
const tEvents = domain("events");
const tHall = domain("hall");
const tOs = domain("os");
const tHealth = domain("health");
const tEcho = domain("echo");
const tPodcast = domain("podcast");
// The workshop's words for the same rows (服务, 以你的身份, 本机数据), so the two pages say them alike.
const tWorkshop = domain("pol-workshop");
const tServices = domain("pol-services");
/** V0.2's 无 for an empty fact. */
const NONE = { $ctx: "事实的一项：没有担任任何角色" } as const;
const CATEGORY = { $ctx: "应用的分类" } as const;

/** The longest summary the workshop's card shows whole: the form holds a summary to it; the record has no limit. */
const SUMMARY_MAX = 40;

export class PushError extends Error {
  override name = "PushError";
}

/** An app file as read: its text, and what its manifest says or why it could not be read. */
interface Code {
  readonly file: string;
  readonly size: number;
  readonly text: string;
  readonly manifest: Manifest | undefined;
  readonly error: string | undefined;
}

/** The parts of a listing the person writes, as the form holds them. */
interface Details {
  title: string;
  summary: string;
  category: string;
  version: string;
  color: string;
  icon: string;
}

interface NewDraft extends Details {
  code: Code | undefined;
  name: string;
  error: string | undefined;
}

/** A change to a published app: its details, a new version, or both. */
interface EditDraft extends Details {
  readonly app: string;
  /** A new file the person picked; undefined keeps the code of the current version. */
  code: Code | undefined;
  notes: string;
  error: string | undefined;
}

type Screen =
  | { readonly kind: "list" }
  | { readonly kind: "new"; readonly draft: NewDraft }
  | { readonly kind: "app"; readonly id: string; more: boolean; error: string | undefined }
  | { readonly kind: "edit"; readonly draft: EditDraft };

/** What a publish writes: one version of one app. */
export interface Release {
  readonly name: string;
  readonly title: string;
  readonly summary: string;
  readonly version: string;
  readonly notes: string;
  readonly code: string;
  readonly manifest: Manifest;
  readonly category: string;
  readonly icon: string;
  readonly color: string;
  /** Whom it is for; a new version of a listing keeps what the last one said. Absent: everyone. */
  readonly for?: readonly Audience[];
  /** False for an app with no tile; absent: a tile. */
  readonly desk?: boolean;
}

const STATUS: Readonly<Record<PublishedStatus, { readonly text: () => string; readonly cls: string }>> = {
  published: { text: () => tPol("已发布"), cls: "tag on" },
  takenDown: { text: () => tKiln("已在本城下架"), cls: "tag down" },
  withdrawn: { text: () => tPol("已撤下"), cls: "tag off" },
};

export function apply(ctx: Context, config: Config): void {
  const city = config.city;
  let screen: Screen = { kind: "list" };
  let town: City | undefined;
  let mine: PublishedApp[] = [];
  let loading = false;
  let loadedAt = 0;
  let error: string | undefined;
  let shipped: Shipped[] = [];
  let shippedError: string | undefined;
  /** The app being published from the catalogue now, or "*" for all of them. */
  let shipping: string | undefined;
  /** The name on the person's own card in the city (site/card, key "card"), as the workshop says who published; empty while they have none. */
  let myName = "";

  // A read or a signature may finish after the plugin is unloaded: then there is nothing to draw.
  let live = true;
  ctx.effect(
    () => () => {
      live = false;
    },
    "push redraw",
  );
  const redraw = (): void => {
    if (live) ctx.slots.refresh();
  };
  // What follows from the text in a field (a count, whether a name is free, the publish button, the preview) is
  // drawn as the person types: the renderer draws again only after a click, so the page asks. A moment later,
  // not inside the keystroke: the field is replaced by the redraw, and the browser finishes the keystroke first.
  let typing: ReturnType<typeof setTimeout> | undefined;
  const typed = (): void => {
    typing ??= setTimeout(() => {
      typing = undefined;
      redraw();
    }, 0);
  };
  ctx.effect(() => () => clearTimeout(typing), "push typing");
  const me = (): string | undefined => ctx.get("keys")?.did();
  const isResident = (): boolean => {
    const did = me();
    return did !== undefined && (town?.state.residents.has(did) ?? false);
  };
  const app = (id: string): PublishedApp | undefined => mine.find((a) => a.id === id);
  const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));
  // The default label is the source word 本城, said in the person's words; a city's own name is said as it is.
  const here = (): string => (config.label === "本城" ? tPol("本城") : config.label);
  // Who signs, in the dialog: the person by the name on their card; the short form of the DID while they have none.
  const signer = (did: string): string => (did === me() && myName) || short(did);

  // The city's app/* records as they stand, and the history of its listings, for the versions.
  if (city) {
    ctx.projections.define("current", { query: { to: city, type: "app/*" }, fold: (records) => records });
    ctx.projections.define("history", { query: { to: city, type: LISTING_TYPE, all: true }, fold: (records) => records });
  }
  // A record of the city that changes on this device (written here, or arrived from the city's host) is
  // read at the next draw, and the page is drawn a moment after the last of them.
  let due: ReturnType<typeof setTimeout> | undefined;
  ctx.on("store/changed", (header) => {
    if (header.to !== city) return;
    loadedAt = 0;
    due ??= setTimeout(() => {
      due = undefined;
      redraw();
    }, 150);
  });
  ctx.effect(() => () => clearTimeout(due), "push follow");

  async function load(): Promise<void> {
    if (!city) return;
    loading = true;
    redraw();
    try {
      type Held = Parameters<typeof marketOf>[1];
      const [current, history, read] = await Promise.all([
        ctx.projections.value<Held>("current"),
        ctx.projections.value<Held>("history"),
        readCity(ctx.store, city),
      ]);
      town = read;
      const did = me();
      mine = did ? publishedBy(did, history, marketOf(city, current, read.state)) : [];
      myName = did ? await nameOn(did) : "";
      error = undefined;
      if (config.catalog && shipped.length === 0) shipped = await readCatalog().catch(() => []);
    } catch (err) {
      error = message(err);
    } finally {
      loading = false;
      loadedAt = Date.now();
      redraw();
    }
  }

  /**
   * The name on a person's own card in the city (site/card, key "card", as 园地 writes it); empty while they
   * have none. The card a city keeps from someone's V0.2 identity is not read here.
   */
  async function nameOn(did: string): Promise<string> {
    const cards = await ctx.store.query({ to: city, by: did, type: "site/card", key: "card" });
    const name = cards.find((c) => c.header.by === did)?.body?.name;
    return typeof name === "string" ? name.trim() : "";
  }

  // What the person's dialog says of the two record types 出品 owns (zumind
  // 0137): read from the record and body being signed, whoever asks. The
  // shipped device does not ask for these (zumind 0142); this is for a device
  // whose layer lists them as sensitive again.
  const word = (body: Readonly<Record<string, unknown>> | undefined, field: string): string => {
    const value = body?.[field];
    if (typeof value !== "string") throw new PushError(`the record has no ${field}`);
    return value;
  };
  ctx.keys.describe(LISTING_TYPE, (record, body) => ({
    title: tPol("发布{title}", { title: word(body, "title") }),
    rows: [
      [tEmbassy("签名"), signer(record.by)],
      [tKiln("版本"), word(body, "version")],
      [tPol("应用文件"), fmt.bytes(bytesOf(word(body, "code")))],
      [tPol("可见"), tPol("{city}工坊，立即", { city: here() })],
    ],
    yes: tPol("签名并发布"),
  }));
  ctx.keys.describe(WITHDRAWAL_TYPE, (record, body) => {
    const latest = app(word(body, "app"))?.latest;
    if (!latest) throw new PushError(`no app ${word(body, "app")} of yours is in ${city}`);
    return body?.ok === false
      ? {
          title: tPol("重新发布{title}", { title: latest.title }),
          rows: [
            [tEmbassy("签名"), signer(record.by)],
            [tKiln("版本"), latest.version],
            [tPol("可见"), tPol("{city}工坊，立即", { city: here() })],
          ],
          yes: tPol("签名并发布"),
        }
      : {
          title: tPol("撤下{title}", { title: latest.title }),
          rows: [
            [tEmbassy("签名"), signer(record.by)],
            [tKiln("工坊"), tPol("不再显示")],
            [tPol("已安装者"), tPol("照常使用，不再更新")],
          ],
          yes: tPol("签名并撤下"),
        };
  });

  // ---- the operations: each decides here, whatever the page shows ----

  /**
   * Publishes the first version of an app, or a new version of one this person published. A listing always carries
   * code (market.ts): written again with the current version's code and number, it changes only the app's details
   * (name, summary, category, icon), and devices that have the app show them (apps.follow).
   */
  async function publish(release: Release, first: boolean): Promise<void> {
    const did = me();
    if (!did) throw new PushError("no identity is unlocked on this device");
    await load();
    if (!isResident()) throw new PushError(`only residents of ${city} publish to its workshop`);
    if (!SHORT_NAME.test(release.name)) throw new PushError(`not a short name: ${release.name}`);
    // An app published under a reserved name before the list had it keeps its versions coming, at /app/<ID>.
    if (first && RESERVED_NAMES.has(release.name)) throw new PushError(`${release.name} is an address of the page's own`);
    if (!release.title.trim()) throw new PushError("an app has a name");
    if (!release.version.trim()) throw new PushError("a version has a number");
    const existing = app(appId(did, release.name));
    if (first && existing) throw new PushError(`${release.name} is published already; publish a new version of it`);
    if (!first) {
      if (!existing) throw new PushError(`${release.name} is not published`);
      if (existing.status === "takenDown") throw new PushError(`${city} took ${release.name} down`);
      if (existing.status === "withdrawn") throw new PushError(`${release.name} is withdrawn`);
      const details = release.version.trim() === existing.latest.version && release.code === existing.latest.code;
      if (!details && existing.versions.some((x) => x.version === release.version.trim()))
        throw new PushError(`${release.version} is published already`);
    }
    const body = listingBody({
      name: release.name,
      title: release.title.trim(),
      summary: release.summary.trim(),
      version: release.version.trim(),
      notes: release.notes.trim(),
      code: release.code,
      grants: release.manifest.grants,
      services: release.manifest.services,
      category: release.category,
      icon: release.icon,
      color: release.color,
      ...(release.for ? { for: release.for } : {}),
      ...(release.desk === false ? { desk: false } : {}),
    });
    await ctx.store.write({ type: LISTING_TYPE, key: release.name, to: city, body });
    await load();
  }

  // ---- the apps that came with pol: the same publish, with the code read from the page's own catalogue ----

  async function readCatalog(): Promise<Shipped[]> {
    const res = await fetch(config.catalog);
    if (!res.ok) return [];
    const list: unknown = await res.json();
    if (!Array.isArray(list)) return [];
    return list.filter(
      (x): x is Shipped =>
        x !== null &&
        typeof x === "object" &&
        ["name", "title", "summary", "version", "category", "icon", "color"].every((k) => typeof x[k] === "string"),
    );
  }

  /** Whether this person's workshop has this version of a shipped app: not yet, an older one, or this one. */
  function shippedState(entry: Shipped): "new" | "update" | "same" | "blocked" {
    const did = me();
    const existing = did ? app(appId(did, entry.name)) : undefined;
    if (!existing) return "new";
    if (existing.status !== "published") return "blocked";
    return existing.versions.some((x) => x.version === entry.version) ? "same" : "update";
  }

  async function publishShipped(entry: Shipped): Promise<void> {
    const state = shippedState(entry);
    if (state === "same" || state === "blocked") return;
    const res = await fetch(new URL(`${entry.name}.js`, new URL(config.catalog, globalThis.location?.href)));
    if (!res.ok) throw new PushError(`the page has no code for ${entry.name}`);
    const code = await res.text();
    await publish({ ...entry, notes: "", code, manifest: manifestOf(code) }, state === "new");
  }

  /** Withdraws an app from the workshop, or puts it back: devices that have it keep it either way. */
  async function withdraw(id: string, ok: boolean): Promise<void> {
    const did = me();
    if (!did) throw new PushError("no identity is unlocked on this device");
    await load();
    const target = app(id);
    if (!target) throw new PushError(`no app ${id} of yours is in ${city}`);
    if (target.status === "takenDown") throw new PushError(`${city} took ${target.name} down`);
    if ((target.status === "withdrawn") === ok) return;
    await ctx.store.write({ type: WITHDRAWAL_TYPE, key: target.name, to: city, body: withdrawalBody(did, target.name, ok) });
    await load();
  }

  async function act(fn: () => Promise<unknown>, onError: (text: string) => void): Promise<void> {
    try {
      await fn();
    } catch (err) {
      onError(message(err));
    }
    redraw();
  }

  // ---- reading an app file ----

  function readCode(file: PickedFile): Code {
    const base = { file: file.name, size: file.size, text: file.text };
    try {
      return { ...base, manifest: manifestOf(file.text), error: undefined };
    } catch {
      return { ...base, manifest: undefined, error: tPol("这不是 pol 应用文件。请选择打包好的应用文件（.js）。") };
    }
  }

  const activeServices = (): Set<string> =>
    new Set(
      ctx.services
        .list()
        .filter((x) => x.active !== undefined)
        .map((x) => x.name),
    );

  // ---- views ----

  const icon = (n: string, cls?: string): View => v("icon", { name: n, ...(cls ? { class: cls } : {}) });
  // A picture stands on its own ground (the page's art); an icon on the listing's color.
  const appIcon = (l: { icon: string; color: string }, size = ""): View =>
    v("span", { class: `ic ${size} ${isPicture(l.icon) ? `pic ${l.icon}` : l.color}`.replace(/ +/g, " ").trim() }, icon(l.icon));
  const err = (text: string | undefined): View => text && v("div", { class: "err" }, icon("i-alert"), text);
  const tag = (status: PublishedStatus): View => v("span", { class: STATUS[status].cls }, STATUS[status].text());
  const crumb = (text: string, back: () => void): View => v("div", { class: "crumb", onClick: back }, icon("i-left"), text);
  const toList = (): void => {
    screen = { kind: "list" };
  };
  const caption = (text: string): View => v("span", { class: "cap" }, text);
  /**
   * One input under its caption: the two in one label, so the caption names the input. What goes under it stands
   * outside the label, in a plain div, since push.css's `.fld > label` would draw a label there as a caption.
   */
  const field = (label: string, box: View, under?: View): View => {
    const named = v("label", { class: "fld" }, caption(label), box);
    return under === undefined ? named : v("div", { class: "fld" }, v("div", {}, named), under);
  };
  /** A set of choices, or rows to read, under a caption: no one input for the caption to name. */
  const group = (label: string, ...children: View[]): View => v("div", { class: "fld" }, caption(label), ...children);
  /** Where an installed app's pages are: /<short name>/… on the city's page (apps/web shell/addresses.ts). */
  const addressOf = (name: string): string => `${globalThis.location?.host ?? ""}/${name}`;
  // The workshop's categories are kept as written (market.ts CATEGORIES) and said in the person's words.
  const categoryWord = (c: string): string => {
    switch (c) {
      case "活动":
        return tPol("活动", CATEGORY);
      case "记录":
        return tPol("记录", CATEGORY);
      case "AI":
        return tPol("AI", CATEGORY);
      case "空间":
        return tPol("空间", CATEGORY);
      case "工具":
        return tPol("工具", CATEGORY);
      default:
        return c;
    }
  };

  function list(): View {
    const resident = isResident();
    // The empty states carry their own 新应用 button.
    const head = v(
      "div",
      { class: "bar" },
      v("div", { class: "apptitle" }, tPol("出品")),
      v(
        "div",
        { class: "acts" },
        v("span", { class: "where" }, v("span", { class: "crest" }), here()),
        resident && mine.length > 0 && v("button", { class: "btn accent", onClick: () => openNew() }, icon("i-plus"), tPol("新应用")),
      ),
    );
    if (!resident && town) return [head, empty(tGarden("仅{city}居民可发布", { city: here() }), false)];
    if (mine.length === 0)
      return [head, err(error), loading || !town ? v("p", { class: "empty" }, "…") : empty(tPol("你还没有发布应用"), true), shippedList()];
    return [
      head,
      err(error),
      v(
        "div",
        { class: "list" },
        v(
          "div",
          { class: "li head" },
          v("span", {}),
          v("span", {}, tHall("应用")),
          v("span", {}, tKiln("版本")),
          v("span", {}, tPol("更新")),
          v("span", {}, tEvents("状态")),
          v("span", {}),
        ),
        mine.map((a) =>
          v(
            "div",
            {
              class: "li",
              onClick: () => {
                screen = { kind: "app", id: a.id, more: false, error: undefined };
              },
            },
            appIcon(a.latest, "sm"),
            v("div", {}, v("b", {}, a.latest.title), v("div", { class: "sn" }, a.name)),
            v("span", { class: "ver" }, a.latest.version),
            v("span", { class: "when" }, fmt.ago(a.latest.at)),
            tag(a.status),
            v("span", { class: "go" }, icon("i-right")),
          ),
        ),
      ),
      shippedList(),
    ];
  }

  /** The apps that came with pol and are not in this person's workshop at this version, each with its way in. */
  function shippedList(): View {
    const waiting = shipped.filter((entry) => ["new", "update"].includes(shippedState(entry)));
    if (!isResident() || waiting.length === 0) return null;
    const run = (name: string, work: () => Promise<void>): void => {
      shipping = name;
      shippedError = undefined;
      void act(work, (text) => {
        shippedError = text;
      }).then(() => {
        shipping = undefined;
        redraw();
      });
    };
    return [
      v(
        "div",
        { class: "bar sub" },
        v("div", { class: "apptitle" }, tPol("随 pol 来的应用")),
        v(
          "div",
          { class: "acts" },
          v(
            "button",
            {
              class: "btn",
              disabled: shipping !== undefined,
              onClick: () =>
                run("*", async () => {
                  for (const entry of waiting) await publishShipped(entry);
                }),
            },
            tPol("全部发布（{n, number}）", { n: waiting.length }),
          ),
        ),
      ),
      err(shippedError),
      v(
        "div",
        { class: "list" },
        waiting.map((entry) =>
          v(
            "div",
            { class: "li" },
            appIcon(entry, "sm"),
            v("div", {}, v("b", {}, entry.title), v("div", { class: "sn" }, entry.summary)),
            v("span", { class: "ver" }, entry.version),
            v("span", { class: "when" }, entry.name),
            v("span", { class: "tag off" }, shippedState(entry) === "update" ? tOs("有新版本") : tGarden("未发布")),
            v(
              "button",
              { class: "btn", disabled: shipping !== undefined, onClick: () => run(entry.name, () => publishShipped(entry)) },
              shipping === entry.name ? "…" : shippedState(entry) === "update" ? tKiln("更新", { $ctx: "按钮：装上新版" }) : tKiln("发布"),
            ),
          ),
        ),
      ),
    ];
  }

  function empty(text: string, can: boolean): View {
    return v(
      "div",
      { class: "empty" },
      v("b", {}, text),
      v("button", { class: can ? "btn accent" : "btn", disabled: !can, onClick: () => openNew() }, icon("i-plus"), tPol("新应用")),
    );
  }

  function openNew(): void {
    if (!isResident()) return;
    screen = {
      kind: "new",
      draft: {
        code: undefined,
        title: "",
        name: "",
        summary: "",
        category: "工具",
        version: "0.1.0",
        color: "blue",
        icon: "a-sheet",
        error: undefined,
      },
    };
  }

  /**
   * The app file box: pick one, or the one picked, with what went wrong reading it. `current` is what it says
   * before a file is picked, for a published app whose current code is kept unless another file is picked.
   */
  function codeBox(code: Code | undefined, onPick: (code: Code) => void, current?: { version: string; size: number }): View {
    const input = v("input", { type: "file", accept: ".js,.mjs,.cjs,text/javascript", onFile: (file) => onPick(readCode(file)) });
    const shown = code
      ? v("div", {}, v("b", {}, code.file), code.error ? err(code.error) : v("div", { class: "sub" }, fmt.bytes(code.size)))
      : current
        ? v(
            "div",
            {},
            v("b", {}, tPol("当前版本的应用文件")),
            v("div", { class: "sub" }, `${current.version} · ${fmt.bytes(current.size)}`),
          )
        : v("div", {}, v("b", {}, tPol("选择应用文件")));
    return v(
      "label",
      { class: "file" },
      v("span", { class: "fi" }, icon("i-file")),
      shown,
      v("span", { class: "btn sm" }, code || current ? tHealth("更换") : tEcho("选择")),
      input,
    );
  }

  /** A city service as people call it, as the workshop says it (the two share no code). */
  function serviceTitle(svc: string): string {
    switch (svc) {
      case "ai":
        return "AI";
      case "stt":
        return tServices("语音转写");
      case "link":
        return tServices("链接预览");
      case "geo":
        return tServices("地点");
      case "feed":
        return tServices("播客订阅");
      case "sola":
        return "Social Layer";
      default:
        return svc;
    }
  }

  function serviceRows(services: readonly string[], added = false): View[] {
    const active = activeServices();
    return services.map((svc) =>
      v(
        "div",
        { class: "r" },
        v("span", { class: "ico" }, icon("i-spark")),
        v("span", { class: "what" }, added ? [tPol("新增服务"), " "] : null, serviceTitle(svc)),
        active.has(svc) ? v("span", { class: "who ok" }, tPol("本城可用")) : v("span", { class: "who bad" }, tPol("本城未加载")),
      ),
    );
  }

  /**
   * What an app does with records, as V0.2 said it (lib/perm.js, as the workshop says it): one row per sentence,
   * the record types it covers after it, small. Signing as the person comes first, the sensitive kinds marked;
   * reading and writing are of the data on this device. `added`: the rows say what a new version adds.
   */
  function recordRows(access: readonly RecordAccess[], added = false): View[] {
    type Mode = "sign" | "read" | "write";
    const lines = new Map<string, { mode: Mode; text: string; hot: boolean; types: string[] }>();
    const put = (mode: Mode, type: string): void => {
      const said = describe(type, mode === "read" ? "read" : "write");
      const key = `${mode}\u0000${said.text}`;
      const had = lines.get(key);
      lines.set(key, {
        mode,
        text: said.text,
        hot: (had?.hot ?? false) || (mode === "sign" && said.hot),
        types: [...(had?.types ?? []), type],
      });
    };
    for (const mode of ["sign", "read", "write"] as const) for (const a of access) if (a[mode]) put(mode, a.type);
    const who = (x: { mode: Mode; hot: boolean }): string => {
      if (added) return x.mode === "sign" ? tPol("新增签名") : x.mode === "write" ? tPol("新增写入") : tPol("新增读取");
      return x.mode === "sign" ? (x.hot ? tKiln("敏感") : tWorkshop("以你的身份")) : tWorkshop("本机数据");
    };
    return [...lines.values()]
      .sort((a, b) => Number(b.hot) - Number(a.hot))
      .map((x) =>
        v(
          "div",
          { class: x.mode === "sign" ? "r key" : "r" },
          v("span", { class: "ico" }, icon(x.mode === "sign" ? "i-key" : "a-sheet")),
          v("span", { class: "what" }, x.text, " ", v("code", {}, x.types.join(" "))),
          v("span", { class: x.hot ? "who hot" : "who" }, who(x)),
        ),
      );
  }

  /** Services the city has not loaded: publishing goes ahead (0127), and the page says so. */
  function missingNote(services: readonly string[]): View {
    const active = activeServices();
    return services.some((svc) => !active.has(svc)) && err(tPol("可以发布，安装者使用时报错"));
  }

  /** What an app needs, read from its file (0135): the city services, and what it does with records. */
  function needs(m: Manifest): View {
    const access = recordAccess(m.grants);
    return [
      group(
        tWorkshop("服务"),
        m.services.length > 0 ? v("div", { class: "rows" }, serviceRows(m.services)) : v("p", { class: "none" }, tEmbassy("无", NONE)),
        missingNote(m.services),
      ),
      group(
        tKiln("权限"),
        access.length > 0 ? v("div", { class: "rows" }, recordRows(access)) : v("p", { class: "none" }, tEmbassy("无", NONE)),
      ),
    ];
  }

  const length = (text: string): number => [...text].length;

  /** A text input in a box, bound to one of the draft's fields; what follows from the text is drawn as it changes. */
  function input<K extends string>(d: Record<K, string>, key: K, mono = false, end: View = null, before: View = null): View {
    return v(
      "div",
      { class: mono ? "input mono" : "input" },
      before,
      v("input", {
        value: d[key],
        onInput: (t) => {
          d[key] = t;
          typed();
        },
      }),
      end,
    );
  }

  /** The summary, with its count: over the limit the count turns red, and the text is kept as typed. */
  function summaryField(d: Details): View {
    const n = length(d.summary);
    return field(
      tKiln("简介"),
      input(
        d,
        "summary",
        false,
        v("span", { class: n > SUMMARY_MAX ? "end bad" : "end" }, `${fmt.number(n)} / ${fmt.number(SUMMARY_MAX)}`),
      ),
    );
  }

  /** 分类 and 图标: what the workshop's card and the person's desktop show of the app. */
  function looks(d: Details): [category: View, icon: View] {
    const choose = (patch: Partial<Details>) => (): void => {
      Object.assign(d, patch);
    };
    return [
      group(
        tPodcast("分类"),
        v(
          "div",
          { class: "chips" },
          CATEGORIES.map((c) =>
            v("span", { class: c === d.category ? "chip on" : "chip", onClick: choose({ category: c }) }, categoryWord(c)),
          ),
        ),
      ),
      group(
        tPol("图标"),
        v(
          "div",
          { class: "picker" },
          COLORS.map((c) => v("span", { class: c === d.color ? `sw ${c} sel` : `sw ${c}`, title: c, onClick: choose({ color: c }) })),
        ),
        v(
          "div",
          { class: "picker" },
          APP_ICONS.map((g) => v("span", { class: g === d.icon ? "gl sel" : "gl", onClick: choose({ icon: g }) }, icon(g))),
        ),
        // The city's pictures: each comes with its own ground, so the color above is not used with one.
        v(
          "div",
          { class: "picker" },
          APP_ART.map((g) => v("span", { class: g === d.icon ? `gl pic ${g} sel` : `gl pic ${g}`, onClick: choose({ icon: g }) }, icon(g))),
        ),
      ),
    ];
  }

  /** The app's card as the workshop will show it: who published it, by the name on their card, and nothing else. */
  function preview(d: Details): View {
    const when = fmt.ago(Date.now());
    return v(
      "div",
      { class: "side" },
      v("span", { class: "cap" }, tPol("工坊里的样子")),
      v(
        "article",
        { class: "card" },
        appIcon(d),
        v("h4", {}, d.title || tKiln("名称")),
        v("span", { class: "by" }, myName ? `${myName} · ${when}` : when),
        v("p", {}, d.summary || tKiln("简介")),
      ),
    );
  }

  /**
   * A form's page: the fields beside the card it will make, then what went wrong and the buttons, so the card comes
   * before the publish button in reading order, and in one column too.
   */
  const formPage = (back: View, form: View, card: View, problem: string | undefined, ...buttons: View[]): View => [
    back,
    v("div", { class: "cols" }, form, card),
    err(problem),
    v("div", { class: "formfoot" }, buttons),
  ];

  const versionIn = (file: string): string | undefined => /-(\d+\.\d+\.\d+[0-9a-z.-]*)\.[cm]?js$/.exec(file)?.[1];

  function newPage(d: NewDraft): View {
    const did = me() ?? "";
    const pick = (code: Code): void => {
      d.code = code;
      d.error = undefined;
      const guess = /^([a-z][a-z0-9-]*?)(?:-(\d+\.\d+\.\d+[0-9a-z.-]*))?\.[cm]?js$/.exec(code.file);
      if (guess?.[1] && !d.name) d.name = guess[1];
      if (guess?.[2]) d.version = guess[2];
    };
    const ready = d.code?.manifest;
    const [category, icons] = looks(d);
    const formed = SHORT_NAME.test(d.name);
    const reserved = formed && RESERVED_NAMES.has(d.name);
    const mineAlready = formed && !reserved ? app(appId(did, d.name)) : undefined;
    const over = length(d.summary) > SUMMARY_MAX;
    // Whether the name can be the app's address, and why not.
    const nameEnd = !d.name
      ? null
      : !formed
        ? v("span", { class: "end bad" }, tIdentity("不可用"))
        : reserved
          ? v("span", { class: "end bad" }, tPol("系统保留"))
          : mineAlready
            ? v("span", { class: "end bad" }, tPol("你已有同名应用"))
            : v("span", { class: "end ok" }, tIdentity("可用"));
    const nameUnder = mineAlready
      ? v(
          "div",
          { class: "hint" },
          v(
            "button",
            {
              class: "btn sm",
              onClick: () => {
                screen = editScreen(mineAlready, true, d.code);
              },
            },
            tPol("发新版本"),
          ),
        )
      : v("div", { class: "hint" }, d.name && !formed ? tPol("只能用小写字母、数字和连字符，以字母开头") : tPol("发布后不可更改"));
    const form = v(
      "div",
      { class: "form" },
      group(tPol("应用文件"), codeBox(d.code, pick)),
      ready && [
        v(
          "div",
          { class: "two" },
          field(tKiln("名称"), input(d, "title")),
          // The short name is the app's address: the box shows the address it makes.
          field(tGarden("网址"), input(d, "name", true, nameEnd, v("span", { class: "end" }, addressOf(""))), nameUnder),
        ),
        summaryField(d),
        v("div", { class: "two" }, category, field(tKiln("版本"), input(d, "version", true))),
        icons,
        needs(ready),
      ],
    );
    return formPage(
      crumb(tPol("出品"), toList),
      form,
      preview(d),
      d.error,
      v("button", { class: "btn ghost", onClick: toList }, tKernel("取消")),
      v(
        "button",
        {
          class: "btn accent",
          disabled: !ready || !formed || reserved || mineAlready !== undefined || over || !d.title.trim() || !d.version.trim(),
          onClick: () =>
            act(
              async () => {
                const code = d.code;
                if (!code?.manifest) throw new PushError("no code is read");
                if (length(d.summary) > SUMMARY_MAX) throw new PushError(`a summary is at most ${SUMMARY_MAX} characters`);
                await publish({ ...d, notes: "", code: code.text, manifest: code.manifest }, true);
                screen = { kind: "app", id: appId(did, d.name), more: false, error: undefined };
              },
              (t) => (d.error = t),
            ),
        },
        icon("i-up"),
        tKiln("发布"),
      ),
    );
  }

  /**
   * The form for a published app, filled in with what its current version says. `next`: for a new version, whose
   * number is to be written (or read from the file's name); otherwise the current number, to change the details only.
   */
  function editScreen(a: PublishedApp, next: boolean, code?: Code): Screen {
    const l = a.latest;
    return {
      kind: "edit",
      draft: {
        app: a.id,
        code,
        title: l.title,
        summary: l.summary,
        category: l.category,
        color: l.color,
        icon: l.icon,
        version: next ? (code && versionIn(code.file)) || "" : l.version,
        notes: "",
        error: undefined,
      },
    };
  }

  function appPage(a: PublishedApp, more: boolean, problem: string | undefined): View {
    const l = a.latest;
    const set = (patch: { more?: boolean; error?: string | undefined }): void => {
      if (screen.kind === "app") Object.assign(screen, patch);
    };
    // A change of details is written as the same version again: each version is listed once, as it last stood.
    const versions = a.versions.filter((x, i, all) => all.findIndex((y) => y.version === x.version) === i);
    return [
      crumb(tPol("出品"), toList),
      v(
        "div",
        { class: "hero" },
        appIcon(l, "xl"),
        v("div", { class: "name" }, v("h3", {}, l.title), tag(a.status)),
        v(
          "div",
          { class: "acts" },
          a.status !== "takenDown" &&
            v("button", { class: "btn ghost", title: tEmbassy("更多"), onClick: () => set({ more: !more }) }, icon("i-more")),
          a.status === "published" && v("a", { class: "btn", href: `/workshop/app/${a.id}` }, tPol("在工坊查看")),
          a.status === "published" &&
            v(
              "button",
              {
                class: "btn",
                onClick: () => {
                  screen = editScreen(a, false);
                },
              },
              tPodcast("编辑"),
            ),
          a.status === "published" &&
            v(
              "button",
              {
                class: "btn accent",
                onClick: () => {
                  screen = editScreen(a, true);
                },
              },
              icon("i-up"),
              tPol("发新版本"),
            ),
        ),
      ),
      more &&
        v(
          "div",
          { class: "pop" },
          v(
            "div",
            {
              class: "o",
              onClick: () =>
                act(
                  async () => {
                    set({ more: false });
                    await withdraw(a.id, a.status !== "withdrawn");
                  },
                  (t) => set({ error: t }),
                ),
            },
            a.status === "withdrawn" ? tGarden("重新发布") : tPol("撤下"),
          ),
        ),
      a.status === "takenDown" && err(tPol("已被本城下架，不能发新版本")),
      err(problem),
      v(
        "div",
        { class: "facts" },
        fact(tGarden("网址"), addressOf(a.name), true),
        fact(tOs("当前版本"), l.version),
        fact(tPol("首次发布"), fmt.ago(a.first)),
        fact(tKiln("工坊"), here()),
      ),
      v(
        "div",
        { class: "fld" },
        v("span", { class: "cap" }, tKiln("版本")),
        v(
          "div",
          { class: "versions" },
          versions.map((x, i) =>
            v(
              "div",
              { class: "ver" },
              v("b", {}, x.version),
              v("span", {}, x.notes),
              v("span", { class: "when" }, i === 0 ? tPol("{ago} · 当前", { ago: fmt.ago(x.at) }) : fmt.ago(x.at)),
            ),
          ),
        ),
      ),
    ];
  }

  /**
   * A published app's details, a new version of it, or both. The current version's code is kept until another file
   * is picked: the details alone are written at the current version, and a new number makes a new version.
   */
  function editPage(d: EditDraft, a: PublishedApp): View {
    const l = a.latest;
    const back = (): void => {
      screen = { kind: "app", id: a.id, more: false, error: undefined };
    };
    const pick = (code: Code): void => {
      d.code = code;
      d.error = undefined;
      const guess = versionIn(code.file);
      if (guess) d.version = guess;
    };
    const version = d.version.trim();
    const code = d.code?.text ?? l.code;
    const manifest: Manifest | undefined = d.code ? d.code.manifest : { services: l.services, grants: l.grants };
    // The same code at the current number changes the details only; anything else is a new version.
    const details = code === l.code && version === l.version;
    const repeated = !details && a.versions.some((x) => x.version === version);
    const changed = (["title", "summary", "category", "color", "icon"] as const).some((k) => d[k] !== l[k]);
    const over = length(d.summary) > SUMMARY_MAX;
    const diff = d.code?.manifest ? differences(l, d.code.manifest) : undefined;
    const versionEnd = details
      ? v("span", { class: "end" }, tOs("当前版本"))
      : repeated
        ? v("span", { class: "end bad" }, tPol("已发布过"))
        : v("span", { class: "end" }, tPol("上一版 {version}", { version: l.version }));
    const form = v(
      "div",
      { class: "form" },
      group(tPol("应用文件"), codeBox(d.code, pick, { version: l.version, size: bytesOf(l.code) })),
      v(
        "div",
        { class: "two" },
        field(tKiln("版本"), input(d, "version", true, versionEnd)),
        !details && field(tKiln("更新说明"), input(d, "notes")),
      ),
      diff &&
        group(
          tPol("和上一版的差别"),
          diff.services.length + diff.records.length > 0
            ? v("div", { class: "rows" }, serviceRows(diff.services, true), recordRows(diff.records, true))
            : v("p", { class: "none" }, tEmbassy("无", NONE)),
          missingNote(diff.services),
        ),
      field(tKiln("名称"), input(d, "title")),
      summaryField(d),
      looks(d),
    );
    return formPage(
      crumb(l.title, back),
      form,
      preview(d),
      d.error,
      v("button", { class: "btn ghost", onClick: back }, tKernel("取消")),
      v(
        "button",
        {
          class: "btn accent",
          disabled: !manifest || !version || repeated || over || !d.title.trim() || (details && !changed),
          onClick: () =>
            act(
              async () => {
                if (!manifest) throw new PushError("no code is read");
                if (length(d.summary) > SUMMARY_MAX) throw new PushError(`a summary is at most ${SUMMARY_MAX} characters`);
                const { title, summary, category, color, icon } = d;
                // The details alone keep what the version said of itself.
                const notes = details ? l.notes : d.notes;
                await publish({ ...l, title, summary, category, color, icon, version, notes, code, manifest }, false);
                back();
              },
              (t) => (d.error = t),
            ),
        },
        details ? null : icon("i-up"),
        details ? tOs("保存") : version ? tPol("发布 {version}", { version }) : tKiln("发布"),
      ),
    );
  }

  function fact(k: string, value: string, mono = false): View {
    return v("div", { class: "fact" }, v("span", { class: "k" }, k), v("span", { class: mono ? "v mono" : "v" }, value));
  }

  ctx.slots.register("push.page", (): View => {
    if (!city) return v("p", { class: "empty" }, tPol("这台设备还不属于哪座城。"));
    if (!loading && Date.now() - loadedAt > config.refresh) void load();
    let body: View;
    if (screen.kind === "new") body = isResident() ? newPage(screen.draft) : list();
    else if (screen.kind === "app") {
      const a = app(screen.id);
      body = a ? appPage(a, screen.more, screen.error) : list();
    } else if (screen.kind === "edit") {
      const a = app(screen.draft.app);
      body = a?.status === "published" ? editPage(screen.draft, a) : a ? appPage(a, false, undefined) : list();
    } else body = list();
    return v("div", { class: "app push" }, body);
  });
}

/** What a new version adds to the last one: services, and record types or ways of using them. */
export function differences(last: Listing, next: Manifest): { services: string[]; records: RecordAccess[] } {
  const services = next.services.filter((svc) => !last.services.includes(svc));
  const before = new Map(recordAccess(last.grants).map((a) => [a.type, a]));
  const records: RecordAccess[] = [];
  for (const a of recordAccess(next.grants)) {
    const was = before.get(a.type);
    const added = { type: a.type, read: a.read && !was?.read, write: a.write && !was?.write, sign: a.sign && !was?.sign };
    if (added.read || added.write || added.sign) records.push(added);
  }
  return { services, records };
}

function short(did: string): string {
  return did.length > 20 ? `${did.slice(0, 12)}…${did.slice(-4)}` : did;
}

/** The size of an app's code as a file: its UTF-8 bytes. */
function bytesOf(code: string): number {
  return new TextEncoder().encode(code).length;
}
