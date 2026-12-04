// The words of `t`: pol-workshop.

import type { Shipped } from "@pol/apps";
import type { ReactNode } from "react";
import { addressOf } from "./address.ts";
import { AppIcon, Err, type Parts } from "./parts.tsx";
import { Rows } from "./rows.tsx";
import { partSummary, pluginName } from "./words.tsx";

/** The list of the parts that came with pol, each leading to its page. */
export function SystemList(parts: Parts): ReactNode {
  const { useDevice, say } = parts;
  const shipped = useDevice((d) => d.shipped);
  return (
    <div className="ws-app">
      <h4>{say("kernel")("System")}</h4>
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
          <Err text={t("Not running")} />
        )}
      </a>
    </div>
  );
}

/** The page of one plugin that came with pol: what it is, what it uses and may sign. To read only. */
export function PartPage({ p, say, t }: Parts & { readonly p: Shipped }): ReactNode {
  const types = (p.grants as { keys?: { types?: readonly string[] } }).keys?.types ?? [];
  const tKiln = say("kiln");
  return (
    <div className="ws-app part">
      <div className="hero">
        <AppIcon app={{ icon: types.length > 0 ? "i-key" : "a-sheet", color: "blue" }} size="xl" />
        <div className="name">
          <h3>{pluginName(say, p)}</h3>
          <div className="tagline">{partSummary(say, p)}</div>
        </div>
        <div className="acts">
          {p.home !== undefined ? (
            <a className="btn accent" href={p.home}>
              {tKiln("Open", { $ctx: "Button: open this app" })}
            </a>
          ) : null}
        </div>
      </div>
      <Rows
        rows={[
          ["a-sheet", tKiln("Version"), p.version, t("Comes with pol")],
          ["a-sheet", t("Package"), p.name, p.id],
          ["a-sheet", say("events")("Status"), p.running ? say("kernel")("Running") : t("Not running"), ""],
          ...p.uses.map((svc) => ["i-spark", t("Uses"), svc, ""] as const),
          ...types.map((type) => ["i-key", t("Sign"), type, t("As you")] as const),
        ]}
      />
    </div>
  );
}
