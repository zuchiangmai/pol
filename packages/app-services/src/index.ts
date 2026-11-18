// 「服务」(zumind 0128, 0129): the device's settings page for its service
// table and variable store. It belongs to the boot group, so it runs with its
// real ctx (zumind 0132); it still draws through slots, as every app does.

import { type ServiceStatus, type View, v } from "@pol/device";
import type { Context } from "cordis";

export const name = "app-services";
export const inject = ["slots", "services", "env"];

export function apply(ctx: Context): void {
  let pasted = "";
  let note = "";

  const sources = (status: ServiceStatus): View =>
    v(
      "div",
      { class: "row" },
      status.sources.map((source) =>
        v(
          "button",
          { class: source.id === status.active ? "" : "quiet", onClick: () => ctx.services.choose(status.name, source.id) },
          source.label,
        ),
      ),
    );

  ctx.slots.register("settings.pages", (): View => {
    const services = ctx.services.list();
    const variables = ctx.env.list();
    return v(
      "section",
      { class: "app-services" },
      v("h2", {}, "服务"),
      services.length === 0
        ? v("p", { class: "muted" }, "还没有服务。")
        : v(
            "ul",
            {},
            services.map((status) =>
              v(
                "li",
                {},
                v("strong", {}, status.name),
                " ",
                status.active === undefined ? "停着，等你选来源" : `正用 ${status.active}`,
                sources(status),
              ),
            ),
          ),
      v("h2", {}, "变量"),
      variables.length === 0
        ? v("p", { class: "muted" }, "还没有变量。")
        : v(
            "table",
            {},
            v(
              "tbody",
              {},
              variables.map((variable) =>
                v(
                  "tr",
                  {},
                  v("td", {}, v("code", {}, variable.name)),
                  v("td", {}, variable.secret ? "秘密" : "可读"),
                  v("td", {}, variable.hosts.length > 0 ? variable.hosts.join("、") : "不发往任何网址"),
                  v("td", {}, variable.plugins.length > 0 ? variable.plugins.join("、") : "没有插件能用"),
                ),
              ),
            ),
          ),
      v("textarea", { placeholder: "粘贴 .env 文件的内容", value: pasted, onInput: (text) => (pasted = text) }),
      v(
        "button",
        {
          onClick: () => {
            note = `导入了 ${ctx.env.import(pasted).length} 个变量，都是秘密，还不发往任何网址。`;
            pasted = "";
          },
        },
        "导入",
      ),
      note,
    );
  });
}
