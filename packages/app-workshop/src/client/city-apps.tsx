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
  const closed = useCity((c) => c.closed !== undefined && c.did === city);
  const may = useMarket((m) => m.coordinator) && !closed;
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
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
  if (apps.length === 0) return <p className="em-quiet">{t("No apps in Workshop yet")}</p>;
  return (
    <>
      {closed ? <p className="em-quiet">{t("This city has closed. Its apps can no longer be changed.")}</p> : null}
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
              <span>{t("Show on Home", { $ctx: "Switch: whether this app appears on this city's home (desktop)" })}</span>
              <Switch
                id={`ca-desk-${a.id}`}
                checked={a.onDesk && !a.down}
                disabled={!may || a.down || busy !== ""}
                onCheckedChange={() => void flip(a.id, "desk", !a.onDesk)()}
              />
            </label>
            <label className="ca-switch" htmlFor={`ca-def-${a.id}`}>
              <span>{t("Install for everyone", { $ctx: "Switch: this city installs this app for everyone" })}</span>
              <Switch
                id={`ca-def-${a.id}`}
                checked={a.byDefault && !a.down}
                disabled={!may || a.down || busy !== ""}
                onCheckedChange={() => void flip(a.id, "default", !a.byDefault)()}
              />
            </label>
            <label className="ca-switch" htmlFor={`ca-down-${a.id}`}>
              <span>{t("Unpublish", { $ctx: "Switch: take this app down from this city" })}</span>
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
