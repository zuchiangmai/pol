// The words of `t`: pol-hall.

import { describe, type PermissionWord } from "@pol/locale/perm";
import { appTitle, domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Icon } from "@pol/ui-kit/figures";
import { Switch } from "@pol/ui-kit/switch";
import { type ReactNode, useState } from "react";
import { type HallApp, HOME } from "../model.ts";
import type { HallProps, Say } from "./kit.ts";
import { section } from "./section.tsx";

const decoded = (part: string): string => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

const displayTitle = (app: HallApp): string => (app.publisher === "pol" ? appTitle(app.name, app.title) : app.title);

const serviceName = (name: string, tSvc: Say): string =>
  ({
    ai: "AI",
    stt: tSvc("Speech to text"),
    art: tSvc("Badge illustration"),
    link: tSvc("Link previews"),
    shot: tSvc("Web screenshots"),
    geo: tSvc("Places"),
    sola: "Social Layer",
    bsky: "Bluesky",
    farcaster: "Farcaster",
    x: "X",
    ins: "Instagram",
  })[name] ?? name;

function grantLines(grants: Readonly<Record<string, unknown>>): readonly PermissionWord[] {
  const out: PermissionWord[] = [];
  const seen = new Set<string>();
  const push = (type: string, mode: "read" | "write"): void => {
    const word = describe(type, mode);
    if (seen.has(word.text)) return;
    seen.add(word.text);
    out.push(word);
  };
  const store = grants.store;
  if (store && typeof store === "object") {
    const read = (store as Record<string, unknown>).read;
    if (Array.isArray(read)) for (const x of read) if (typeof x === "string") push(x, "read");
    const write = (store as Record<string, unknown>).write;
    if (Array.isArray(write)) for (const x of write) if (typeof x === "string") push(x, "write");
  }
  const keys = grants.keys;
  if (keys && typeof keys === "object") {
    const types = (keys as Record<string, unknown>).types;
    if (Array.isArray(types)) for (const x of types) if (typeof x === "string") push(x, "write");
  }
  return out;
}

