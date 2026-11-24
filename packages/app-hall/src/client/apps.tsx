// The words of `t`: pol-hall.
//
// 设置's 应用 section: manage every installed app on this device without
// leaving 设置. First layer lists all installed apps (attention-needed first,
// then active, then disabled) with a top overview card; clicking any app drills
// into /settings/hall/apps/<id> to toggle it on/off, inspect human-readable
// permissions and live service dependencies, approve pending permission
// updates, or uninstall it with two-step confirmation.

import { describe, type PermissionWord } from "@pol/locale/perm";
import { appTitle } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Icon } from "@pol/ui-kit/figures";
import { Switch } from "@pol/ui-kit/switch";
import { type ReactNode, useState } from "react";
import { type HallApp, HOME } from "../model.ts";
import type { HallProps, Say } from "./kit.ts";

const decoded = (part: string): string => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

/** Display name of an installed app: built-in apps follow the person's language, resident apps stay as written. */
const displayTitle = (app: HallApp): string => (app.publisher === "pol" ? appTitle(app.name, app.title) : app.title);

/** Human-readable service name, reusing pol-services words. */
const serviceName = (name: string, tSvc: Say): string =>
  ({
    ai: "AI",
    stt: tSvc("语音转写"),
    art: tSvc("纪念章绘制"),
    link: tSvc("链接预览"),
    shot: tSvc("网页截图"),
    geo: tSvc("地点"),
    sola: "Social Layer",
    bsky: "Bluesky",
    farcaster: "Farcaster",
    x: "X",
    ins: "Instagram",
  })[name] ?? name;

/** Turn a row's intercept grants into deduplicated human-readable permission lines. */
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
    return <p className="hl-foot hl-apps-empty">{t("这台设备上还没有安装应用。")}</p>;
  }

  const byTitle = (a: HallApp, b: HallApp): number => displayTitle(a).localeCompare(displayTitle(b));
  const attention = list
    .filter((a) => a.error !== undefined || a.waiting !== undefined)
    .sort((a, b) => Number(b.error !== undefined) - Number(a.error !== undefined) || byTitle(a, b));
  const attentionIds = new Set(attention.map((a) => a.id));
  const active = list.filter((a) => a.enabled && !attentionIds.has(a.id)).sort(byTitle);
  const disabled = list.filter((a) => !a.enabled && !attentionIds.has(a.id)).sort(byTitle);
  const runningCount = list.filter((a) => a.enabled).length;
  const disabledCount = list.length - runningCount;
  const hasError = attention.some((a) => a.error !== undefined);

  const summarySub =
    attention.length > 0
      ? t("{running} 个运行中 · {attention} 个需要处理", { running: runningCount, attention: attention.length })
      : disabledCount > 0
        ? t("{running} 个运行中 · {disabled} 个已停用", { running: runningCount, disabled: disabledCount })
        : t("全部正在运行，可点击任意应用查看权限或管理。");

  return (
    <div className="hl-apps">
      <section className="hl-apps-summary" aria-label={t("应用概览")}>
        <div className="hl-apps-summary-head">
          <span className={`hl-apps-dot ${hasError ? "bad" : attention.length > 0 ? "warn" : "ok"}`} aria-hidden="true" />
          <b>{t("已装 {n} 个应用", { n: list.length })}</b>
        </div>
        <p className="hl-apps-summary-sub">{summarySub}</p>
      </section>

      {attention.length > 0 ? (
        <>
          <h3 className="hl-sub">{t("需要处理")}</h3>
          <ul className="plain set hl-rows hl-apps-list">
            {attention.map((app) => (
              <AppRow key={app.id} app={app} t={t} />
            ))}
          </ul>
        </>
      ) : null}

      {active.length > 0 ? (
        <>
          <h3 className="hl-sub">{t("已安装")}</h3>
          <ul className="plain set hl-rows hl-apps-list">
            {active.map((app) => (
              <AppRow key={app.id} app={app} t={t} />
            ))}
          </ul>
        </>
      ) : null}

      {disabled.length > 0 ? (
        <>
          <h3 className="hl-sub">{t("已停用")}</h3>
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
    ? t("启动失败")
    : app.waiting
      ? t("有新版 v{version} 待确认", { version: app.waiting.version })
      : !app.enabled
        ? t("已停用")
        : app.byDefault
          ? t("本城默认")
          : t("自行安装");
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
  const originLabel = app.byDefault ? (city ? t("{city} 默认安装", { city }) : t("城邦默认安装")) : t("自行安装");

  const onToggle = async (next: boolean): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      await setAppEnabled(app.id, next);
      toast(next ? t("已启用 {title}", { title }) : t("已停用 {title}", { title }));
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
      toast(t("已更新 {title} 到 v{version}", { title, version: nextVersion }));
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
      toast(t("已卸载 {title}", { title }));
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
          <b>{t("启动失败")}</b>
          <p>{app.error}</p>
        </section>
      ) : null}

      {app.waiting ? (
        <section className="hl-app-alert warn">
          <b>{t("有新版本 v{version} 等待确认", { version: app.waiting.version })}</b>
          <p>{t("新版请求了额外的权限或服务，确认后才会替换当前运行的版本。")}</p>
          {extraPerms.length > 0 || app.waiting.services.length > 0 ? (
            <ul className="hl-app-extra">
              {extraPerms.map((p) => (
                <li key={p.text}>{p.text}</li>
              ))}
              {app.waiting.services.map((s) => (
                <li key={s}>{t("新增服务：{service}", { service: serviceName(s, tSvc) })}</li>
              ))}
            </ul>
          ) : null}
          <div className="hl-app-alert-acts">
            <Button variant="primary" disabled={busy} onClick={() => void onUpdate()}>
              {t("同意并更新到 v{version}", { version: app.waiting.version })}
            </Button>
          </div>
        </section>
      ) : null}

      <ul className="plain set hl-rows">
        <li>
          <span>{t("启用此应用")}</span>
          <Switch checked={app.enabled} disabled={busy} aria-label={t("启用此应用")} onCheckedChange={(on) => void onToggle(on)} />
        </li>
      </ul>
      <p className="hl-foot">{t("停用后应用将暂停运行并从桌面隐藏，已保存的数据不会丢失。")}</p>

      <h3 className="hl-sub">{t("权限与服务")}</h3>
      <section className="hl-app-card">
        <div className="hl-app-card-label">{t("已授权限")}</div>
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
          <p className="meta">{t("仅读写应用自身的数据，不代你签名。")}</p>
        )}
      </section>

      {app.services.length > 0 ? (
        <ul className="plain set hl-rows hl-app-svcs">
          {app.services.map((s) => {
            const ok = activeServices.has(s);
            return (
              <li key={s}>
                <span>{serviceName(s, tSvc)}</span>
                {ok ? <span className="meta">{t("可用")}</span> : <span className="hl-app-pill bad">{t("不可用")}</span>}
              </li>
            );
          })}
        </ul>
      ) : null}

      <ul className="plain set hl-rows hl-app-danger">
        <li>
          <button type="button" className="link bad" disabled={busy} onClick={() => void onUninstall()}>
            {sure ? t("再点一次：卸载 {title}", { title }) : t("卸载此应用…")}
          </button>
        </li>
      </ul>
      <p className="hl-foot">
        {app.byDefault
          ? t("卸载只会移除应用本身，你在其中写下的记录仍保留在你的设备上。卸载后本城不会自动为你重新安装。")
          : t("卸载只会移除应用本身，你在其中写下的记录仍保留在你的设备上。")}
      </p>

      {err ? <p className="say bad">{err}</p> : null}
    </div>
  );
}
