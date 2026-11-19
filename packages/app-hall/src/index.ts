// 设置's 语言 and 数据: the two sections of V0.2's 市政厅 (hall) that pol
// lacked. A plugin that came with pol, in the boot group, so it uses the
// kernel's store, sync and files directly (zumind 0132). Its page is V0.2's
// view, drawn by the React layer (packages/ui/src/views/hall), which it
// hands an `api` (@pol/app-kit/views/hall) with ctx.slots.show; the shell
// shows it at /settings/hall/<section>. The shell's settings page draws
// settings.pages with the kernel's renderer, which cannot hold a React view,
// so this plugin puts there a row for each section that leads to it.
//
// The language is the page's: V0.2's i18n.js keeps the person's choice on
// this device, and the view picks it there; picking one applies it at once,
// with no reload (i18n.js applyPrefs, @pol/ui/words applyLanguages): the
// packs it needs are loaded, the React layer and the shell draw again in the
// new words, and these rows with them. What the plugin answers is what the
// device keeps, and reading it all again from the city's host.

import type { HallApi, HallData, HallFiles, HallRecovered } from "@pol/app-kit/views/hall";
import { type RecordClient, type View, v } from "@pol/device";
import { domain } from "@pol/ui/words";
import { findBlobRefs } from "@pol/zu";
import type { Context } from "cordis";
import pkg from "../package.json" with { type: "json" };

export const name = "app-hall";
export const about = {
  title: "语言与数据",
  summary: "界面用哪门语言；这台设备存着什么、存了多少",
  version: pkg.version,
  home: "/settings/hall",
};
export const inject = ["slots", "store"];

/** Where the sections are: the shell draws /settings/<name>/… with the plugin app-<name> (apps/web main.ts). */
export const HOME = "/settings/hall";

// The rows' words (packages/ui words.ts): V0.2's where it had the same, pol's own in pol-hall.
const tPol = domain("pol-hall");
const tHall = domain("hall");
const tLog = domain("log");
const tKiln = domain("kiln");

const OFFLINE = "现在连不上本城的主机，联网后再试。";

export function apply(ctx: Context): void {
  const store: RecordClient = ctx.store;
  const m = {
    data: { records: 0, mine: 0, pending: 0, refused: 0 } as HallData,
    listeners: new Set<() => void>(),
    reading: undefined as Promise<void> | undefined,
    again: false,
  };
  const me = (): string => ctx.get("keys")?.did() ?? "";

  const count = async (): Promise<HallData> => {
    const who = me();
    const held = await store.query({ all: true });
    const refused = store.refused();
    return {
      records: held.length + refused.length,
      mine: held.filter((r) => r.header.by === who).length + refused.filter((r) => r.entry.header.by === who).length,
      pending: held.filter((r) => r.pending === true).length,
      refused: refused.length,
    };
  };
  // One count at a time, and once more when records changed during it.
  const reload = (): Promise<void> => {
    if (m.reading) {
      m.again = true;
      return m.reading;
    }
    m.reading = (async () => {
      try {
        do {
          m.again = false;
          m.data = await count();
          for (const listener of [...m.listeners]) listener();
        } while (m.again);
      } catch (err) {
        ctx.logger("app-hall").warn(err);
      } finally {
        m.reading = undefined;
      }
    })();
    return m.reading;
  };

  const files = async (): Promise<HallFiles> => {
    const service = ctx.get("files");
    if (!service) return { kept: 0, pending: 0 };
    const cids = new Set<string>();
    for (const r of await store.query({ all: true })) if (r.body) for (const ref of findBlobRefs(r.body)) cids.add(ref.ref.toString());
    let kept = 0;
    let pending = 0;
    for (const cid of cids) {
      const state = await service.state(cid);
      if (state === "absent") continue;
      kept += 1;
      if (state === "pending") pending += 1;
    }
    return { kept, pending };
  };

  const recover = async (): Promise<HallRecovered> => {
    const sync = ctx.get("sync");
    if (!sync || ctx.get("link")?.state === "down") throw new Error(tPol(OFFLINE));
    await reload();
    const before = m.data.records;
    const who = me();
    // The person's own records are a set like any other: asked for once, it is read in full, and compared after that.
    if (who !== "") await sync.want({ by: who });
    await sync.now();
    if (ctx.get("link")?.state === "down") throw new Error(tPol(OFFLINE));
    await reload();
    return { before, after: m.data.records };
  };

  const api: HallApi = {
    me,
    host: () => ctx.get("link")?.origin ?? "",
    data: () => m.data,
    files,
    recover,
    watch: (changed) => {
      m.listeners.add(changed);
      return () => m.listeners.delete(changed);
    },
  };

  void reload();
  store.watch({}, () => void reload());
  ctx.on("keys/loaded", () => void reload());
  ctx.slots.show("hall", api);

  // The rows on the shell's settings page: each leads to its section, drawn by the React layer.
  const row = (icon: string, title: string, about: string, href: string): View =>
    v(
      "div",
      { class: "srow" },
      v("span", { class: "ico" }, v("icon", { name: icon })),
      v("span", {}, title),
      v("span", { class: "users" }, about),
      v("span", {}),
      v("a", { href }, `${tKiln("打开", { $ctx: "按钮：打开这个应用" })} ›`),
    );
  ctx.slots.register(
    "settings.pages",
    (): View =>
      v(
        "div",
        {},
        v("h4", {}, tPol("语言与数据")),
        v(
          "div",
          { class: "stbl" },
          row("i-spark", tHall("语言"), tPol("界面用哪门语言，各门语言翻到哪儿了"), `${HOME}/lang`),
          row("i-file", tHall("数据"), tPol("这台设备存着 {n, number} 条记录", { n: m.data.records }), `${HOME}/data`),
          row("i-check", tLog("日志"), tLog("全部已签名记录的查验、导出与导入", { $ctx: "manifest.about" }), "/settings/log"),
        ),
      ),
  );
  // The row's count follows the records.
  api.watch(() => ctx.slots.refresh());
}
