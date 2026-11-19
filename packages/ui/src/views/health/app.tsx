/* 健康（用户版）的界面：按地址挑一页。依赖（库、钥匙、收件循环）从外面给，测试里换成假的。
     health            首页（最近值）            home.tsx
     health/id         身份码（全屏）            identity.tsx
     health/d/<设备>    自助短码                 self.tsx
     health/s/<设备>    seca 自助检测            seca-self.tsx
     health/add        手动填写                 manual.tsx
     health/review     待确认                   review.tsx
     health/more       更多（备份、导入）         more.tsx
     health/seca       身体成分报告（seca）       seca.tsx
     health/whoop      WHOOP 授权完跳回来         whoop.tsx
     health/share      给外部分析（导出 CSV）     share.tsx
     health/profile    我的档案（性别、出生年月、身高、体重）  personal.tsx
     health/licenses   开源许可（不用开库）       licenses.tsx
   打开时开库（worker）；库开好时同步一次 WHOOP（连接过、离上次超过 1 小时才真的去拉）；收件轮询只在页面开着时：打开、切回前台、每 5 分钟；出示身份码或扫自助码后 1 小时内每 30 秒（poll.ts）。
   收到的结果自动入库，过程显示进度面板；没有检测室公钥清单时（未配置）不轮询、不显示进度。 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { BodyScan, Counts, LatestRow } from "./db/handlers.ts";
import type { Deps, ViewOs } from "./deps.ts";
import { BusyPage, Home } from "./home.tsx";
import { Identity } from "./identity.tsx";
import { Licenses } from "./licenses.tsx";
import { Manual } from "./manual.tsx";
import { dbView } from "./model.ts";
import { More } from "./more.tsx";
import { SideNav, Tabs } from "./parts.tsx";
import { ProfilePage } from "./personal.tsx";
import { createPoller, type Poller } from "./poll.ts";
import { Progress, progressOf } from "./progress.tsx";
import { Review } from "./review.tsx";
import { SecaReport } from "./seca.tsx";
import { SecaSelf } from "./seca-self.tsx";
import { SelfService } from "./self.tsx";
import { deviceOf, secaDeviceOf } from "./self-flow.ts";
import { Share } from "./share.tsx";
import { WhoopReturn } from "./whoop.tsx";

export function HealthApp({ os, sub, deps }: { os: ViewOs; sub: string; deps: Deps }) {
  const status = useSyncExternalStore(deps.db.subscribe, deps.db.status);
  const view = dbView(status);
  const ready = view === "ready";
  const [version, setVersion] = useState(0);
  const [rows, setRows] = useState<LatestRow[] | null>(null);
  /* 库开好了但读数据失败：首页说出来、给重试，不然一直停在等待页上 */
  const [readFailed, setReadFailed] = useState(false);
  const [counts, setCounts] = useState<Counts | null>(null);
  const [scans, setScans] = useState<BodyScan[] | null>(null);
  const [fresh, setFresh] = useState(0);
  const [dropped, setDropped] = useState(0);
  const [tip, setTip] = useState(true);
  const poller = useRef<Poller | null>(null);
  const retry = useCallback(() => void deps.db.open(), [deps]);
  /* 出示身份码时轮询还没起来（库在开）：记着，起来时就加速 */
  const wantBoost = useRef(false);
  const inbox = useSyncExternalStore(deps.inbox.subscribe, deps.inbox.state);

  /* 像原生 App 一样不跟双指缩放：CSS 的 touch-action 管大多数浏览器，旧的 iOS Safari 只认 gesture 事件。只在健康开着时 */
  useEffect(() => {
    const stop = (e: Event) => e.preventDefault();
    document.addEventListener("gesturestart", stop, { passive: false });
    return () => document.removeEventListener("gesturestart", stop);
  }, []);

  /* 打开页面就开库；离开页面收掉 worker，别的标签页才拿得到锁 */
  useEffect(() => {
    void deps.db.open();
    return () => deps.db.close();
  }, [deps]);

  const refresh = useCallback(() => setVersion((n) => n + 1), []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: version is how a refresh asks for a new reading
  useEffect(() => {
    if (!ready) return;
    let live = true;
    setReadFailed(false);
    Promise.all([deps.db.rpc.latest(), deps.db.rpc.counts(), deps.db.rpc.bodyScans()])
      .then(([r, c, b]) => {
        if (!live) return;
        setRows(r);
        setCounts(c);
        setScans(b);
      })
      .catch(() => {
        /* 页面关了（worker 收掉）时 live 已经是假的；库还开着却读不出来，就告诉首页 */
        if (live) setReadFailed(true);
      });
    return () => {
      live = false;
    };
  }, [ready, deps, version]);

  /* 被另一个标签页占着时每 3 秒自动再试一次（页面看得见时），别的标签页一关就能用 */
  useEffect(() => {
    if (view !== "busy") return;
    const timer = setInterval(() => {
      if (document.visibilityState !== "hidden") retry();
    }, 3000);
    return () => clearInterval(timer);
  }, [view, retry]);

  /* 收件轮询：只在页面开着、库开好、配置了检测室公钥时 */
  useEffect(() => {
    if (!ready || !deps.receiving) return;
    const p = createPoller({
      run: async () => {
        const r = await deps.inbox.pollOnce();
        if (r.saved) setFresh((n) => n + r.saved);
        if (r.dropped) setDropped((n) => n + r.dropped);
        if (r.saved || r.dropped) refresh();
      },
      visible: () => document.visibilityState !== "hidden",
      onVisible: (fn) => {
        const h = () => document.visibilityState === "visible" && fn();
        document.addEventListener("visibilitychange", h);
        return () => document.removeEventListener("visibilitychange", h);
      },
    });
    poller.current = p;
    p.start();
    if (wantBoost.current) {
      wantBoost.current = false;
      p.boost();
    }
    return () => {
      p.stop();
      poller.current = null;
    };
  }, [ready, deps, refresh]);
  const boost = useCallback(() => {
    wantBoost.current = true;
    poller.current?.boost();
  }, []);

  const go = useCallback((path: string) => os.go(path), [os]);
  const home = useCallback(() => os.go("health"), [os]);
  const nameOf = useCallback((id: string) => id.slice(0, 8), []);
  const device = deviceOf(sub);
  const secaDevice = secaDeviceOf(sub);
  /* seca 自助检测的保底：点了开始以后关了页面，下次打开健康应用（库开好时）再取一次结果；在检测页上由检测页自己取 */
  const onSecaPage = secaDevice !== null;
  useEffect(() => {
    if (!ready || onSecaPage) return;
    let live = true;
    void (async () => {
      if (!(await deps.seca.pending())) return;
      const r = await deps.seca.poll();
      if (live && r.state === "ready") {
        setFresh((n) => n + 1);
        refresh();
      }
    })().catch(() => {});
    return () => {
      live = false;
    };
  }, [ready, onSecaPage, deps, refresh]);
  /* WHOOP：库开好时同步一次（sync 自己看离上次够不够 1 小时）。授权跳回来的那一页自己同步 */
  const onWhoopPage = sub === "whoop";
  useEffect(() => {
    if (!ready || onWhoopPage) return;
    let live = true;
    void deps.whoop
      .sync()
      .then((r) => {
        if (live && r.ok && "written" in r && r.written) refresh();
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [ready, onWhoopPage, deps, refresh]);
  const whoopDone = useCallback(
    (msg: { bad: boolean; text: string } | null) => {
      if (msg) os.toast(msg.text, msg.bad);
      refresh();
      os.go("health/more");
    },
    [os, refresh],
  );

  const first = status.state === "ready" && status.first && tip;

  let page: React.ReactNode;
  let at: "home" | "add" | "more" | null = null;
  const needsDb = sub === "add" || sub === "review" || sub === "more" || sub === "seca" || sub === "whoop" || sub === "share" || sub === "profile";
  if (needsDb && view === "busy") page = <BusyPage onRetry={retry} back={home} />;
  else if (onWhoopPage) page = <WhoopReturn deps={deps} ready={ready} done={whoopDone} />;
  else if (sub === "id") page = <Identity deps={deps} onShown={boost} back={home} />;
  else if (sub === "licenses") page = <Licenses back={() => os.go("health/more")} />;
  else if (device) page = <SelfService deps={deps} device={device} onGot={boost} back={home} />;
  else if (secaDevice) page = <SecaSelf deps={deps} device={secaDevice} back={home} />;
  else if (sub === "add") {
    at = "add";
    page = <Manual deps={deps} back={home} saved={() => (refresh(), home())} changed={refresh} />;
  } else if (sub === "share") page = <Share deps={deps} ready={ready} back={() => os.go("health/more")} />;
  else if (sub === "profile") page = <ProfilePage deps={deps} back={() => os.go("health/more")} changed={refresh} />;
  else if (sub === "review") page = <Review deps={deps} back={home} changed={refresh} />;
  else if (sub === "seca") page = <SecaReport scans={ready ? scans : null} back={home} pdfFor={deps.seca.pdfFor} />;
  else if (sub === "more") {
    at = "more";
    page = <More deps={deps} back={home} changed={refresh} />;
  } else {
    at = "home";
    page = (
      <Home
        view={view}
        rows={rows}
        scans={scans}
        counts={counts}
        fresh={fresh}
        dropped={dropped}
        first={first}
        onDismissFirst={() => setTip(false)}
        onDismissFresh={() => setFresh(0)}
        onRetry={retry}
        readFailed={readFailed}
        onReload={refresh}
        go={go}
        nameOf={nameOf}
      />
    );
  }

  const shown = deps.receiving && ready ? progressOf(inbox) : null;
  return (
    <div className="frame health" data-db={view}>
      <div className="h-shell">
        <SideNav at={at} go={go} />
        <div className="h-body">{page}</div>
      </div>
      {at && ready ? <Tabs at={at} go={go} /> : null}
      {shown ? <Progress step={shown.step} index={inbox.index} total={inbox.total} /> : null}
    </div>
  );
}
