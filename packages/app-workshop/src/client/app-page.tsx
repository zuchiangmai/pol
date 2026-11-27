// An app's page in the workshop: its icon, name and summary with the buttons
// at the end (安装; or 打开, 停用 / 启用 and 卸载 once installed), where an app
// with no tile on the desktop opens (zumind 0187), one line of facts, 权限 and
// 明细 (perm.tsx), the card to agree to a newer version that asks for more
// (rows.tsx), the versions when there is more than one, and who published a
// resident's app. 安装 installs at once, with no card to agree on first (0150).
//
// The words of `t`: pol-workshop.

import type { Listing } from "@pol/contract/market";
import { fmt } from "@pol/ui/helpers";
import { Sigil } from "@pol/ui-kit/figures";
import type { ReactNode } from "react";
import { POL } from "../model.ts";
import { AppIcon, Crumb, Err, type Parts, useByDefault, useClosed, useDown, useLabel, useMissing, useWorkshopOf } from "./parts.tsx";
import { Permissions } from "./perm.tsx";
import { UpdateCard } from "./rows.tsx";
import { ago, categoryOf, categoryTitle, spaced, summaryOf, titleOf } from "./words.tsx";

export function AppPage({ l, ...parts }: Parts & { readonly l: Listing }): ReactNode {
  const { useCity, useMarket, useDevice, useCities, say, t, back, install, uninstall, setEnabled } = parts;
  const installed = useDevice((d) => d.apps.find((a) => a.id === l.id));
  const listings = useMarket((m) => m.listings);
  const coordinator = useMarket((m) => m.coordinator);
  const error = useMarket((m) => m.error);
  const shown = useCities((c) => c.shown);
  // A closed city (zumind 0184) is not managed any more: no way to 大使馆's switches. Installing, opening, turning off
  // and removing the app stay: they change this device and the person's own sealed record (me/box), nothing of the city's.
  const closed = useClosed(useCity, shown);
  const missing = useMissing(useMarket, useDevice)(l);
  const byDefault = useByDefault(useMarket, useCities);
  const down = useDown(useMarket, useCities);
  const tKiln = say("kiln");
  const versions = listings.filter((x) => x.id === l.id);
  return (
    <div className="ws-app">
      {/* Back to the list the page was opened from, the list or 已装, as it was left. At the desktop's width the list
          is beside the page, and this is not drawn (workshop.css). */}
      <Crumb to={tKiln("工坊")} onClick={() => back(["", "installed"])} />
      <div className="hero">
        <AppIcon app={l} size="xl" />
        <div className="name">
          <h3>{titleOf(say, l)}</h3>
          <div className="tagline">{summaryOf(say, l)}</div>
        </div>
        <div className="acts">
          {/* Whether the city installs it for everyone, or has taken it down, a coordinator turns in 大使馆's 本城的应用. */}
          {coordinator && !closed ? (
            <a className="btn ghost more" href={`/embassy/${shown}/apps`}>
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
          {/* An installed app's main button opens it (the layout follows the link without loading the page again). */}
          {installed ? (
            <a className="btn accent lg" href={`/app/${l.id}`}>
              {tKiln("打开", { $ctx: "按钮：打开这个应用" })}
            </a>
          ) : (
            <button type="button" className="btn accent lg" disabled={missing.length > 0} onClick={() => void install(l.id)}>
              {tKiln("安装", { $ctx: "按钮：装上这个应用" })}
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
      {/* 历史版本 only when there is more than one: a single version is the 版本 above. */}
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

/**
 * Where an app with no tile on the desktop opens (zumind 0187): in the page of the app it fills a place in, when the
 * listing names it (`fills`) and that app is listed here; else from another app's page. An app the city shows on the
 * desktop after all (app/desk) has its tile, and this says nothing.
 */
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

/** The line of facts: 类别, 来源, 版本, how it was installed (installed only), and the city's services (when it uses any). */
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
        k={tKiln("来源", { $ctx: "应用页：这个应用由哪座城托管，或是内置应用" })}
        v={l.publisher === POL ? tKiln("内置应用") : workshopOf(shown)}
      />
      <Fact k={tKiln("版本")} v={l.version} />
      {installedHow !== undefined ? (
        <Fact k={t("安装", { $ctx: "应用页：这个应用是本城默认装上的，还是本人自己装的" })} v={installedHow} />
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

/** Who published a resident's app, by the name on their card; an app that came with pol has no person behind it. */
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
