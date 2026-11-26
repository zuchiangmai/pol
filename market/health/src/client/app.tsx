/* 健康（用户版）的界面：按地址挑一页。依赖（库、钥匙、收件循环）从外面给，测试里换成假的。
     health            首页（最近值）            home.tsx
     health/id         身份码（全屏）            identity.tsx
     health/d/<设备>    自助短码                 self.tsx
     health/s/<设备>    自助检测（seca 或 ForceDecks，先问后端） self-device.tsx
     health/add        手动填写                 manual.tsx
     health/review     待确认                   review.tsx
     health/more       更多（备份、导入）         more.tsx
     health/seca       身体成分报告（seca）       seca.tsx
     health/whoop      WHOOP 授权完跳回来         whoop.tsx
     health/share      给外部分析（导出 CSV）     share.tsx
     health/profile    我的档案（性别、出生年月、身高、体重）  personal.tsx
     health/licenses   开源许可（不用开库）       licenses.tsx
     health/privacy    隐私说明（不用开库）       privacy.tsx
   打开时开库（worker）；库开好时同步一次 WHOOP（连接过、离上次超过 1 小时才真的去拉）；收件轮询只在页面开着时：打开、切回前台、每 5 分钟；出示身份码或扫自助码后 1 小时内每 30 秒（poll.ts）。
   收到的结果自动入库，过程显示进度面板；没有检测室公钥清单时（未配置）不轮询、不显示进度。 */

import { domain } from "@pol/locale/words";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppleRow } from "./apple-import.tsx";
import type { BodyScan, Counts, LatestRow } from "./db/handlers.ts";
import type { Deps } from "./deps.ts";
import type { Live } from "./face.ts";
import { type FdSession, sessionsOf } from "./fd-model.ts";
import { FdReport } from "./fd-report.tsx";
import { DbNotice, DbPage, Home, Notice, TakeCtx } from "./home.tsx";
import { Identity } from "./identity.tsx";
import { Licenses } from "./licenses.tsx";
import { LinkGive, LinkHub, LinkJoin } from "./link.tsx";
import { LinkRecords } from "./link-records.tsx";
import { Manual } from "./manual.tsx";
import { type DbShut, dbView } from "./model.ts";
import { More } from "./more.tsx";
import { SheetHost, SideNav, Tabs, TopBar } from "./parts.tsx";
import { ProfilePage } from "./personal.tsx";
import { createPoller, type Poller } from "./poll.ts";
import { Privacy } from "./privacy.tsx";
import { Progress, progressOf } from "./progress.tsx";
import { EditRecord } from "./record.tsx";
import { Review } from "./review.tsx";
import { ScanSheet } from "./scan-sheet.tsx";
import { SecaReport } from "./seca.tsx";
import { SelfService } from "./self.tsx";
import { SelfDevice } from "./self-device.tsx";
import { deviceOf, secaDeviceOf } from "./self-flow.ts";
import { Share } from "./share.tsx";
import { SourcePage, SourcesPage } from "./sources.tsx";
import { SyncPage } from "./sync-page.tsx";
import { abandonedText, WhoopReturn } from "./whoop.tsx";

const t = domain("health");

/** 底部导航的三页和各自的地址 */
type Tab = "home" | "add" | "more";
const TAB_PATH: Record<Tab, string> = { home: "health", add: "health/add", more: "health/more" };

