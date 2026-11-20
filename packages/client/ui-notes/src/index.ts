// The row ui-notes: 日志, the notes the person signs (/notes), and the page
// for an address that leads nowhere yet (zumind 0160 plan: ui-notes). Moved
// as they were out of apps/web main.ts and shell/pages.ts (P1b): they are
// drawn by hand and put in `main` through the shell's transitional component
// (@pol/ui/dom-page) until P2 rewrites them. The row is granted one type of
// record, the notes' (NOTE_TYPE), and nothing else (packages/bundle-page).

import type { RecordClient } from "@pol/device";
import { domPage, type Page } from "@pol/ui/dom-page";
import { domain } from "@pol/ui/words";
import type { UiCityService } from "@pol/ui-city";
import { h } from "@pol/ui-city/chrome";
import { clockOf } from "@pol/ui-city/status";
import type {} from "@pol/ui-identity";
import { MISSING_PAGE } from "@pol/ui-layout";
import { appTitle, V02_DEFAULTS } from "@pol/ui-layout/addresses";
import type { Context } from "cordis";
import { appComing, gone, type Kit, missing } from "./missing.ts";
import { listNotes, readNotes, writeNote } from "./notes.ts";

const tShell = domain("pol-shell");
const tLog = domain("log");

/** A demonstration type, until record types are designed: the one type this row signs. */
export const NOTE_TYPE = "pol/note";

export const name = "ui-notes";
export const inject = ["slots", "layout", "uiCity", "uiIdentity"];

export function apply(ctx: Context): void {
  const layout = ctx.layout;
  const city = ctx.uiCity as UiCityService;
  const go = (path: string): void => layout.go(path);
  const apps = () => ctx.get("apps")?.list() ?? [];

  /** The word on a record written here that the city has not kept yet: 未发送 with no way to the city, 正在发送 with one (city.css). */
  const unsent = (): HTMLElement =>
    h("span", { class: "unsent" }, h("span", { class: "off" }, tShell("未发送")), h("span", { class: "on" }, tShell("正在发送")));

  /**
   * What the person is typing in 日志, kept while the page is drawn again (the words arrive, the city's name is confirmed):
   * a page drawn again has a new field, and what was typed in the old one would be lost with nothing sent.
   */
  let noteDraft = "";

  /** 日志: notes this identity signs. They are kept on this device first and reach the city when it can be reached. */
  async function notes(page: Page): Promise<void> {
    const held = await ctx.uiIdentity.load();
    const noteStore = ctx.get("store") as RecordClient | undefined;
    if (!held || !noteStore) return go("/");
    const store: RecordClient = noteStore;
    const did = held.did;
    const list = h("ul", { class: "records" });
    // Someone who has written nothing sees that, not an empty heading (V0.2's 日志 said 暂无记录).
    const none = h("p", { class: "muted" }, tLog("暂无记录"));
    none.hidden = true;
    const status = h("p", { class: "muted" });
    const text = h("textarea", { rows: 3, placeholder: tShell("写点什么"), value: noteDraft });
    text.oninput = () => {
      noteDraft = text.value;
    };

    async function refresh(): Promise<void> {
      const records = await readNotes(store, NOTE_TYPE, did);
      listNotes(
        list,
        none,
        records.map((r) =>
          h(
            "li",
            {},
            h("div", {}, typeof r.body?.text === "string" ? r.body.text : tShell("（没有正文）")),
            // A note the city has says nothing more than its time; one that waits or was not kept says which, in a word.
            h(
              "div",
              { class: "muted meta" },
              h("span", {}, clockOf(Number(r.header.at), Date.now())),
              r.unkept ? h("span", { class: "unkept" }, tShell("被拒绝")) : r.pending && unsent(),
            ),
          ),
        ),
      );
    }

    const button = h("button", { class: "btn primary" }, tShell("发送"));
    button.onclick = async () => {
      button.disabled = true;
      try {
        if (await writeNote(store, NOTE_TYPE, city.did, text.value)) {
          noteDraft = "";
          text.value = "";
        }
        status.textContent = "";
      } catch (err) {
        status.textContent = err instanceof Error ? err.message : String(err);
      } finally {
        button.disabled = false;
      }
      await refresh();
    };

    page.show(
      city.page(
        tLog("日志"),
        "stele",
        h("h2", {}, tShell("写一条")),
        text,
        h("div", { class: "acts" }, button),
        status,
        h("h2", {}, tShell("我写的")),
        list,
        none,
      ),
    );
    await refresh();
    // A note that arrives from another device of this person, or one that has just been delivered, shows by itself.
    const unwatch = store.watch({ by: did, type: NOTE_TYPE }, () => void refresh());
    // Drawn again meanwhile: the newer drawing watches for itself.
    page.hold(unwatch);
  }

  layout.page({ key: "shell.notes", exact: ["/notes"], title: () => tLog("日志") });
  domPage(ctx, { key: "shell.notes", draw: notes, again: ["ui-city/named"] });

  /** What the pages for addresses that lead nowhere yet are lent (missing.ts), for one drawing. */
  const kitOf = (page: Page): Kit => ({
    show: (_token, ...children) => page.show(...children),
    page: (title, ...children) => city.page(title, "tholos", ...children),
    go,
    hold: (stop) => page.hold(stop),
    onApps: (listener) => ctx.on("apps/changed", listener),
    has: (name) => apps().some((a) => a.name === name),
    // Only a city default may still arrive by itself, and only on a device that has taken none of the city's defaults yet.
    coming: (name) => V02_DEFAULTS.has(name) && !apps().some((a) => a.byDefault),
    again: () => page.again(),
  });
  // The layout has the address as pol's already: an old #/ address, a V0.2 address, an app's ID where it is at its
  // short name. One that leads nowhere yet gets a page that says so.
  const lost = (page: Page): Promise<void> => {
    const kit = kitOf(page);
    const at = layout.panelInfo.getSnapshot();
    const why = at.missing;
    const draw =
      why?.kind === "app" ? appComing(kit, why.name, appTitle(why.name)) : why?.kind === "gone" ? gone(kit) : missing(kit, at.path);
    return draw(0);
  };
  domPage(ctx, { key: MISSING_PAGE, draw: lost, again: ["ui-city/named"] });
}
