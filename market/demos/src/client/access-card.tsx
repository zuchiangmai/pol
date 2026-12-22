import { Button } from "@pol/ui-kit/button";
import { ConnectionControl, GeneratedCard } from "@pol/ui-kit/generative";
import { type ReactNode, useRef, useState } from "react";
import { appAccess, type pendingInputs } from "../chat.ts";
import type { DemosSnapshot } from "../model.ts";
import { AppBadge, type ShellAppLike } from "./app-badge.tsx";
import { botTitleOf, type DemosFace, type DemosTranslator, outcomeErrorMessage, pluginTitleOf } from "./shared.ts";

type Request = NonNullable<ReturnType<typeof pendingInputs>>;
type Props = {
  readonly snap: DemosSnapshot;
  readonly shellApps?: readonly ShellAppLike[] | undefined;
  readonly t: DemosTranslator;
} & (
  | { readonly ready: true; readonly items: { readonly apps: readonly string[]; readonly files: readonly string[] } }
  | {
      readonly ready: false;
      readonly items: Request;
      readonly configure: DemosFace["configure"];
      readonly answer: DemosFace["answer"];
      readonly attach: () => void;
      readonly reload: () => void;
    }
);

export function AccessCard(props: Props): ReactNode {
  const { snap, shellApps, t, items, ready } = props;
  const [working, setWorking] = useState("");
  const [error, setError] = useState("");
  const locked = useRef(false);
  const apps = items.apps.map((app) => ({
    app,
    title: pluginTitleOf(app, snap.plugins.find((item) => item.app === app)?.title, shellApps?.find((item) => item.name === app)?.title, t),
    ...appAccess(snap, app),
  }));
  const missing = ready ? [] : items.files.filter((file) => !items.uploads.includes(file));
  const remaining = ready ? 0 : apps.filter((item) => !item.connected).length + missing.length;
  const retry = !remaining && !ready && snap.active?.accessError;
  const disabled = snap.busy || snap.cityClosed || snap.mode !== "agent" || !!working;
  const title = ready ? t("Task Resumed") : apps.length ? t("Connect Apps") : t("Attach Files");

  const run = async (action: "skip" | "retry" | { app: string; device: boolean }) => {
    if (ready || locked.current || disabled) return;
    locked.current = true;
    setWorking(typeof action === "string" ? action : action.app);
    setError("");
    const { job, callId } = items;
    const fallback =
      action === "skip"
        ? t("Couldn’t send answer. Try again.")
        : action === "retry"
          ? t("Couldn’t resume. Try again.")
          : t("Couldn’t save Agent settings. Try again.");
    try {
      if (action === "retry") {
        await props.reload();
        return;
      }
      const result =
        action === "skip"
          ? await props.answer({ job, callId, allow: false, skip: true })
          : await props.configure({ connectApp: { job, callId, ...action } });
      if (!result.ok) setError(t(outcomeErrorMessage(result, fallback)));
    } catch {
      setError(fallback);
    } finally {
      setWorking("");
      locked.current = false;
    }
  };

  return (
    <GeneratedCard
      kind="authorization"
      state={ready ? "ready" : working ? "working" : error || retry ? "failed" : "pending"}
      className="dm-action-box"
      data-control="access"
      data-committed={ready ? "true" : "false"}
      aria-label={title}
    >
      <div className="dm-action-head">
        <h3 className="dm-action-title">{title}</h3>
        {!ready && !retry ? (
          <span className="dm-badge" role="status">
            {remaining ? t("{count} remaining", { count: remaining }) : snap.mode === "agent" ? t("Resuming…") : t("Unavailable")}
          </span>
        ) : null}
      </div>
      {!ready && items.prompt ? (
        <div className="dm-access-reason" dir="auto">
          {items.prompt}
        </div>
      ) : null}
      {apps.map(({ app, title, connected, device, available }) => (
        <div data-plugin-app={app} key={`app-${app}`}>
          <ConnectionControl
            title={title}
            icon={<AppBadge app={app} plugins={snap.plugins} shellApps={shellApps} />}
            state={ready || connected ? "ready" : working === app ? "working" : !available ? "failed" : "pending"}
            status={
              ready || connected
                ? t("Connected")
                : !available
                  ? t("Unavailable")
                  : device
                    ? t("Bots on This Device")
                    : botTitleOf(snap.activeBot, t)
            }
          >
            {!ready && !connected && available ? (
              <Button
                data-emphasis="primary"
                variant="primary"
                aria-label={t("Connect {app}", { app: title })}
                disabled={disabled}
                onClick={() => void run({ app, device })}
              >
                {working === app ? t("Connecting…") : t("Connect")}
              </Button>
            ) : null}
          </ConnectionControl>
        </div>
      ))}
      {items.files.map((file) => (
        <div className="dm-control-row" key={`file-${file}`}>
          <div className="dm-work-main">
            <strong className="dm-work-title" dir="auto">
              {file}
            </strong>
          </div>
          {missing.includes(file) ? (
            <span className="dm-badge">{t("Waiting")}</span>
          ) : (
            <span className="dm-badge" data-tone="ok">
              ✓ {t("Received")}
            </span>
          )}
        </div>
      ))}
      {error || retry ? <div role="alert">{error || t("Couldn’t resume. Try again.")}</div> : null}
      {!ready && (remaining > 0 || retry) ? (
        <div className="dm-acts">
          {retry ? (
            <Button variant="primary" disabled={disabled} onClick={() => void run("retry")}>
              {t("Retry")}
            </Button>
          ) : null}
          {missing.length > 0 ? (
            <Button variant="primary" disabled={disabled} onClick={props.attach}>
              {t("Attach Files")}
            </Button>
          ) : null}
          <Button variant="ghost" disabled={disabled} onClick={() => void run("skip")}>
            {t("Skip")}
          </Button>
        </div>
      ) : null}
    </GeneratedCard>
  );
}
