// 「服务」(zumind 0128, 0129): the device's settings page for its service
// table and variable store, as the approved design draws it (apps/web/design/
// kiln-ui.html, 「设置 · 服务」): the 服务 table (名称, 来源, 状态, 使用的应用) and
// the 密钥 table with 导入 .env. It belongs to the boot group, so it runs with
// its real ctx (zumind 0132); it draws through settings.pages like any app.

import { type ServiceStatus, type View, v } from "@pol/device";
import { domain, fmt } from "@pol/ui/words";
import type { Context } from "cordis";
import pkg from "../package.json" with { type: "json" };

export const name = "app-services";
export const about = { title: "服务", summary: "每种服务用哪个来源，和各服务要的密钥", version: pkg.version, home: "/settings" };
export const inject = ["slots", "services", "env"];

// The page's words (packages/ui words.ts): V0.2's where it had the same, pol's own in pol-services.
const tPol = domain("pol-services");
const tKiln = domain("kiln");
const tEvents = domain("events");
const tIdentity = domain("identity");
const tLog = domain("log");
const tHealth = domain("health");

export function apply(ctx: Context): void {
  let importing = false;
  let pasted = "";
  /** How many variables the last import took; undefined before one. */
  let imported: number | undefined;

  const icon = (n: string): View => v("icon", { name: n });

  /** The design's select: the source in use; a click moves to the next one. */
  const source = (status: ServiceStatus): View => {
    const at = status.sources.findIndex((s) => s.id === status.active);
    const current = status.sources[at];
    const next = status.sources[(at + 1) % status.sources.length];
    return v(
      "span",
      { class: "select", onClick: () => next && next.id !== status.active && ctx.services.choose(status.name, next.id) },
      current?.label ?? tPol("无来源"),
      status.sources.length > 1 && icon("i-down"),
    );
  };

  const services = (): View => {
    const list = ctx.services.list();
    return v(
      "div",
      {},
      v("h4", {}, tPol("服务")),
      v(
        "div",
        { class: "stbl" },
        v(
          "div",
          { class: "srow head" },
          v("span", {}),
          v("span", {}, tKiln("名称")),
          v("span", {}, tHealth("来源")),
          v("span", {}, tEvents("状态")),
          v("span", {}, tPol("使用的应用")),
        ),
        list.map((status) =>
          v(
            "div",
            { class: "srow" },
            v("span", { class: "ico" }, icon("i-spark")),
            v("span", {}, status.name, v("code", {}, status.name)),
            source(status),
            status.active === undefined
              ? v("span", { class: "state bad" }, tIdentity("不可用"))
              : v("span", { class: "state ok" }, tIdentity("可用")),
            v("span", { class: "users" }, ""),
          ),
        ),
      ),
      list.length === 0 && v("p", { class: "empty" }, tPol("还没有服务。")),
    );
  };

  const variables = (): View => {
    const list = ctx.env.list();
    return v(
      "div",
      {},
      v(
        "h4",
        {},
        v("span", {}, tPol("密钥")),
        v(
          "button",
          {
            class: "btn",
            onClick: () => {
              importing = !importing;
            },
          },
          tPol("导入 .env"),
        ),
      ),
      importing && [
        v("textarea", { class: "code", placeholder: tPol("粘贴 .env 文件的内容"), value: pasted, onInput: (text) => (pasted = text) }),
        v(
          "button",
          {
            class: "btn accent",
            onClick: () => {
              imported = ctx.env.import(pasted).length;
              pasted = "";
              importing = false;
            },
          },
          tLog("导入"),
        ),
      ],
      imported !== undefined && v("p", { class: "users" }, tPol("导入了 {n} 个变量", { n: imported })),
      v(
        "div",
        { class: "stbl" },
        list.map((variable) =>
          v(
            "div",
            { class: "srow" },
            v("span", { class: "ico" }, icon(variable.secret ? "i-key" : "i-link")),
            v("span", {}, variable.name),
            v("span", { class: "mask" }, variable.secret ? "••••••••" : (ctx.env.read(variable.name) ?? tHealth("未设置"))),
            v(
              "span",
              { class: "state" },
              variable.hosts.length > 0 ? fmt.list(variable.hosts) : variable.secret ? tPol("不发往任何网址") : tPol("普通"),
            ),
            v("span", { class: "users" }, fmt.list(variable.plugins)),
          ),
        ),
      ),
      list.length === 0 && v("p", { class: "empty" }, tPol("还没有密钥。")),
    );
  };

  ctx.slots.register("settings.pages", (): View => [services(), variables()]);
}
