// 大使馆's 本城的应用: each app in the city's workshop on one row, with two
// switches a coordinator turns: whether the city installs it for everyone
// (默认安装) and whether it is taken down here (下架). A taken-down app is
// installed for no one, so its 默认安装 cannot be on. The workshop puts it into
// the place 大使馆 leaves for it, embassy.apps (index.ts). In a closed city
// (zumind 0184) no one turns them: they stand as the city left them, locked,
// with one line that says why.
//
// The words of `t`: pol-embassy.

import type { CityNow, Source, SourceHook } from "@pol/ui";
import { Switch } from "@pol/ui-kit/switch";
import { type ReactNode, useState } from "react";
import type { Market, WorkshopModel } from "../model.ts";
import { type Say, summaryOf, titleOf } from "./words.tsx";
import "./city-apps.css";

/** What the workshop's entry in embassy.apps is handed (index.ts). */
export interface CityAppsFace {
  readonly hooks: { readonly market: Source<Market> };
  readonly say: Say;
  readonly setDefault: WorkshopModel["setDefault"];
  readonly setDesk: WorkshopModel["setDesk"];
  readonly setDown: WorkshopModel["setDown"];
}

/**
 * What the entry is given. 大使馆's interface plugin declares embassy.apps when it registers (market/embassy
 * client/index.ts, the owner's props `EmbassyAppsOwner` in its model.ts); dsh's SlotMap is merged into only from
 * @pol/ui, so the place is not named there and these props are written out here. The owner gives `sub` ("apps").
 */
export interface CityAppsProps extends Omit<CityAppsFace, "hooks"> {
  readonly sub: string;
  readonly useCity: SourceHook<CityNow>;
  readonly useMarket: SourceHook<Market>;
  readonly t: (text: string, opts?: Record<string, unknown>) => string;
}

export function CityApps({ useCity, useMarket, say, setDefault, setDesk, setDown, t }: CityAppsProps): ReactNode {
  const listings = useMarket((m) => m.listings);
  const down = useMarket((m) => m.down);
  const defaults = useMarket((m) => m.defaults);
  const desk = useMarket((m) => m.desk);
  const takenDown = useMarket((m) => m.takenDown);
  const city = useMarket((m) => m.city);
  // Each switch signs a record to the city (app/desk, app/default, app/takedown), which a closed city takes no more.
  const closed = useCity((c) => c.closed !== undefined && c.did === city);
  const may = useMarket((m) => m.coordinator) && !closed;
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  // Every app in the city's workshop, those taken down included, in the workshop's order.
  const apps = [...listings, ...down].map((l) => ({
    id: l.id,
    title: titleOf(say, l),
    summary: summaryOf(say, l),
    byDefault: defaults.has(l.id),
    onDesk: desk.has(l.id),
    down: takenDown.has(l.id),
  }));
  const flip = (id: string, what: "default" | "desk" | "down", on: boolean) => async () => {
    setBusy(`${id} ${what}`);
    setError("");
    try {
      await (what === "default" ? setDefault(id, on) : what === "desk" ? setDesk(id, on) : setDown(id, on));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  };
  if (apps.length === 0) return <p className="em-quiet">{t("工坊里还没有应用。")}</p>;
  return (
    <>
      {closed ? <p className="em-quiet">{t("这座城已关闭，不能再更改本城的应用。")}</p> : null}
      {error ? (
        <p className="say bad" role="alert">
          {error}
        </p>
      ) : null}
      <ul className="em-rows ca-list">
        {apps.map((a) => (
          <li key={a.id}>
            <span className="grow">
              <b>{a.title}</b>
              {a.summary ? <span className="m">{a.summary}</span> : null}
            </span>
            <label className="ca-switch" htmlFor={`ca-desk-${a.id}`}>
              <span>{t("首页显示", { $ctx: "开关：这个应用是否显示在本城首页（桌面）" })}</span>
              <Switch
                id={`ca-desk-${a.id}`}
                checked={a.onDesk && !a.down}
                disabled={!may || a.down || busy !== ""}
                onCheckedChange={() => void flip(a.id, "desk", !a.onDesk)()}
              />
            </label>
            <label className="ca-switch" htmlFor={`ca-def-${a.id}`}>
              <span>{t("默认安装", { $ctx: "开关：本城给每个人装上这个应用" })}</span>
              <Switch
                id={`ca-def-${a.id}`}
                checked={a.byDefault && !a.down}
                disabled={!may || a.down || busy !== ""}
                onCheckedChange={() => void flip(a.id, "default", !a.byDefault)()}
              />
            </label>
            <label className="ca-switch" htmlFor={`ca-down-${a.id}`}>
              <span>{t("下架", { $ctx: "开关：把这个应用从本城撤下" })}</span>
              <Switch
                id={`ca-down-${a.id}`}
                checked={a.down}
                disabled={!may || busy !== ""}
                onCheckedChange={() => void flip(a.id, "down", !a.down)()}
              />
            </label>
          </li>
        ))}
      </ul>
    </>
  );
}