export function Apps({
  useHall,
  setAppEnabled,
  updateApp,
  uninstallApp,
  go,
  toast,
  words,
  inner,
}: HallProps & { readonly inner: string }): ReactNode {
  const t = words["pol-hall"];
  const tSvc = words["pol-services"];
  const list = useHall((h) => h.apps);
  const services = useHall((h) => h.services);
  const city = useHall((h) => h.city);

  const selected = inner ? list.find((a) => a.id === decoded(inner)) : undefined;
  if (selected) {
    return (
      <AppDetail
        key={selected.id}
        app={selected}
        city={city}
        activeServices={new Set(services)}
        setAppEnabled={setAppEnabled}
        updateApp={updateApp}
        uninstallApp={uninstallApp}
        go={go}
        toast={toast}
        t={t}
        tSvc={tSvc}
      />
    );
  }

  if (list.length === 0) {
    return <p className="hl-foot hl-apps-empty">{t("No apps installed on this device yet.")}</p>;
  }

  const byTitle = (a: HallApp, b: HallApp): number => displayTitle(a).localeCompare(displayTitle(b));
  const attention = list
    .filter((a) => a.error !== undefined || a.waiting !== undefined)
    .sort((a, b) => Number(b.error !== undefined) - Number(a.error !== undefined) || byTitle(a, b));
  const attentionIds = new Set(attention.map((a) => a.id));
  const active = list.filter((a) => a.enabled && !attentionIds.has(a.id)).sort(byTitle);
  const disabled = list.filter((a) => !a.enabled && !attentionIds.has(a.id)).sort(byTitle);

  return (
    <div className="hl-apps">
      {attention.length > 0 ? (
        <>
          <h3 className="hl-sub">{t("Needs attention")}</h3>
          <ul className="plain set hl-rows hl-apps-list">
            {attention.map((app) => (
              <AppRow key={app.id} app={app} t={t} />
            ))}
          </ul>
        </>
      ) : null}

      {active.length > 0 ? (
        <>
          <h3 className="hl-sub">{t("Installed")}</h3>
          <ul className="plain set hl-rows hl-apps-list">
            {active.map((app) => (
              <AppRow key={app.id} app={app} t={t} />
            ))}
          </ul>
        </>
      ) : null}

      {disabled.length > 0 ? (
        <>
          <h3 className="hl-sub">{t("Turned off")}</h3>
          <ul className="plain set hl-rows hl-apps-list">
            {disabled.map((app) => (
              <AppRow key={app.id} app={app} t={t} />
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}

function AppRow({ app, t }: { readonly app: HallApp; readonly t: Say }): ReactNode {
  const title = displayTitle(app);
  const statusText = app.error
    ? t("Couldn’t start")
    : app.waiting
      ? t("v{version} needs approval", { version: app.waiting.version })
      : !app.enabled
        ? t("Turned off")
        : app.byDefault
          ? t("Default in this city")
          : t("Installed by you");
  const pillClass = app.error ? "hl-app-pill bad" : app.waiting ? "hl-app-pill warn" : "meta";

  return (
    <li className="hl-app-li">
      <a className={`hl-app${app.enabled ? "" : " off"}`} href={`${HOME}/apps/${encodeURIComponent(app.id)}`}>
        <span className={`ic sm ${app.color || "blue"}`} aria-hidden="true">
          <Icon name={app.icon || "i-grid"} />
        </span>
        <span className="hl-app-main">
          <b>{title}</b>
          <span className="hl-app-ver">v{app.version}</span>
        </span>
        <span className={pillClass}>{statusText}</span>
        <i className="hl-go" aria-hidden="true">
          ›
        </i>
      </a>
    </li>
  );
}

function AppDetail({
  app,
  city,
  activeServices,
  setAppEnabled,
  updateApp,
  uninstallApp,
  go,
  toast,
  t,
  tSvc,
}: {
  readonly app: HallApp;
  readonly city: string;
  readonly activeServices: ReadonlySet<string>;
  readonly setAppEnabled: HallProps["setAppEnabled"];
  readonly updateApp: HallProps["updateApp"];
  readonly uninstallApp: HallProps["uninstallApp"];
  readonly go: HallProps["go"];
  readonly toast: HallProps["toast"];
  readonly t: Say;
  readonly tSvc: Say;
}): ReactNode {
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState(false);
  const [err, setErr] = useState("");
  const title = displayTitle(app);
  const perms = grantLines(app.grants);
  const originLabel = app.byDefault ? (city ? t("Default in {city}", { city }) : t("Default in the city")) : t("Installed by you");

  const onToggle = async (next: boolean): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      await setAppEnabled(app.id, next);
      toast(next ? t("Turned on {title}", { title }) : t("Turned off {title}", { title }));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const onUpdate = async (): Promise<void> => {
    if (busy || !app.waiting) return;
    const nextVersion = app.waiting.version;
    setBusy(true);
    setErr("");
    try {
      await updateApp(app.id);
      toast(t("Updated {title} to v{version}", { title, version: nextVersion }));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const onUninstall = async (): Promise<void> => {
    if (busy) return;
    if (!sure) {
      setSure(true);
      return;
    }
    setBusy(true);
    setErr("");
    try {
      await uninstallApp(app.id);
      toast(t("Uninstalled {title}", { title }));
      go(`${HOME}/apps`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const extraPerms = app.waiting ? grantLines(app.waiting.grants) : [];

  return (
    <div className="hl-apps">
      <div className="hl-cityhead hl-apphead">
        <span className={`ic ${app.color || "blue"}${app.enabled ? "" : " off"}`} aria-hidden="true">
          <Icon name={app.icon || "i-grid"} />
        </span>
        <b>{title}</b>
        <span className="meta">
          v{app.version} · {originLabel}
        </span>
      </div>

      {app.error ? (
        <section className="hl-app-alert bad" role="alert">
          <b>{t("Couldn’t start")}</b>
          <p>{app.error}</p>
        </section>
      ) : null}

      {app.waiting ? (
        <section className="hl-app-alert warn">
          <b>{t("v{version} needs your approval", { version: app.waiting.version })}</b>
          <p>{t("This version asks for more permissions or services. It replaces the running version only after you approve.")}</p>
          {extraPerms.length > 0 || app.waiting.services.length > 0 ? (
            <ul className="hl-app-extra">
              {extraPerms.map((p) => (
                <li key={p.text}>{p.text}</li>
              ))}
              {app.waiting.services.map((s) => (
                <li key={s}>{t("New service: {service}", { service: serviceName(s, tSvc) })}</li>
              ))}
            </ul>
          ) : null}
          <div className="hl-app-alert-acts">
            <Button variant="primary" disabled={busy} onClick={() => void onUpdate()}>
              {t("Approve and Update to v{version}", { version: app.waiting.version })}
            </Button>
          </div>
        </section>
      ) : null}

      <ul className="plain set hl-rows">
        <li>
          <span>{t("Turn On App")}</span>
          <Switch checked={app.enabled} disabled={busy} aria-label={t("Turn On App")} onCheckedChange={(on) => void onToggle(on)} />
        </li>
      </ul>
      <p className="hl-foot">{t("Turning off an app pauses it and hides it from Home. Its saved data isn’t lost.")}</p>

      <h3 className="hl-sub">{t("Permissions and Services")}</h3>
      <section className="hl-app-card">
        <div className="hl-app-card-label">{t("Granted permissions")}</div>
        {perms.length > 0 ? (
          <ul className="hl-app-perms">
            {perms.map((p) => (
              <li key={p.text} className={p.hot ? "hot" : undefined}>
                <span className="hl-app-perm-dot" aria-hidden="true" />
                <span>{p.text}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="meta">{t("Reads and writes only its own data. Doesn’t sign as you.")}</p>
        )}
      </section>

      {app.services.length > 0 ? (
        <ul className="plain set hl-rows hl-app-svcs">
          {app.services.map((s) => {
            const ok = activeServices.has(s);
            return (
              <li key={s}>
                <span>{serviceName(s, tSvc)}</span>
                {ok ? <span className="meta">{t("Available")}</span> : <span className="hl-app-pill bad">{t("Unavailable")}</span>}
              </li>
            );
          })}
        </ul>
      ) : null}

      <ul className="plain set hl-rows hl-app-danger">
        <li>
          <button type="button" className="link bad" disabled={busy} onClick={() => void onUninstall()}>
            {sure ? t("Select again to uninstall {title}", { title }) : t("Uninstall App…")}
          </button>
        </li>
      </ul>
      <p className="hl-foot">
        {app.byDefault
          ? t(
              "Uninstalling removes only the app. The records you wrote in it stay on your device. This city won’t reinstall it for you automatically.",
            )
          : t("Uninstalling removes only the app. The records you wrote in it stay on your device.")}
      </p>

      {err ? <p className="say bad">{err}</p> : null}
    </div>
  );
}

const tHall = domain("hall");

export const plugin = section({
  id: "apps",
  order: 30,
  label: () => tHall("Apps"),
  color: "#C8643C",
  icon: (
    <>
      <rect x="4" y="4" width="6.5" height="6.5" rx="1.6" />
      <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.6" />
      <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.6" />
      <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.6" />
    </>
  ),
  Pane: Apps,
  Peek({ useHall, useApps, words, t }) {
    const rows = useHall((h) => h.apps);
    const apps = useApps((a) => a.length);
    const n = rows.filter((a) => a.error !== undefined || a.waiting !== undefined).length;
    return n > 0 ? words["pol-hall"]("{n} to review", { n }) : t("{n}", { n: rows.length || apps });
  },
});
