// The words of `t`: pol-workshop.

import type { Listing } from "@pol/contract/market";
import { fmt } from "@pol/ui/helpers";
import { Sigil } from "@pol/ui-kit/figures";
import { type ReactNode, useEffect, useRef, useState } from "react";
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
  const [busy, setBusy] = useState<{ readonly id: string; readonly kind: "install" | "uninstall" | "toggle" } | null>(null);
  const busyId = useRef<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const activeKind = busy?.id === l.id ? busy.kind : null;
  const isBusy = activeKind !== null;
  const run = (kind: "install" | "uninstall" | "toggle", fn: () => Promise<void>): void => {
    if (busyId.current === l.id) return;
    busyId.current = l.id;
    setBusy({ id: l.id, kind });
    void fn().finally(() => {
      if (busyId.current === l.id) busyId.current = null;
      if (alive.current) setBusy((prev) => (prev?.id === l.id ? null : prev));
    });
  };
  const toggleLabel = installed?.enabled ? t("Turn Off") : t("Turn On");
  const uninstallLabel = tKiln("Uninstall");
  const installLabel = tKiln("Install", { $ctx: "Button: install this app" });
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
              {t("Manage in Embassy")}
            </a>
          ) : null}
          {installed && !down(installed) ? (
            <button
              type="button"
              className="btn lg"
              disabled={isBusy}
              aria-busy={activeKind === "toggle" || undefined}
              onClick={() => run("toggle", () => setEnabled(l.id, !installed.enabled))}
            >
              {activeKind === "toggle" ? `${toggleLabel}…` : toggleLabel}
            </button>
          ) : null}
          {installed ? (
            <button
              type="button"
              className="btn lg"
              disabled={isBusy}
              aria-busy={activeKind === "uninstall" || undefined}
              onClick={() => run("uninstall", () => uninstall(l.id))}
            >
              {activeKind === "uninstall" ? `${uninstallLabel}…` : uninstallLabel}
            </button>
          ) : null}
          {installed?.downloadable && !down(installed) ? (
            <button
              type="button"
              className="btn lg"
              disabled={isBusy}
              aria-busy={activeKind === "install" || undefined}
              onClick={() => run("install", () => install(l.id, true))}
            >
              {activeKind === "install" ? t("Downloading…") : t("Download")}
            </button>
          ) : null}
          {installed?.enabled ? (
            <a className="btn accent lg" href={`/app/${l.id}`}>
              {tKiln("Open", { $ctx: "Button: open this app" })}
            </a>
          ) : installed ? null : (
            <button
              type="button"
              className="btn accent lg"
              disabled={missing.length > 0 || isBusy}
              aria-busy={activeKind === "install" || undefined}
              onClick={() => run("install", () => install(l.id))}
            >
              {activeKind === "install" ? `${installLabel}…` : installLabel}
            </button>
          )}
        </div>
      </div>
      <DeskLine l={l} {...parts} />
      {installed?.waiting ? <UpdateCard l={l} waiting={installed.waiting} {...parts} /> : null}
      {coordinator && closed ? <p className="muted">{t("This city has closed. Its apps can’t be changed anymore.")}</p> : null}
      <Err text={error} />
      <Facts
        l={l}
        installedHow={installed ? (byDefault(installed) ? t("Default in this city") : t("Installed by you")) : undefined}
        {...parts}
      />
      <Permissions l={l} {...parts} />
      {versions.length > 1 ? (
        <section>
          <h5>{tKiln("Version History")}</h5>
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
        ? spaced(t("This app doesn’t have an icon on Home. After you install it, open it from {app}.", { app: fmt.list(hosts) }))
        : t("This app doesn’t have an icon on Home. After you install it, open it from another app’s page.")}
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
      <Fact k={t("Category")} v={categoryTitle(say, categoryOf(l))} />
      <Fact
        k={tKiln("Source", { $ctx: "App page: which city hosts this app, or built-in app" })}
        v={l.publisher === POL ? tKiln("Built-in app") : workshopOf(shown)}
      />
      <Fact k={tKiln("Version")} v={l.version} />
      {installedHow !== undefined ? (
        <Fact
          k={t("Installed", { $ctx: "App page: whether this app was installed by default in this city or by the person themselves" })}
          v={installedHow}
        />
      ) : null}
      {l.services.length > 0 ? (
        <Fact
          k={t("City Services")}
          v={notLoaded === 0 ? t("All available") : t("{n} not loaded", { n: notLoaded })}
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
      <h5>{say("kiln")("Author")}</h5>
      <div className="maker">
        <span className="avatar">
          <Sigil value={l.publisher} size={40} />
        </span>
        <div>
          <b>{name}</b>
          <div>
            <span className="ok">{spaced(say("os")("{city} resident", { city: label(shown) }))}</span>
          </div>
        </div>
      </div>
    </section>
  );
}
