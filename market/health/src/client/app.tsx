/* 健康（用户版）的界面：按地址挑一页。所有数据源、轮询、定时器与写操作均由 controller.ts 经 HealthKit 提供，组件只拿 props。 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { LatestRow } from "./db/handlers.ts";
import type { HealthKit, T } from "./face.ts";
import { DbNotice, DbPage, Home } from "./home.tsx";
import { Identity } from "./identity.tsx";
import { Licenses } from "./licenses.tsx";
import { LinkGive, LinkHub, LinkJoin } from "./link.tsx";
import { LinkRecords } from "./link-records.tsx";
import { Manual } from "./manual.tsx";
import { type DbShut, dbView } from "./model.ts";
import { More } from "./more.tsx";
import { SheetHost, SideNav, Tabs } from "./parts.tsx";
import { ProfilePage } from "./personal.tsx";
import { Privacy } from "./privacy.tsx";
import { Progress, progressOf } from "./progress.tsx";
import { EditRecord } from "./record.tsx";
import { Review } from "./review.tsx";
import { ScanSheet } from "./scan-sheet.tsx";
import { SecaReport } from "./seca.tsx";
import { SecaSelf } from "./seca-self.tsx";
import { SelfService } from "./self.tsx";
import { deviceOf, secaDeviceOf } from "./self-flow.ts";
import { Share } from "./share.tsx";
import { SourcePage, SourcesPage } from "./sources.tsx";
import { SyncPage } from "./sync-page.tsx";
import { abandonedText, WhoopReturn } from "./whoop.tsx";

/** 底部导航的三页和各自的地址 */
type Tab = "home" | "add" | "more";
const TAB_PATH: Record<Tab, string> = { home: "health", add: "health/add", more: "health/more" };

