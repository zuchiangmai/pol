// The parts that came with pol (kernel services and boot-group apps): their
// list, which 已装 leads to by one line, and the page of each. Shown, not
// switched or removed; a part's row ID is code.
//
// The words of `t`: pol-workshop.

import type { Shipped } from "@pol/apps";
import type { ReactNode } from "react";
import { addressOf } from "./address.ts";
import { AppIcon, Crumb, Err, type Parts } from "./parts.tsx";
import { Rows } from "./rows.tsx";
import { partSummary, pluginName } from "./words.tsx";

/** The list of the parts that came with pol, each leading to its page. */
export function SystemList(parts: Parts): ReactNode {
  const { useDevice, say, t, back } = parts;
  const shipped = useDevice((d) => d.shipped);
  return (
    <div className="ws-app">
      <Crumb to={t("已装")} onClick={() => back(["installed"])} />
      <h4>{say("kernel")("系统")}</h4>
      <div className="group">
        {shipped.map((p) => (
          <PartRow key={p.id} p={p} {...parts} />
        ))}
      </div>
    </div>
  );
}

function PartRow({ p, say, t }: Parts & { readonly p: Shipped }): ReactNode {
  return (
    <div className="item">
      <AppIcon app={{ icon: "keys" in p.grants ? "i-key" : "a-sheet", color: "blue" }} size="sm" />
      <a href={addressOf(`installed/${p.id}`)}>
        <b>{pluginName(say, p)}</b>
        {p.running ? (
          <div className="sub">
            {p.version ? `${p.version} · ` : null}
            <code>{p.id}</code>
          </div>
        ) : (
          <Err text={t("没有运行")} />
        )}
      </a>
    </div>
  );
}

/** The page of one plugin that came with pol: what it is, what it uses and may sign. To read only. */
export function PartPage({ p, say, t, back }: Parts & { readonly p: Shipped }): ReactNode {
  const types = (p.grants as { keys?: { types?: readonly string[] } }).keys?.types ?? [];
  const tKiln = say("kiln");
  return (
    <div className="ws-app part">
      <Crumb to={say("kernel")("系统")} onClick={() => back(["system"])} />
      <div className="hero">
        <AppIcon app={{ icon: types.length > 0 ? "i-key" : "a-sheet", color: "blue" }} size="xl" />
        <div className="name">
          <h3>{pluginName(say, p)}</h3>
          <div className="tagline">{partSummary(say, p)}</div>
        </div>
        <div className="acts">
          {p.home !== undefined ? (
            <a className="btn accent" href={p.home}>
              {tKiln("打开", { $ctx: "按钮：打开这个应用" })}
            </a>
          ) : null}
        </div>
      </div>
      <Rows
        rows={[
          ["a-sheet", tKiln("版本"), p.version, t("随 pol 发布")],
          ["a-sheet", t("包"), p.name, p.id],
          ["a-sheet", say("events")("状态"), p.running ? say("kernel")("运行中") : t("没有运行"), ""],
          ...p.uses.map((svc) => ["i-spark", t("用到"), svc, ""] as const),
          ...types.map((type) => ["i-key", t("签"), type, t("以你的身份")] as const),
        ]}
      />
    </div>
  );
}
