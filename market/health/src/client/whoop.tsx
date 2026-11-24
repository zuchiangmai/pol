/* WHOOP（需求 5.3）：「更多」里的一行（显示状态；点开一张纸：没连接是分步的连接说明，连上了是同步、断开），和 Whoop 授权完跳回来的 /health/whoop。
   用户自备 Whoop 开发者应用：自己在 WHOOP 开发者后台（developer-dashboard.whoop.com，新窗口打开）建应用、登记回调地址，把 Client ID / Secret 填在这里。
   逻辑在 lib/health/whoop/sync.ts；这里只管界面文字。说明照实写：数据和授权经中转服务器，中转不存。 */

import { fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { Sheet } from "@pol/ui-kit/sheet";
import { Activity } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Deps } from "./deps.ts";
import type { T } from "./face.ts";
import type { SyncResult, WhoopCode, WhoopStatus } from "./lib/health/whoop/sync.ts";
import { RowButton, TopBar, useSheetHost } from "./parts.tsx";

/** 用户在这里建自己的 Whoop 开发者应用（2026-11-17 用户实际用的地址） */
export const WHOOP_DASHBOARD = "https://developer-dashboard.whoop.com/";

export const whoopFail = (t: T, code: WhoopCode): string => {
  switch (code) {
    case "network":
      return t("无法连接，请稍后再试");
    case "slow":
      return t("WHOOP 请求过于频繁，请稍后再试");
    case "reauth":
      return t("WHOOP 授权已失效，请重新连接");
    case "denied":
      return t("已取消 WHOOP 授权");
    case "state":
      return t("授权未完成，请重新连接");
    case "client":
      return t("Client ID 或 Client Secret 有误");
    case "none":
      return t("尚未连接 WHOOP");
    default:
      return t("WHOOP 返回异常，请稍后再试");
  }
};

/** 带着授权回来、却没换成 token 就走了（按了返回）：要说的话。用户在 Whoop 页上点了拒绝的，说已取消 */
export const abandonedText = (t: T, q: URLSearchParams): { bad: boolean; text: string } | null =>
  q.get("error") === "access_denied"
    ? { bad: true, text: whoopFail(t, "denied") }
    : q.has("code") || q.has("error")
      ? { bad: true, text: whoopFail(t, "state") }
      : null;

export const syncedText = (t: T, r: SyncResult): { bad: boolean; text: string } | null =>
  !r.ok
    ? { bad: true, text: whoopFail(t, r.code) }
    : "skipped" in r
      ? null
      : { bad: false, text: t("WHOOP 已同步 {n, number} 条", { n: r.written }) };

