// The words of `t`: pol-workshop.

import type { Listing } from "@pol/contract/market";
import { fmt } from "@pol/ui/helpers";
import { Sigil } from "@pol/ui-kit/figures";
import type { ReactNode } from "react";
import { POL } from "../model.ts";
import { AppIcon, Err, type Parts, useByDefault, useClosed, useDown, useLabel, useMissing, useWorkshopOf } from "./parts.tsx";
import { Permissions } from "./perm.tsx";
import { UpdateCard } from "./rows.tsx";
import { ago, categoryOf, categoryTitle, spaced, summaryOf, titleOf } from "./words.tsx";

export function AppPage({ l, ...parts }: Parts & { readonly l: Listing }): ReactNode {
  const { useCity, useMarket, useDevice, useCities, say, t, install, uninstall, setEnabled } = parts;
  const installed = useDevice((d) => d.apps.find((a) => a.id === l.id));
  const listings = useMarket((m) => m.listings);
  const coordinator = useMarket((m) => m.coordinator);
  const error = useMarket((m) => m.error);
  const shown = useCities((c) => c.shown);
  const closed = useClosed(useCity, shown);
  const missing = useMissing(useMarket, useDevice)(l);
  const byDefault = useByDefault(useMarket, useCities);
  const down = useDown(useMarket, useCities);
  const tKiln = say("kiln");
  const versions = listings.filter((x) => x.id === l.id);
  return (
    <div className="ws-app">
      <div className="hero">
        <AppIcon app={l} size="xl" />
        <div className="name">
          <h3>{titleOf(say, l)}</h3>
          <div className="tagline">{summaryOf(say, l)}</div>
        </div>
        <div className="acts">
          {coordinator && !closed ? (
            <a className="btn ghost more" href="/embassy/apps">
              {t("在大使馆管理")}
            </a>
          ) : null}
          {installed && !down(installed) ? (
            <button type="button" className="btn lg" onClick={() => void setEnabled(l.id, !installed.enabled)}>
              {installed.enabled ? t("停用") : t("启用")}
            </button>
          ) : null}
          {installed ? (
            <button type="button" className="btn lg" onClick={() => void uninstall(l.id)}>
              {tKiln("卸载")}
            </button>
          ) : null}
          {installed ? (
            <a className="btn accent lg" href={`/app/${l.id}`}>
              {tKiln("打开", { $ctx: "Button: open this app" })}
            </a>
          ) : (
            <button type="button" className="btn accent lg" disabled={missing.length > 0} onClick={() => void install(l.id)}>
              {tKiln("安装", { $ctx: "Button: install this app" })}
            </button>
          )}
        </div>
      </div>
      <DeskLine l={l} {...parts} />
      {installed?.waiting ? <UpdateCard l={l} waiting={installed.waiting} {...parts} /> : null}
      {coordinator && closed ? <p className="muted">{t("这座城已关闭，不能再更改本城的应用。")}</p> : null}
      <Err text={error} />
      <Facts l={l} installedHow={installed ? (byDefault(installed) ? t("本城默认") : t("自行安装")) : undefined} {...parts} />
      <Permissions l={l} {...parts} />
      {versions.length > 1 ? (
        <section>
          <h5>{tKiln("历史版本")}</h5>
          <div className="versions">
            {versions.map((x) => (
              <div key={x.cid} className="ver">
                <b>{x.version}</b>
                <span>{x.notes}</span>
                <span>{ago(say, x.at)}</span>
              </div>
            ))}
          </div>
        </section>
      ) : null}
      {l.publisher === POL ? null : <Author l={l} {...parts} />}
    </div>
  );
}

function DeskLine({ l, useMarket, say, t }: Parts & { readonly l: Listing }): ReactNode {
  const onDesk = useMarket((m) => m.desk.has(l.id));
  const listings = useMarket((m) => m.listings);
  if (l.desk || onDesk) return null;
  const hosts = (l.fills ?? []).flatMap((name) => {
    const host = listings.find((x) => x.publisher === l.publisher && x.name === name) ?? listings.find((x) => x.name === name);
    return host ? [titleOf(say, host)] : [];
  });
  return (
    <p className="ws-desk">
      {hosts.length > 0
        ? spaced(t("此应用在桌面上没有图标。安装后，在{app}的页面中打开。", { app: fmt.list(hosts) }))
        : t("此应用在桌面上没有图标，安装后从其他应用的页面中打开。")}
    </p>
  );
}

function Facts({
  l,
  installedHow,
  useDevice,
  useCities,
  say,
  t,
}: Parts & { readonly l: Listing; readonly installedHow: string | undefined }): ReactNode {
  const active = useDevice((d) => d.services);
  const shown = useCities((c) => c.shown);
  const workshopOf = useWorkshopOf(useCities, t);
  const tKiln = say("kiln");
  const notLoaded = l.services.filter((svc) => !active.has(svc)).length;
  return (
    <div className="facts">
      <Fact k={t("类别")} v={categoryTitle(say, categoryOf(l))} />
      <Fact
        k={tKiln("来源", { $ctx: "App page: which city hosts this app, or built-in app" })}
        v={l.publisher === POL ? tKiln("内置应用") : workshopOf(shown)}
      />
      <Fact k={tKiln("版本")} v={l.version} />
      {installedHow !== undefined ? (
        <Fact
          k={t("安装", { $ctx: "App page: whether this app was installed by default in this city or by the person themselves" })}
          v={installedHow}
        />
      ) : null}
      {l.services.length > 0 ? (
        <Fact
          k={t("本城的服务")}
          v={notLoaded === 0 ? t("均可用") : t("{n} 项未加载", { n: notLoaded })}
          tone={notLoaded === 0 ? "ok" : "warn"}
        />
      ) : null}
    </div>
  );
}

function Fact({ k, v, tone }: { readonly k: string; readonly v: string; readonly tone?: "ok" | "warn" }): ReactNode {
  return (
    <div className="fact">
      <span className="k">{k}</span>
      <span className={tone ? `v ${tone}` : "v"}>{v}</span>
    </div>
  );
}

function Author({ l, useMarket, useCities, say }: Parts & { readonly l: Listing }): ReactNode {
  const name = useMarket((m) => m.names.get(l.publisher) ?? "");
  const shown = useCities((c) => c.shown);
  const label = useLabel(useCities);
  return (
    <section>
      <h5>{say("kiln")("作者")}</h5>
      <div className="maker">
        <span className="avatar">
          <Sigil value={l.publisher} size={40} />
        </span>
        <div>
          <b>{name}</b>
          <div>
            <span className="ok">{spaced(say("os")("{city}居民", { city: label(shown) }))}</span>
          </div>
        </div>
      </div>
    </section>
  );
}