export function HealthApp({ sub, deps, live, take }: { sub: string; deps: Deps; live: Live; take: () => void }) {
  const shell = deps.shell;
  const status = live.useDb((x) => x);
  /* 被占着、打不开时会自动或手动再试，试的那一下状态是 opening：页面照样按上次的失败显示，
     不然「更多」顶上的说明一闪一闪、下面的行跟着上下跳，点错行 */
  const raw = dbView(status);
  const lastFail = useRef<DbShut | null>(null);
  if (raw === "ready") lastFail.current = null;
  else if (raw !== "opening") lastFail.current = raw;
  const view = raw === "opening" && lastFail.current ? lastFail.current : raw;
  const ready = view === "ready";
  /* why it didn't open, as the worker said it: kept for the screen, so a report can say what happened */
  const dbDetail = status.state === "fail" ? status.detail : undefined;
  const [version, setVersion] = useState(0);
  /* 应用根：弹出的纸都挂在这里（parts.tsx 的 SheetHost） */
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [rows, setRows] = useState<LatestRow[] | null>(null);
  /* 库开好了但读数据失败：首页说出来、给重试，不然一直停在等待页上 */
  const [readFailed, setReadFailed] = useState(false);
  const [counts, setCounts] = useState<Counts | null>(null);
  const [scans, setScans] = useState<BodyScan[] | null>(null);
  const [fd, setFd] = useState<FdSession[] | null>(null);
  const [fresh, setFresh] = useState(0);
  const [dropped, setDropped] = useState(0);
  const [tip, setTip] = useState(true);
  /* pol: the Apple import's sheet is open from the 看板's getting-started card: keep that card until it closes, or the
     import's own data would take the card, and the sheet with its result, away the moment it lands */
  const [appleSheet, setAppleSheet] = useState(false);
  /* pol: the value entered by hand that is open on the board (record.tsx); another page closes it */
  const [editing, setEditing] = useState<LatestRow | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: sub is the page; moving to another one closes what was open
  useEffect(() => setEditing(null), [sub]);
  const poller = useRef<Poller | null>(null);
  /* 点了「重试」：按钮写「正在打开…」、灰着，直到这次打开有结果（每 3 秒的自动重试不算，免得字一闪一闪） */
  const [trying, setTrying] = useState(false);
  const retry = useCallback(() => void deps.db.open(), [deps]);
  const retryNow = useCallback(() => {
    setTrying(true);
    void deps.db.open().finally(() => setTrying(false));
  }, [deps]);
  /* 出示身份码时轮询还没起来（库在开）：记着，起来时就加速 */
  const wantBoost = useRef(false);
  const inbox = live.useInbox((x) => x);
  const scanAsk = live.useScan((x) => x);

  /* 像原生 App 一样不跟双指缩放：CSS 的 touch-action 管大多数浏览器，旧的 iOS Safari 只认 gesture 事件。只在健康开着时 */
  useEffect(() => deps.blockPinch(), [deps]);

  /* 打开页面就开库；离开页面收掉 worker，别的标签页才拿得到锁 */
  useEffect(() => {
    void deps.db.open();
    return () => void deps.db.close();
  }, [deps]);

  /* 页面离开、进了浏览器的暂存、在后台被冻住：马上放开库。不然它冻着占着锁，又回答不了「在这里使用」，
     重新扫码打开的页面会一直说「已在另一个标签页打开」。导入、导出、合并在跑时不放（跑完前不能切断）。
     回来（pageshow，含从暂存恢复）就再开 */
  useEffect(() => {
    /* only what this let go is opened again: a tab that gave the database to another (away) stays so */
    let letGo = false;
    const offHide = deps.onPageHide(() => {
      const st = deps.db.status().state;
      if (deps.db.working() || (st !== "ready" && st !== "opening")) return;
      letGo = true;
      void deps.db.close({ now: true });
    });
    const offShow = deps.onPageShow(() => {
      if (!letGo) return;
      letGo = false;
      void deps.db.open();
    });
    return () => {
      offHide();
      offShow();
    };
  }, [deps]);

  /* 让库（db/handoff.ts，在界面插件里建）：被占着、让出了时「在这里使用」请对方让 */
  const takeState = live.useTake((x) => x);

  /* a change here also tells LAN sync, which starts another session with the other devices */
  const refresh = useCallback(() => {
    setVersion((n) => n + 1);
    deps.lan.changed();
  }, [deps]);
  /* what a LAN sync session brought: read the database again */
  useEffect(() => deps.onLanSynced(() => setVersion((n) => n + 1)), [deps]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: version is how a refresh asks for a new reading
  useEffect(() => {
    if (!ready) return;
    let live = true;
    setReadFailed(false);
    Promise.all([deps.db.rpc.latest(), deps.db.rpc.counts(), deps.db.rpc.bodyScans(), deps.db.rpc.fdTrials()])
      .then(([r, c, b, f]) => {
        if (!live) return;
        setRows(r);
        setCounts(c);
        setScans(b);
        setFd(sessionsOf(f));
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
    if (raw !== "busy") return;
    const timer = setInterval(() => {
      if (deps.visible()) retry();
    }, 3000);
    /* back in front: try at once, not at the next tick (the other tab may have closed meanwhile) */
    const off = deps.onVisible(retry);
    return () => {
      clearInterval(timer);
      off();
    };
  }, [raw, retry, deps]);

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
      visible: deps.visible,
      onVisible: deps.onVisible,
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

  const go = useCallback((path: string) => shell.go(path), [shell]);
  const home = useCallback(() => shell.go("health"), [shell]);
  /* 点进去的页（待确认、身份码、身体成分、自助检测……）左上的返回：回到点进来的那个底部导航页，直接打开的回看板 */
  const tab = useRef<Tab>("home");
  const up = useCallback(() => shell.go(TAB_PATH[tab.current]), [shell]);
  const toMore = useCallback(() => shell.go("health/more"), [shell]);
  const toLink = useCallback(() => shell.go("health/link"), [shell]);
  /* WHOOP 授权跳回来那一页遇到库被占着、按了返回：这次带回来的授权用不上了，说一声 */
  const leaveWhoop = useCallback(() => {
    const msg = abandonedText(deps.takeQuery());
    if (msg) shell.toast(msg.text, msg.bad);
    shell.go("health/more");
  }, [deps, shell]);
  const nameOf = useCallback((id: string) => id.slice(0, 8), []);
  const device = deviceOf(sub);
  const secaDevice = secaDeviceOf(sub);
  /* seca 自助检测的保底：点了开始以后关了页面，下次打开健康应用（库开好时）再取一次结果；在检测页上由检测页自己取 */
  const onSecaPage = secaDevice !== null;
  useEffect(() => {
    if (!ready || onSecaPage) return;
    let live = true;
    void (async () => {
      /* pol: ForceDecks results that came while the page was shut, from a lease in the last 7 days */
      const fd = await deps.fd.catchUp().catch(() => 0);
      if (live && fd > 0) {
        setFresh((n) => n + fd);
        refresh();
      }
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
    (msg: { bad: boolean; text: string } | null, here: boolean) => {
      if (msg) shell.toast(msg.text, msg.bad);
      refresh();
      if (here) shell.go("health/more");
    },
    [shell, refresh],
  );

  const first = status.state === "ready" && status.first && tip;

  let page: React.ReactNode;
  let at: Tab | null = null;
  const needsDb =
    sub === "add" ||
    sub === "review" ||
    sub === "more" ||
    sub === "seca" ||
    sub === "whoop" ||
    sub === "share" ||
    sub === "profile" ||
    sub === "sources" ||
    sub === "sync" ||
    sub.startsWith("sources/");
  if (needsDb && view !== "opening" && view !== "ready") {
    /* 记录、更多照样是底部导航的一页：不放返回，导航在 */
    if (sub === "add" || sub === "more") at = sub;
    /* 更多：页照样摆出来，说明放在最上面（开源许可、检测室不用库）；记录没有返回：标题写这一页的名字，看得出在哪 */
    if (sub === "more")
      page = (
        <More
          deps={deps}
          changed={refresh}
          stamp={version}
          dbReady={false}
          notice={<DbNotice view={view} onRetry={retryNow} trying={trying} detail={dbDetail} />}
        />
      );
    else
      page = (
        <DbPage
          view={view}
          onRetry={retryNow}
          trying={trying}
          detail={dbDetail}
          {...(at ? { title: at === "add" ? t("记录") : t("更多") } : { back: onWhoopPage ? leaveWhoop : up })}
        />
      );
  } else if (onWhoopPage) page = <WhoopReturn deps={deps} ready={ready} done={whoopDone} back={toMore} />;
  else if (sub === "id") page = <Identity deps={deps} onShown={boost} back={up} />;
  else if (sub === "link") page = <LinkHub deps={deps} back={toMore} />;
  else if (sub === "link/join") page = <LinkJoin deps={deps} back={toLink} />;
  else if (sub === "link/give") page = <LinkGive deps={deps} back={toLink} />;
  else if (sub === "link/list") page = <LinkRecords deps={deps} back={toMore} />;
  else if (sub === "sync") page = <SyncPage deps={deps} back={toMore} />;
  else if (sub === "licenses") page = <Licenses back={toMore} />;
  else if (sub === "privacy") page = <Privacy back={toMore} />;
  else if (device) page = <SelfService deps={deps} device={device} onGot={boost} back={up} />;
  else if (secaDevice) page = <SelfDevice deps={deps} device={secaDevice} back={up} changed={refresh} />;
  else if (sub === "add") {
    at = "add";
    page = <Manual deps={deps} saved={() => (refresh(), home())} changed={refresh} />;
  } else if (sub === "share") page = <Share deps={deps} ready={ready} back={toMore} />;
  else if (sub === "sources") page = <SourcesPage deps={deps} ready={ready} back={toMore} stamp={version} />;
  else if (sub.startsWith("sources/"))
    page = (
      <SourcePage
        deps={deps}
        ready={ready}
        connector={decodeURIComponent(sub.slice("sources/".length))}
        back={() => shell.go("health/sources")}
        changed={refresh}
      />
    );
  else if (sub === "profile") page = <ProfilePage deps={deps} back={toMore} changed={refresh} />;
  else if (sub === "review") page = <Review deps={deps} back={up} changed={refresh} />;
  else if (sub === "seca") page = <SecaReport scans={ready ? scans : null} back={up} pdfFor={deps.seca.pdfFor} />;
  else if (sub === "fd") page = <FdReport sessions={ready ? fd : null} back={up} />;
  else if (sub === "more") {
    at = "more";
    page = <More deps={deps} changed={refresh} stamp={version} dbReady={ready} />;
  } else {
    at = "home";
    page = (
      <>
        <Home
          view={view}
          rows={rows}
          scans={scans}
          fd={fd}
          counts={counts}
          fresh={fresh}
          dropped={dropped}
          first={first}
          onDismissFirst={() => setTip(false)}
          onDismissFresh={() => setFresh(0)}
          onRetry={retryNow}
          trying={trying}
          readFailed={readFailed}
          dbDetail={dbDetail}
          onReload={refresh}
          go={go}
          nameOf={nameOf}
          open={setEditing}
          apple={<AppleRow deps={deps} changed={refresh} dbReady={ready} onOpen={setAppleSheet} />}
          keepStart={appleSheet}
        />
        <EditRecord deps={deps} row={ready ? editing : null} close={() => setEditing(null)} changed={refresh} />
      </>
    );
  }

  /* 记下最近在哪个底部导航页（提交以后再记：丢掉的那次渲染不算） */
  useEffect(() => {
    if (at) tab.current = at;
  });
  const shown = deps.receiving && ready ? progressOf(inbox) : null;
  return (
    <div className="frame health" data-db={view} ref={setRoot}>
      <SheetHost.Provider value={root}>
        <TakeCtx.Provider value={{ state: takeState, take }}>
          <div className="h-shell">
            <SideNav
              here={
                at ??
                (sub === "seca" || sub === "fd" || sub === "sync" || sub === "id"
                  ? sub
                  : sub === "link" || sub === "link/join" || sub === "link/give"
                    ? "link"
                    : null)
              }
              go={go}
              reports={{ seca: ready && !!scans?.length, fd: ready && !!fd?.length }}
            />
            <div className="h-body">{page}</div>
          </div>
          {scanAsk ? <ScanSheet key={scanAsk.title} ask={scanAsk} close={deps.closeScan} /> : null}
          {/* 看板等库开好再放导航（开不了时那一页只说原因）；记录、更多没有返回，导航一直在，才走得出去 */}
          {at && (ready || at !== "home") ? <Tabs at={at} go={go} /> : null}
          {shown ? <Progress step={shown.step} index={inbox.index} total={inbox.total} /> : null}
        </TakeCtx.Provider>
      </SheetHost.Provider>
    </div>
  );
}