/** stamp：应用里的数据变了就会变（app.tsx 的 version）。WHOOP 授权在别处完成时，行上的状态跟着重读 */
export function WhoopRow({
  deps,
  changed,
  stamp,
  dbReady = true,
  t,
}: {
  deps: Deps;
  changed: () => void;
  stamp?: number | undefined;
  dbReady?: boolean;
  t: T;
}) {
  const host = useSheetHost();
  const [status, setStatus] = useState<WhoopStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [id, setId] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ bad: boolean; text: string } | null>(null);
  const live = useRef(true);
  /* 连着重读几次时只认最后一次的结果：早发的晚回来不能盖掉新的 */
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

  /* 连接不设 busy：从 Whoop 页按返回时浏览器可能原样恢复这一页（bfcache），按钮不能一直是灰的 */
  /* 连按两下只算一次：第二次 begin 会换掉 state，第一次跳回来就对不上了。从 Whoop 页按返回、浏览器原样恢复这一页时（pageshow），再放开 */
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
      setMsg({ bad: true, text: whoopFail(t, "server") });
    }
  };
  const sync = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await deps.whoop.sync({ force: true });
      if (!live.current) return;
      setMsg(syncedText(t, r));
      if (r.ok && "written" in r && r.written) changed();
    } catch {
      if (live.current) setMsg({ bad: true, text: whoopFail(t, "server") });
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
      setMsg({ bad: true, text: t("操作失败") });
    }
    reload();
  };
  const copy = async () =>
    deps.shell.toast((await deps.copy(deps.whoopRedirect).catch(() => false)) ? t("已复制") : t("复制失败，请手动复制"));

  const on = status?.state === "connected";
  /* 连着的写上次同步的时间：一眼看得出同步到了哪天 */
  const value = !status
    ? null
    : on
      ? status.lastSync
        ? t("已同步 {at}", { at: fmt.stamp(status.lastSync) })
        : t("已连接")
      : status.state === "reauth"
        ? t("需重新连接")
        : t("未连接");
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
        closeLabel={t("关闭")}
        {...(msg?.bad ? { error: msg.text } : {})}
        container={host}
        actions={
          !status ? null : on ? (
            <>
              <Button variant="primary" disabled={busy || !dbReady} onClick={() => void sync()}>
                {t("立即同步")}
              </Button>
              <Button variant="ghost" onClick={() => void disconnect()}>
                {t("断开")}
              </Button>
            </>
          ) : (
            <Button variant="primary" disabled={!id.trim() || !secret.trim() || !dbReady} onClick={() => void connect()}>
              {t("连接 WHOOP")}
            </Button>
          )
        }
      >
        {on ? (
          <>
            <p className="h-help">{status.lastSync ? t("上次同步：{at}", { at: fmt.stamp(status.lastSync) }) : t("尚未同步")}</p>
            {dbReady ? null : <p className="h-m">{t("本机数据库打开后才能使用")}</p>}
          </>
        ) : status ? (
          <>
            {status.state === "reauth" ? <p className="h-warn">{t("WHOOP 授权已失效，请重新连接")}</p> : null}
            <p className="h-help">{t("使用你自己的 WHOOP 开发者应用连接，只需设置一次")}</p>
            {/* 授权跳回来要等库开好才换得成 token：库没开时先别去 */}
            {dbReady ? null : <p className="h-m">{t("本机数据库打开后才能使用")}</p>}
            <ol className="h-steps">
              <li>
                <span>{t("在 WHOOP 开发者后台新建应用")}</span>
                <a className="h-ext" href={WHOOP_DASHBOARD} target="_blank" rel="noopener noreferrer">
                  {t("打开 WHOOP 开发者后台")}
                  <span aria-hidden="true"> ↗</span>
                </a>
              </li>
              <li>
                <span>{t("Redirect URL 填写这个地址")}</span>
                <div className="h-copy">
                  <code>{deps.whoopRedirect}</code>
                  <Button variant="ghost" onClick={() => void copy()}>
                    {t("复制")}
                  </Button>
                </div>
              </li>
              <li>
                <span>{t("填入应用的 Client ID 和 Client Secret")}</span>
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
        {/* 出错的话交给纸的 error：念出来，排在按钮正上方 */}
        {msg && !msg.bad ? (
          <p className="h-ok" role="status">
            {msg.text}
          </p>
        ) : null}
        <p className="h-help">
          {t("数据经本应用的服务器中转，不会保存。换设备或还原备份后需重新连接", {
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
  t,
}: {
  deps: Deps;
  ready: boolean;
  /** here：还在这一页（没按返回走开）。走开了只报结果，不再把人拉回「更多」 */
  done: (msg: { bad: boolean; text: string } | null, here: boolean) => void;
  back: () => void;
  t: T;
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
        if (!c.ok) return done({ bad: true, text: whoopFail(t, c.code) }, here.current);
        done(syncedText(t, await deps.whoop.sync({ force: true })) ?? { bad: false, text: t("已连接 WHOOP") }, here.current);
      } catch {
        done({ bad: true, text: whoopFail(t, "server") }, here.current);
      }
    })();
  }, [ready, deps, done, t]);
  /* 库还没开好就按返回：这次带回来的授权用不上了，说一声没连上，不能悄悄丢掉（查询串这时才取走，免得别处再用） */
  const leave = () => {
    if (!ran.current) {
      ran.current = true;
      const msg = abandonedText(t, deps.takeQuery());
      if (msg) done(msg, false);
    }
    back();
  };
  return (
    <div className="h-page">
      <TopBar title="WHOOP" back="page" onBack={leave} t={t} />
      <p className="h-note">{t("正在连接 WHOOP…")}</p>
    </div>
  );
}
