/* 大使馆's 本城的应用 (pol): each app in the city's workshop on one row, with two switches a coordinator turns: whether
   the city installs it for everyone (默认安装) and whether it is taken down here (下架). A taken-down app is installed
   for no one, so its 默认安装 cannot be on. Its api comes from packages/app-workshop; it fills embassy.apps. */
import type { CityAppsApi } from "@pol/app-kit/views/city-apps";
import { useEffect, useReducer, useState } from "react";
import { domain } from "../../v02/lib/i18n.js";
import "./city-apps.css";

const t = domain("pol-embassy");

export function CityApps({ api }: { readonly api: CityAppsApi }) {
  const [, bump] = useReducer((x: number) => x + 1, 0);
  useEffect(() => api.onChange(bump), [api]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const apps = api.apps();
  const may = api.coordinator();
  const flip = (id: string, what: "default" | "down", on: boolean) => async () => {
    setBusy(`${id} ${what}`);
    setError("");
    try {
      await (what === "default" ? api.setDefault(id, on) : api.setDown(id, on));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  };
  if (apps.length === 0) return <p className="em-quiet">{t("工坊里还没有应用。")}</p>;
  return (
    <>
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
            <label className="ca-switch">
              <span>{t("默认安装", { $ctx: "开关：本城给每个人装上这个应用" })}</span>
              <input
                type="checkbox"
                role="switch"
                aria-checked={a.byDefault && !a.down}
                checked={a.byDefault && !a.down}
                disabled={!may || a.down || busy !== ""}
                onChange={flip(a.id, "default", !a.byDefault)}
              />
            </label>
            <label className="ca-switch">
              <span>{t("下架", { $ctx: "开关：把这个应用从本城撤下" })}</span>
              <input
                type="checkbox"
                role="switch"
                aria-checked={a.down}
                checked={a.down}
                disabled={!may || busy !== ""}
                onChange={flip(a.id, "down", !a.down)}
              />
            </label>
          </li>
        ))}
      </ul>
    </>
  );
}
