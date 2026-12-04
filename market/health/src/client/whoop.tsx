import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { Sheet } from "@pol/ui-kit/sheet";
import { Activity } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Deps } from "./deps.ts";
import type { SyncResult, WhoopCode, WhoopStatus } from "./lib/health/whoop/sync.ts";
import { RowButton, TopBar, useSheetHost } from "./parts.tsx";

const t = domain("health");
const WHOOP_DASHBOARD = "https://developer-dashboard.whoop.com/";

const whoopFail = (code: WhoopCode): string => {
  switch (code) {
    case "network":
      return t("Couldn’t connect. Try again later.");
    case "slow":
      return t("Too many requests to WHOOP. Try again later.");
    case "reauth":
      return t("WHOOP authorization has expired. Connect again.");
    case "denied":
      return t("WHOOP authorization was canceled");
    case "state":
      return t("Authorization didn’t finish. Connect again.");
    case "client":
      return t("The Client ID or Client Secret isn’t correct.");
    case "none":
      return t("WHOOP isn’t connected");
    default:
      return t("WHOOP returned an unexpected response. Try again later.");
  }
};

/** 带着授权回来、却没换成 token 就走了（按了返回）：要说的话。用户在 Whoop 页上点了拒绝的，说已取消 */
export const abandonedText = (q: URLSearchParams): { bad: boolean; text: string } | null =>
  q.get("error") === "access_denied"
    ? { bad: true, text: whoopFail("denied") }
    : q.has("code") || q.has("error")
      ? { bad: true, text: whoopFail("state") }
      : null;

const syncedText = (r: SyncResult): { bad: boolean; text: string } | null =>
  !r.ok
    ? { bad: true, text: whoopFail(r.code) }
    : "skipped" in r
      ? null
      : { bad: false, text: t("Synced {n, number} {n, plural, one {record} other {records}} from WHOOP", { n: r.written }) };