export function HealthApp({ sub, k, t }: { sub: string; k: HealthKit; t: T }) {
  const { a } = k;
  const status = k.useDb((x) => x);
  /* 被占着、打不开时会自动或手动再试，试的那一下状态是 opening：页面照样按上次的失败显示，
     不然「更多」顶上的说明一闪一闪、下面的行跟着上下跳，点错行 */
  const raw = dbView(status);
  const lastFail = useRef<DbShut | null>(null);
  if (raw === "ready") lastFail.current = null;
  else if (raw !== "opening") lastFail.current = raw;
  const view = raw === "opening" && lastFail.current ? lastFail.current : raw;
  const ready = view === "ready";
  /* 应用根：弹出的纸都挂在这里（parts.tsx 的 SheetHost） */
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const board = k.useBoard((x) => x);
  const [tip, setTip] = useState(true);
  /* pol: the value entered by hand that is open on the board (record.tsx); another page closes it */
  const [editing, setEditing] = useState<LatestRow | null>(null);
  useEffect(() => {
    void sub;
    setEditing(null);
  }, [sub]);
  /* 点了「重试」：按钮写「正在打开…」、灰着，直到这次打开有结果（每 3 秒的自动重试不算，免得字一闪一闪） */
  const [trying, setTrying] = useState(false);
  const retryNow = useCallback(() => {
    setTrying(true);
    void a.retryDb().finally(() => setTrying(false));
  }, [a]);

  const inbox = k.useInbox((x) => x);
  const scanAsk = k.useScan((x) => x);
  const takeState = k.useTake((x) => x);

  /* Activate DB open, pinch blocker, and pollers while HealthApp is mounted; report active route. */
  useEffect(() => a.mount(), [a]);
  useEffect(() => {
    a.setRoute(sub);
  }, [a, sub]);

  const go = useCallback((path: string) => a.go(path), [a]);
  const home = useCallback(() => a.go("health"), [a]);
  /* 点进去的页（待确认、身份码、身体成分、自助检测……）左上的返回：回到点进来的那个底部导航页，直接打开的回看板 */
  const tab = useRef<Tab>("home");
  const up = useCallback(() => a.go(TAB_PATH[tab.current]), [a]);
  const toMore = useCallback(() => a.go("health/more"), [a]);
  const toLink = useCallback(() => a.go("health/link"), [a]);
  /* WHOOP 授权跳回来那一页遇到库被占着、按了返回：这次带回来的授权用不上了，说一声 */
  const leaveWhoop = useCallback(() => {
    const msg = abandonedText(t, a.whoopTakeQuery());
    if (msg) a.toast(msg.text, msg.bad);
    a.go("health/more");
  }, [a, t]);
  const nameOf = useCallback((id: string) => id.slice(0, 8), []);
  const device = deviceOf(sub);
  const secaDevice = secaDeviceOf(sub);
  const onWhoopPage = sub === "whoop";
  const whoopDone = useCallback(
    (msg: { bad: boolean; text: string } | null, here: boolean) => {
      if (msg) a.toast(msg.text, msg.bad);
      a.refresh();
      if (here) a.go("health/more");
    },
    [a],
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
          k={k}
          dbReady={false}
          notice={<DbNotice view={view} onRetry={retryNow} trying={trying} takeState={takeState} onTake={a.take} t={t} />}
          t={t}
        />
      );
    else
      page = (
        <DbPage
          view={view}
          onRetry={retryNow}
          trying={trying}
          takeState={takeState}
          onTake={a.take}
          t={t}
          {...(at ? { title: at === "add" ? t("记录") : t("更多") } : { back: onWhoopPage ? leaveWhoop : up })}
        />
      );
  } else if (onWhoopPage) page = <WhoopReturn k={k} ready={ready} done={whoopDone} back={toMore} t={t} />;
  else if (sub === "id") page = <Identity k={k} onShown={a.boost} back={up} t={t} />;
  else if (sub === "link") page = <LinkHub k={k} back={toMore} t={t} />;
  else if (sub === "link/join") page = <LinkJoin k={k} back={toLink} t={t} />;
  else if (sub === "link/give") page = <LinkGive k={k} back={toLink} t={t} />;
  else if (sub === "link/list") page = <LinkRecords k={k} back={toMore} t={t} />;
  else if (sub === "sync") page = <SyncPage k={k} back={toMore} t={t} />;
  else if (sub === "licenses") page = <Licenses back={toMore} t={t} />;
  else if (sub === "privacy") page = <Privacy back={toMore} t={t} />;
  else if (device) page = <SelfService k={k} device={device} onGot={a.boost} back={up} t={t} />;
  else if (secaDevice) page = <SecaSelf k={k} device={secaDevice} back={up} t={t} />;
  else if (sub === "add") {
    at = "add";
    page = <Manual k={k} saved={home} t={t} />;
  } else if (sub === "share") page = <Share k={k} ready={ready} back={toMore} t={t} />;
  else if (sub === "sources") page = <SourcesPage k={k} back={toMore} t={t} />;
  else if (sub.startsWith("sources/"))
    page = (
      <SourcePage
        k={k}
        ready={ready}
        connector={decodeURIComponent(sub.slice("sources/".length))}
        back={() => a.go("health/sources")}
        t={t}
      />
    );
  else if (sub === "profile") page = <ProfilePage k={k} back={toMore} t={t} />;
  else if (sub === "review") page = <Review k={k} back={up} t={t} />;
  else if (sub === "seca") page = <SecaReport scans={ready ? board.scans : null} back={up} pdfFor={a.secaPdfFor} t={t} />;
  else if (sub === "more") {
    at = "more";
    page = <More k={k} dbReady={ready} t={t} />;
  } else {
    at = "home";
    page = (
      <>
        <Home
          view={view}
          rows={board.rows}
          scans={board.scans}
          counts={board.counts}
          fresh={board.fresh}
          dropped={board.dropped}
          first={first}
          onDismissFirst={() => setTip(false)}
          onDismissFresh={a.dismissFresh}
          onRetry={retryNow}
          trying={trying}
          readFailed={board.readFailed}
          onReload={a.refresh}
          takeState={takeState}
          onTake={a.take}
          go={go}
          nameOf={nameOf}
          open={setEditing}
          t={t}
        />
        <EditRecord k={k} row={ready ? editing : null} close={() => setEditing(null)} t={t} />
      </>
    );
  }

  /* 记下最近在哪个底部导航页（提交以后再记：丢掉的那次渲染不算） */
  useEffect(() => {
    if (at) tab.current = at;
  });
  const shown = a.receiving && ready ? progressOf(inbox) : null;
  return (
    <div className="frame health" data-db={view} ref={setRoot}>
      <SheetHost.Provider value={root}>
        <div className="h-shell">
          <SideNav at={at} go={go} t={t} />
          <div className="h-body">{page}</div>
        </div>
        {scanAsk ? <ScanSheet key={scanAsk.title} ask={scanAsk} close={a.closeScan} t={t} /> : null}
        {/* 看板等库开好再放导航（开不了时那一页只说原因）；记录、更多没有返回，导航一直在，才走得出去 */}
        {at && (ready || at !== "home") ? <Tabs at={at} go={go} t={t} /> : null}
        {shown ? <Progress step={shown.step} index={inbox.index} total={inbox.total} t={t} /> : null}
      </SheetHost.Provider>
    </div>
  );
}