/** stamp：应用里的数据变了就会变（app.tsx 的 version）。WHOOP 授权在别处完成时，行上的状态跟着重读 */
export function WhoopRow({
  deps,
  changed,
  stamp,
  dbReady = true,
}: {
  deps: Deps;
  changed: () => void;
  stamp?: number | undefined;
  dbReady?: boolean;
}) {
  const host = useSheetHost();
  const [status, setStatus] = useState<WhoopStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [id, setId] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ bad: boolean; text: string } | null>(null);
  const live = useRef(true);
  const seq = useRef(0);
  const reload = useCallback(() => {
    const n = ++seq.current;
    void deps.whoop.status().then(
      (s) => live.current && n === seq.current && setStatus(s),
      () => live.current && n === seq.current && setStatus({ state: "none" }),
    );
  }, [deps]);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: stamp 一变就重读
  useEffect(() => reload(), [reload, stamp]);

  const leaving = useRef(false);
  useEffect(
    () =>
      deps.onPageShow(() => {
        leaving.current = false;
      }),
    [deps],
  );
  const connect = async () => {
    if (!id.trim() || !secret.trim() || leaving.current) return;
    leaving.current = true;
    try {
      deps.leave(await deps.whoop.begin(id, secret));
    } catch {
      leaving.current = false;
      setMsg({ bad: true, text: whoopFail("server") });
    }
  };
  const sync = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await deps.whoop.sync({ force: true });
      if (!live.current) return;
      setMsg(syncedText(r));
      if (r.ok && "written" in r && r.written) changed();
    } catch {
      if (live.current) setMsg({ bad: true, text: whoopFail("server") });
    } finally {
      if (live.current) {
        setBusy(false);
        reload();
      }
    }
  };
  const disconnect = async () => {
    try {
      await deps.whoop.disconnect();
      setMsg(null);
    } catch {
      setMsg({ bad: true, text: t("Couldn’t finish. Try again.") });
    }
    reload();
  };
  const copy = async () =>
    deps.shell.toast((await deps.copy(deps.whoopRedirect).catch(() => false)) ? t("Copied") : t("Couldn’t copy. Copy it manually."));

  const on = status?.state === "connected";
  const value = !status
    ? null
    : on
      ? status.lastSync
        ? t("Synced {at}", { at: fmt.stamp(status.lastSync) })
        : t("Connected")
      : status.state === "reauth"
        ? t("Reconnect needed")
        : t("Not connected");
  return (
    <>
      <RowButton
        icon={<Activity />}
        label="WHOOP"
        value={value}
        tone={on ? "ok" : status?.state === "reauth" ? "warn" : undefined}
        onClick={() => {
          setMsg(null);
          setOpen(true);
        }}
      />
      <Sheet
        open={open}
        onOpenChange={setOpen}
        title="WHOOP"
        closeLabel={t("Close")}
        {...(msg?.bad ? { error: msg.text } : {})}
        container={host}
        actions={
          !status ? null : on ? (
            <>
              <Button variant="primary" disabled={busy || !dbReady} onClick={() => void sync()}>
                {t("Sync Now")}
              </Button>
              <Button variant="ghost" onClick={() => void disconnect()}>
                {t("Disconnect")}
              </Button>
            </>
          ) : (
            <Button variant="primary" disabled={!id.trim() || !secret.trim() || !dbReady} onClick={() => void connect()}>
              {t("Connect WHOOP")}
            </Button>
          )
        }
      >
        {on ? (
          <>
            <p className="h-help">{status.lastSync ? t("Last synced {at}", { at: fmt.stamp(status.lastSync) }) : t("Not synced yet")}</p>
            {dbReady ? null : <p className="h-m">{t("Available once the database on this device is open.")}</p>}
          </>
        ) : status ? (
          <>
            {status.state === "reauth" ? <p className="h-warn">{t("WHOOP authorization has expired. Connect again.")}</p> : null}
            <p className="h-help">{t("Connect with your own WHOOP developer app. You only need to set this up once.")}</p>
            {dbReady ? null : <p className="h-m">{t("Available once the database on this device is open.")}</p>}
            <ol className="h-steps">
              <li>
                <span>{t("Create an app in the WHOOP developer dashboard.")}</span>
                <a className="h-ext" href={WHOOP_DASHBOARD} target="_blank" rel="noopener noreferrer">
                  {t("Open WHOOP Developer Dashboard")}
                  <span aria-hidden="true"> ↗</span>
                </a>
              </li>
              <li>
                <span>{t("Set the Redirect URL to this address.")}</span>
                <div className="h-copy">
                  <code>{deps.whoopRedirect}</code>
                  <Button variant="ghost" onClick={() => void copy()}>
                    {t("Copy")}
                  </Button>
                </div>
              </li>
              <li>
                <span>{t("Enter the app’s Client ID and Client Secret.")}</span>
                <Input label="Client ID" value={id} onChange={(e) => setId(e.target.value)} autoComplete="off" />
                <Input
                  label="Client Secret"
                  type="password"
                  value={secret}
                  onChange={(e) => setSecret(e.target.value)}
                  autoComplete="off"
                />
              </li>
            </ol>
          </>
        ) : null}
        {msg && !msg.bad ? (
          <p className="h-ok" role="status">
            {msg.text}
          </p>
        ) : null}
        <p className="h-help">
          {t("Data passes through this app’s server and isn’t stored. After you switch devices or restore a backup, connect again.", {
            $key: true,
          })}
        </p>
      </Sheet>
    </>
  );
}

/** Whoop 授权完跳回 /health/whoop?code=…&state=…：库开好后取出查询串（同时从地址栏拿掉），换 token、同步一次，回到「更多」。
    没有查询串（比如从「更多」按返回回到这里）就直接回去，不提示 */
export function WhoopReturn({
  deps,
  ready,
  done,
  back,
}: {
  deps: Deps;
  ready: boolean;
  done: (msg: { bad: boolean; text: string } | null, here: boolean) => void;
  back: () => void;
}) {
  const ran = useRef(false);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  useEffect(() => {
    if (!ready || ran.current) return;
    ran.current = true;
    const q = deps.takeQuery();
    if (!q.has("code") && !q.has("error")) return done(null, here.current);
    void (async () => {
      try {
        const c = await deps.whoop.complete(q);
        if (!c.ok) return done({ bad: true, text: whoopFail(c.code) }, here.current);
        done(syncedText(await deps.whoop.sync({ force: true })) ?? { bad: false, text: t("WHOOP connected") }, here.current);
      } catch {
        done({ bad: true, text: whoopFail("server") }, here.current);
      }
    })();
  }, [ready, deps, done]);
  const leave = () => {
    if (!ran.current) {
      ran.current = true;
      const msg = abandonedText(deps.takeQuery());
      if (msg) done(msg, false);
    }
    back();
  };
  return (
    <div className="h-page">
      <TopBar title="WHOOP" back="page" onBack={leave} />
      <p className="h-note">{t("Connecting to WHOOP…")}</p>
    </div>
  );
}
