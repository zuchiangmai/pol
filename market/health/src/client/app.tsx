import { domain } from "@pol/locale/words";
import { Activity, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AiSettings } from "./ai/ai-settings.tsx";
import { AiTrust } from "./ai/ai-trust.tsx";
import { AllData, CategoryCard } from "./all-data.tsx";
import { BikePage } from "./board/bike-page.tsx";
import { Board, RiskRow, WithHeart } from "./board/board.tsx";
import { CheckInGuide, guideOf } from "./board/check-in-guide.tsx";
import { dueStamps } from "./board/check-ins.tsx";
import { riderOf } from "./board/cvd-data.ts";
import { CvdPage, hasBoardCard } from "./board/cvd-page.tsx";
import { CvdSurvey } from "./board/cvd-survey.tsx";
import type { SleepBoard } from "./board/sleep-card.tsx";
import { SleepHero } from "./board/sleep-hero.tsx";
import { SleepDetail } from "./board/sleep-page.tsx";
import { TODAY_CODES } from "./board/today.tsx";
import { codeIn, UsualPage } from "./board/usual-page.tsx";
import { Chat } from "./chat/chat.tsx";
import { localToday } from "./day.ts";
import type { Counts } from "./db/handlers.ts";
import type { Deps } from "./deps.ts";
import { DynamoReport } from "./devices/dynamo/dynamo-report.tsx";
import { type FdSession, sessionsOf } from "./devices/forcedecks/fd-model.ts";
import { FdReport } from "./devices/forcedecks/fd-report.tsx";
import { DEVICES, deviceTitle, KINDS, type Kind, kindOf } from "./devices/registry.tsx";
import { SecaReport } from "./devices/seca/seca.tsx";
import { SelfService } from "./devices/self.tsx";
import { SelfDevice, scanDevice } from "./devices/self-device.tsx";
import { deviceOf, secaDeviceOf } from "./devices/self-flow.ts";
import { watchTests } from "./devices/self-watch.ts";
import { StampBookProvider, visitsOf } from "./devices/visit/book.ts";
import { keepStamped, latestOf, readStamped } from "./devices/visit/stamped.ts";
import type { Stamped } from "./devices/visit/visits.ts";
import { BackupAsk } from "./export/backup-ask.tsx";
import { Share } from "./export/share.tsx";
import type { Live } from "./face.ts";
import { DbNotice, DbPage, Home, TakeCtx } from "./home.tsx";
import { Identity } from "./identity.tsx";
import { LabPages } from "./lab/lab.tsx";
import { latestGroups } from "./latest-groups.ts";
import { reachOf, whenIdle } from "./lib/calm.ts";
import type { BodyScan } from "./lib/health/db/lab-results.ts";
import type { LatestRow } from "./lib/health/db/latest.ts";
import type { DayValue } from "./lib/health/db/recent-days.ts";
import type { BikeRide } from "./lib/health/lab/bike.ts";
import type { DynamoMode, DynamoTest } from "./lib/health/lab/dynamo.ts";
import { addDays } from "./lib/health/score/sleep/clock.ts";
import { FRESH_DAYS, USUAL_DAYS } from "./lib/health/score/usual.ts";
import { LibraryPage } from "./library/library-page.tsx";
import { packOfHash } from "./library/library-view.ts";
import { Licenses } from "./licenses.tsx";
import { LinkGive, LinkHub, LinkJoin } from "./link/link.tsx";
import { LinkRecords } from "./link/link-records.tsx";
import { CANTEEN_PATH, CanteenPage } from "./meals/canteen-page.tsx";
import { HOME_MEALS } from "./meals/home.ts";
import type { MealsBoard } from "./meals/meals-data.ts";
import { MealsPage } from "./meals/meals-page.tsx";
import { type DbShut, dbView } from "./model.ts";
import { More } from "./more.tsx";
import { SideNav, Tabs } from "./nav.tsx";
import { copier, Failed, Opening, SheetHost, TopBar } from "./parts.tsx";
import { ProfilePage } from "./personal.tsx";
import { createPoller, type Poller } from "./poll.ts";
import { Privacy } from "./privacy.tsx";
import { Progress, progressOf } from "./progress.tsx";
import { EditRecord } from "./record.tsx";
import { References } from "./references.tsx";
import { Review } from "./review.tsx";
import { isLeaving } from "./room/door.tsx";
import { liveStayOf, useRoom, useStayList } from "./room/room-data.ts";
import { RoomNotices } from "./room/room-entry.tsx";
import { nightsOf, PastStayPage, RoomHistory, RoomPastCard, RoomUnread } from "./room/room-history.tsx";
import { RoomIntro } from "./room/room-intro.tsx";
import { StayPage } from "./room/stay-page.tsx";
import { ScanSheet } from "./scan-sheet.tsx";
import { AppleRow } from "./sources/apple-import.tsx";
import { CloudReturn, cloudAbandoned, cloudOf } from "./sources/cloud.tsx";
import { SourcePage, SourcesPage } from "./sources/sources.tsx";
import { StatsPage } from "./stats-page.tsx";
import { SyncPage } from "./sync-page.tsx";

const t = domain("health");

type Tab = "home" | "chat" | "more";
const CLOUD_PULL_MS = 15 * 60_000;
const STAGE_PART = /^x:sleep_(?:analysis_)?(?:asleep_(?:core|deep|rem)|awake)$/;
const NEEDS_DB =
  /^(?:ai|ai\/library|all|chat|chat\/.*|cvd|cvd\/survey|lab|lab\/.*|lib|meals|meals\/.*|more|profile|review|share|sleep|sleep-room\/(?:stay|history.*)|sources|sources\/.*|sync|usual\/.+)$/;
const TAB_PATH: Record<Tab, string> = { home: "health", chat: "health/chat", more: "health/more" };

const TABS: readonly Tab[] = ["home", "chat", "more"];

const spotOf = (sub: string, session: string | null): string => (sub === "chat" ? `chat/${session ?? "new"}` : sub);

function settle(el: Element | null | undefined): void {
  for (const a of el?.getAnimations?.({ subtree: true }) ?? [])
    if (a.effect?.getComputedTiming().endTime !== Number.POSITIVE_INFINITY) a.finish();
}

export function HealthApp({ sub, deps, live, take }: { sub: string; deps: Deps; live: Live; take: () => void }) {
  const shell = deps.shell;
  const status = live.useDb((x) => x);
  const raw = dbView(status);
  const lastFail = useRef<DbShut | null>(null);
  if (raw === "ready") lastFail.current = null;
  else if (raw !== "opening") lastFail.current = raw;
  const view = raw === "opening" && lastFail.current ? lastFail.current : raw;
  const ready = view === "ready";
  const dbDetail = status.state === "fail" ? status.detail : undefined;
  const [version, setVersion] = useState(0);
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [rows, setRows] = useState<LatestRow[] | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const lastSleep = useRef<SleepBoard | null>(null);
  const lastMeals = useRef<MealsBoard | null>(null);
  const [hasMeals, setHasMeals] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: version is how new data asks for another look
  useEffect(() => {
    if (!ready) return;
    let live = true;
    void deps.meals.last().then(
      (day) => {
        if (live) setHasMeals(day !== null);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [deps, ready, version]);
  const [counts, setCounts] = useState<Counts | null>(null);
  const [scans, setScans] = useState<BodyScan[] | null>(null);
  const [fd, setFd] = useState<FdSession[] | null>(null);
  const [rides, setRides] = useState<BikeRide[] | null>(null);
  const [dyn, setDyn] = useState<DynamoTest[] | null>(null);
  const [days, setDays] = useState<readonly DayValue[]>([]);
  const [stamped, setStamped] = useState<Stamped | null>(null);
  const [played, setPlayed] = useState<Stamped>({});
  const [awarding, setAwarding] = useState(false);
  const [asking, setAsking] = useState(false);
  const [fresh, setFresh] = useState(0);
  const [dropped, setDropped] = useState(0);
  const [tip, setTip] = useState(true);
  const [appleSheet, setAppleSheet] = useState(false);
  const [editing, setEditing] = useState<LatestRow | null>(null);
  const [wipeAsk, setWipeAsk] = useState(0);
  const [flash, setFlash] = useState(0);
  const unflash = useCallback(() => setFlash(0), []);
  const unask = useCallback(() => setWipeAsk(0), []);
  useEffect(() => {
    if (ready) setWipeAsk(0);
  }, [ready]);
  const clearDamaged = useCallback(() => {
    setWipeAsk((n) => n + 1);
    shell.go("health/more");
  }, [shell]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: sub is the page; moving to another one closes what was open
  useEffect(() => setEditing(null), [sub]);
  const poller = useRef<Poller | null>(null);
  const [trying, setTrying] = useState(false);
  const retryNow = useCallback(() => {
    setTrying(true);
    void deps.db.open().finally(() => setTrying(false));
  }, [deps]);
  const wantBoost = useRef(false);
  const inbox = live.useInbox((x) => x);
  const scanAsk = live.useScan((x) => x);

  useEffect(() => deps.blockPinch(), [deps]);

  useLayoutEffect(() => {
    if (sub !== "lib") return;
    const id = packOfHash(deps.takeHash());
    if (id) deps.libLink.put(id);
  }, [sub, deps]);

  useEffect(() => {
    void deps.db.open();
    return () => void deps.db.close();
  }, [deps]);

  useEffect(() => {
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

  const takeState = live.useTake((x) => x);

  const shownAt = useRef(-1);
  const refresh = useCallback(() => {
    shownAt.current = deps.db.revision();
    setVersion((n) => n + 1);
  }, [deps]);
  const [news, setNews] = useState(0);
  useEffect(() => deps.onLanSynced(refresh), [deps, refresh]);
  useEffect(
    () =>
      deps.db.onChanged((topics) => {
        if (topics.has("chat")) setNews((n) => n + 1);
        if (topics.has("data") && deps.db.revision() !== shownAt.current) refresh();
      }),
    [deps, refresh],
  );
  useEffect(() => {
    if (ready) setNews((n) => n + 1);
  }, [ready]);
  const [calm, setCalm] = useState(deps.calm.on);
  const settled = ready ? counts !== null || readFailed : status.state === "fail" || status.state === "away";
  useEffect(() => {
    if (calm || !settled) return;
    return whenIdle(() => {
      deps.calm.set();
      setCalm(true);
    });
  }, [calm, settled, deps]);
  const free = ready && calm;
  const reach = useMemo(() => reachOf(deps), [deps]);
  useEffect(() => {
    if (!free) return;
    void deps.ai.usable().then(
      (k) => {
        deps.chatOpen.able = !!k;
      },
      () => {},
    );
  }, [free, deps]);
  const room = useRoom(deps, ready, refresh, free);
  const liveStay = liveStayOf(room.stays, Date.now());
  const stayList = useStayList(deps, ready, `${version}|${room.stays.map((s) => `${s.stay}:${s.winTo ?? ""}:${s.to ?? ""}`).join(",")}`);
  const stayRetry = stayList.failed ? stayList.retry : undefined;
  const pastStays = stayList.stays?.filter((s) => s.stay !== liveStay?.stay) ?? null;
  const past = pastStays?.find((s) => nightsOf(s) > 0) ?? pastStays?.[0];
  const navRoom = liveStay ? { room: liveStay.room, name: liveStay.name } : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: version is how a refresh asks for a new reading
  useEffect(() => {
    if (!ready) return;
    let live = true;
    setReadFailed(false);
    const today = localToday(Date.now());
    void Promise.allSettled([
      deps.db.rpc.latest(),
      deps.db.rpc.counts(),
      deps.db.rpc.bodyScans(),
      deps.db.rpc.fdTrials(),
      deps.db.rpc.bikeRides(),
      deps.db.rpc.dynamoTests(),
      readStamped(deps),
      deps.db.rpc.recentDays({ codes: TODAY_CODES, from: addDays(today, -USUAL_DAYS - FRESH_DAYS), to: today }).catch(() => []),
    ]).then((all) => {
      if (!live) return;
      const [r, c, b, f, k, y, s, n] = all;
      if (r.status === "fulfilled") setRows(r.value);
      if (c.status === "fulfilled") setCounts(c.value);
      if (b.status === "fulfilled") setScans(b.value);
      if (f.status === "fulfilled") setFd(sessionsOf(f.value));
      if (k.status === "fulfilled") setRides(k.value);
      if (y.status === "fulfilled") setDyn(y.value);
      if (s.status === "fulfilled" && s.value) setStamped(s.value);
      if (n.status === "fulfilled") setDays(n.value);
      setReadFailed(all.some((x) => x.status === "rejected"));
    });
    return () => {
      live = false;
    };
  }, [ready, deps, version]);

  useEffect(() => {
    if (!free || !deps.receiving) return;
    const p = createPoller({
      run: async () => {
        const r = await deps.inbox.pollOnce();
        if (r.saved) setFresh((n) => n + r.saved);
        if (r.dropped) setDropped((n) => n + r.dropped);
        if (r.saved || r.dropped) refresh();
      },
      ...reach,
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
  }, [free, reach, deps, refresh]);
  const boost = useCallback(() => {
    wantBoost.current = true;
    poller.current?.boost();
  }, []);

  const go = useCallback((path: string) => shell.go(path), [shell]);
  const upload = (file: File) => {
    deps.report.put(file);
    go("health/chat/new");
  };
  const home = useCallback(() => shell.go("health"), [shell]);
  const tab = useRef<Tab>("home");
  const scroller = useRef<HTMLDivElement>(null);
  const spots = useRef(new Map<string, number>());
  const spotNow = spotOf(sub, deps.chatOpen.session);
  const spot = useRef(spotNow);
  const opened = useRef(new Set<Tab>());
  const chatSub = useRef(sub);
  const showing = useRef<Tab | null>(null);
  const shownOnce = useRef(new Set<Tab>());
  const fromAll = useRef(false);
  if (sub === "all") fromAll.current = true;
  else if (sub === "" || sub === "more" || sub.startsWith("chat")) fromAll.current = false;
  const up = useCallback(() => shell.go(fromAll.current ? "health/all" : TAB_PATH[tab.current]), [shell]);
  const fromHistory = useRef(false);
  if (sub === "sleep-room/history") fromHistory.current = true;
  else if (!sub.startsWith("sleep-room/history/")) fromHistory.current = false;
  const fromGuide = useRef<Kind | null>(null);
  const fromLab = useRef(false);
  if (sub === "lab/history") fromLab.current = true;
  else if (!sub.startsWith("sources/ocr")) fromLab.current = false;
  const toMore = useCallback(() => shell.go("health/more"), [shell]);
  const toLink = useCallback(() => shell.go("health/link"), [shell]);
  const cloud = useMemo(() => cloudOf(deps, sub), [deps, sub]);
  const leaveCloud = useCallback(() => {
    const msg = cloud ? cloudAbandoned(cloud.name, deps.takeQuery()) : null;
    if (msg) shell.toast(msg.text, msg.bad);
    shell.go("health/more");
  }, [cloud, deps, shell]);
  const nameOf = useCallback((id: string) => id.slice(0, 8), []);
  const dynamoSeries = useCallback(
    (x: DynamoTest & { mode: DynamoMode }) =>
      deps.db.rpc.dynamoSeries({ source_id: x.source_id, start_ms: x.start_ms, end_ms: x.end_ms, mode: x.mode }),
    [deps],
  );
  const bikeSeries = useCallback((r: BikeRide) => deps.db.rpc.bikeSeries({ source_id: r.source_id, start_ms: r.start_ms }), [deps]);
  const device = deviceOf(sub);
  const secaDevice = secaDeviceOf(sub);
  const guide = guideOf(sub);
  const onSecaPage = secaDevice !== null;
  useEffect(() => {
    if (!free || onSecaPage) return;
    return watchTests({ ...deps, ...reach }, (n) => {
      setFresh((m) => m + n);
      refresh();
      shell.toast(t("New test result received and saved on this device"));
    });
  }, [free, onSecaPage, reach, deps, refresh, shell]);
  const onCloudPage = cloud !== null;
  const { canteen } = deps;
  const kitchen = live.useCanteen((v) => v);
  useEffect(() => void canteen?.load(), [canteen]);
  const onCanteenPage = `health/${sub}` === CANTEEN_PATH;
  useEffect(() => {
    if (!free || onCloudPage || onCanteenPage) return;
    let live = true;
    const pull = () => {
      if (!reach.visible()) return;
      for (const link of [deps.whoop, deps.oura, deps.withings, deps.polar, deps.wahoo])
        void link
          .sync()
          .then((r) => {
            if (live && r.ok && "written" in r && r.written) refresh();
          })
          .catch(() => {});
      void canteen?.sync().then((wrote) => {
        if (live && wrote) refresh();
      });
    };
    pull();
    const timer = setInterval(pull, CLOUD_PULL_MS);
    const off = reach.onVisible(pull);
    return () => {
      live = false;
      clearInterval(timer);
      off();
    };
  }, [free, onCloudPage, onCanteenPage, canteen, reach, deps, refresh]);
  const cloudDone = useCallback(
    (msg: { bad: boolean; text: string } | null, here: boolean) => {
      if (msg) shell.toast(msg.text, msg.bad);
      refresh();
      if (here) shell.go("health/more");
    },
    [shell, refresh],
  );

  const first = status.state === "ready" && status.first && tip;
  const given = useMemo(() => stamped && latestOf(stamped, played), [stamped, played]);
  const keep = useCallback(
    (kind: Kind, at: number) => {
      setPlayed((p) => ({ ...p, [kind]: at }));
      keepStamped(deps, { [kind]: at });
    },
    [deps],
  );
  const book = useMemo(
    () => ({ results: { scans, fd, rides, dynamo: dyn }, stamped: given, reviews: counts?.reviews ?? 0, keep }),
    [scans, fd, rides, dyn, given, counts, keep],
  );
  const due = ready && given ? dueStamps(visitsOf(book.results), given, Date.now()) : {};

  const shown = deps.receiving && ready ? progressOf(inbox) : null;
  const held = ready || view === "opening";
  const report = kindOf(sub);
  if (guide) fromGuide.current = guide;
  else if (report !== fromGuide.current) fromGuide.current = null;
  const leaveReport = () => (fromGuide.current ? go(`health/check-in/${fromGuide.current}`) : up());
  const start = () => go(`health/check-in/${report}`);
  let page: React.ReactNode = null;
  let at: Tab | null = null;
  let pane: Tab | null = null;
  const needsDb = NEEDS_DB.test(sub) || report !== null || onCloudPage || device !== null || secaDevice !== null;
  const inRoom = navRoom !== null && secaDevice === navRoom.room;
  const closed = view !== "opening" && view !== "ready";
  if (needsDb && closed) {
    if (sub === "more" || sub === "chat") at = sub;
    if (sub === "more") pane = "more";
    else
      page = (
        <DbPage
          view={view}
          onRetry={retryNow}
          trying={trying}
          detail={dbDetail}
          onClear={clearDamaged}
          {...(at
            ? { title: at === "chat" ? t("Health Assistant") : t("More") }
            : { back: onCloudPage ? leaveCloud : up, ...(report ? { title: deviceTitle(report) } : {}) })}
        />
      );
  } else if ((device || secaDevice) && !ready) page = <Opening title={device ? t("Self-Service Test") : null} back={up} />;
  else if (cloud) page = <CloudReturn key={sub} deps={deps} cloud={cloud} ready={ready} done={cloudDone} back={toMore} />;
  else if (sub === "sleep") {
    const sleepRows = (latestGroups({ rows, scans, fd, dynamo: dyn }).find((g) => g.category === "sleep")?.rows ?? []).filter(
      (r) => !STAGE_PART.test(r.code),
    );
    page = (
      <>
        <SleepDetail
          deps={deps}
          stamp={version}
          back={up}
          go={go}
          metrics={
            sleepRows.length ? (
              <CategoryCard
                category="sleep"
                rows={sleepRows}
                report={undefined}
                copy={copier(deps)}
                go={go}
                nameOf={nameOf}
                open={setEditing}
              />
            ) : null
          }
        />
        <EditRecord deps={deps} row={ready ? editing : null} close={() => setEditing(null)} changed={refresh} />
      </>
    );
  } else if (sub === "all")
    page = (
      <>
        <WithHeart deps={deps} go={go} stamp={version} on={ready}>
          {(heart) => (
            <AllData
              rows={rows}
              scans={scans}
              fd={fd}
              rides={rides}
              dynamo={dyn}
              ready={ready}
              failed={readFailed}
              retry={refresh}
              heart={heart}
              upload={upload}
              copy={copier(deps)}
              nameOf={nameOf}
              open={setEditing}
              back={home}
              go={go}
            />
          )}
        </WithHeart>
        <EditRecord deps={deps} row={ready ? editing : null} close={() => setEditing(null)} changed={refresh} />
      </>
    );
  else if (sub === "lab" || sub.startsWith("lab/"))
    page = (
      <>
        <LabPages
          deps={deps}
          sub={sub}
          codes={
            ready && rows
              ? (latestGroups({ rows, scans, fd, dynamo: dyn }).find((g) => g.category === "lab")?.rows ?? []).map((r) => r.code)
              : null
          }
          stamp={version}
          failed={readFailed}
          retry={refresh}
          upload={upload}
          edit={setEditing}
          back={up}
          go={go}
        />
        <EditRecord deps={deps} row={ready ? editing : null} close={() => setEditing(null)} changed={refresh} />
      </>
    );
  else if (sub.startsWith("usual/"))
    page = (
      <UsualPage
        key={sub}
        deps={deps}
        code={codeIn(sub)}
        row={rows ? (rows.find((r) => r.code === codeIn(sub)) ?? null) : undefined}
        stamp={version}
        on={ready}
        failed={readFailed}
        retry={refresh}
        back={up}
      />
    );
  else if (sub === "meals" || sub.startsWith("meals/"))
    page = <MealsPage deps={deps} sub={sub} back={up} go={go} stamp={version} on={ready} changed={refresh} />;
  else if (onCanteenPage) page = <CanteenPage deps={deps} ready={ready} stamp={version} back={toMore} go={go} changed={refresh} />;
  else if (sub === "cvd") page = <CvdPage deps={deps} back={up} go={go} stamp={version} on={ready} changed={refresh} />;
  else if (sub === "cvd/survey")
    page = (
      <CvdSurvey
        deps={deps}
        back={() => go("health/cvd")}
        on={ready}
        done={() => {
          refresh();
          go("health/cvd");
        }}
      />
    );
  else if (sub === "sleep-room/stay" || inRoom)
    page = (
      <StayPage
        deps={deps}
        room={room}
        past={!!pastStays?.length}
        back={sub === "sleep-room/stay" ? () => go("health") : up}
        scan={() => scanDevice(deps)}
        changed={refresh}
      />
    );
  else if (sub === "sleep-room") page = <RoomIntro back={up} scan={() => scanDevice(deps)} />;
  else if (sub === "sleep-room/history")
    page = (
      <RoomHistory
        deps={deps}
        stays={pastStays}
        retry={stayRetry}
        current={navRoom}
        back={navRoom ? () => go("health/sleep-room/stay") : up}
        go={go}
      />
    );
  else if (sub.startsWith("sleep-room/history/")) {
    const id = sub.slice("sleep-room/history/".length);
    page = (
      <PastStayPage
        deps={deps}
        retry={stayRetry}
        stay={pastStays === null ? undefined : (pastStays.find((s) => s.stay === id) ?? (isLeaving(id) ? undefined : null))}
        back={() => go(fromHistory.current ? "health/sleep-room/history" : "health")}
        history={() => go("health/sleep-room/history")}
      />
    );
  } else if (guide) page = <CheckInGuide deps={deps} kind={guide} back={up} report={() => go(`health/${guide}`)} />;
  else if (sub === "id") page = <Identity deps={deps} onShown={boost} back={up} />;
  else if (sub === "link") page = <LinkHub deps={deps} back={toMore} />;
  else if (sub === "link/join") page = <LinkJoin deps={deps} back={toLink} />;
  else if (sub === "link/give") page = <LinkGive deps={deps} back={toLink} />;
  else if (sub === "link/list") page = <LinkRecords deps={deps} back={toMore} />;
  else if (sub === "sync") page = <SyncPage deps={deps} back={toMore} />;
  else if (sub === "licenses") page = <Licenses back={toMore} />;
  else if (sub === "privacy") page = <Privacy back={toMore} canteen={!!canteen} />;
  else if (sub === "references") page = <References back={toMore} />;
  else if (sub === "stats") page = <StatsPage deps={deps} back={toMore} />;
  else if (sub === "ai") page = <AiSettings deps={deps} db={ready} back={toMore} />;
  else if (sub === "ai/trust") page = <AiTrust deps={deps} back={() => shell.go("health/ai")} />;
  else if (sub === "ai/library" || sub === "lib" || sub === "chat/library") {
    if (sub === "chat/library") at = "chat";
    page = (
      <LibraryPage
        deps={deps}
        db={ready}
        first={status.state === "ready" && status.first}
        back={() => shell.go(sub === "lib" ? "health" : sub === "chat/library" ? "health/chat" : "health/ai")}
      />
    );
  } else if (sub === "chat" || sub.startsWith("chat/")) {
    if (sub !== "chat/list") at = "chat";
    pane = "chat";
  } else if (device) page = <SelfService deps={deps} device={device} onGot={boost} back={up} />;
  else if (secaDevice) page = <SelfDevice deps={deps} device={secaDevice} back={up} changed={refresh} />;
  else if (sub === "share") page = <Share deps={deps} ready={ready} back={toMore} />;
  else if (sub === "sources") page = <SourcesPage deps={deps} ready={ready} back={toMore} stamp={version} />;
  else if (sub.startsWith("sources/")) {
    const [connector = "", id] = sub.slice("sources/".length).split("/");
    const focus = id && /^\d+$/.test(id) ? Number(id) : undefined;
    page = (
      <SourcePage
        deps={deps}
        ready={ready}
        connector={decodeURIComponent(connector)}
        focus={focus}
        back={() => (fromLab.current ? shell.go("health/lab/history") : focus === undefined ? shell.go("health/sources") : home())}
        changed={refresh}
        stamp={version}
      />
    );
  } else if (sub === "profile") page = <ProfilePage deps={deps} back={toMore} changed={refresh} />;
  else if (sub === "review") page = <Review deps={deps} back={up} changed={refresh} stamp={version} />;
  else if (ready && readFailed && report && !book.results[DEVICES[report].results])
    page = (
      <div className="h-page">
        <TopBar title={deviceTitle(report)} back="page" onBack={leaveReport} />
        <Failed title={t("Can’t read the data.")} retry={refresh} />
      </div>
    );
  else if (report === "seca")
    page = <SecaReport scans={held ? scans : null} back={leaveReport} start={start} pdfFor={deps.seca.pdfFor} profile={deps.profile} />;
  else if (report === "fd") page = <FdReport sessions={held ? fd : null} back={leaveReport} start={start} />;
  else if (report === "bike")
    page = (
      <BikePage
        deps={deps}
        rides={held ? rides : null}
        series={bikeSeries}
        stamp={version}
        on={ready}
        go={go}
        back={leaveReport}
        start={start}
      />
    );
  else if (report === "dynamo") page = <DynamoReport tests={held ? dyn : null} series={dynamoSeries} back={leaveReport} start={start} />;
  else if (sub === "more") {
    at = "more";
    pane = "more";
  } else {
    at = "home";
    pane = "home";
  }
  if (pane === "chat") chatSub.current = sub;
  if (pane) opened.current.add(pane);
  if (closed) opened.current.delete("chat");
  const tabs: Record<Tab, () => React.ReactNode> = {
    chat: () => <Chat deps={deps} sub={chatSub.current} db={ready} changed={refresh} news={news} />,
    more: () => (
      <More
        deps={deps}
        changed={refresh}
        stamp={version}
        dbReady={ready}
        wipeAsk={wipeAsk}
        onWipeAsked={unask}
        flash={flash}
        onFlashed={unflash}
        notice={
          view === "opening" || view === "ready" ? null : (
            <DbNotice view={view} onRetry={retryNow} trying={trying} detail={dbDetail} onClear={clearDamaged} />
          )
        }
      />
    ),
    home: () => (
      <Board deps={deps} go={go} stamp={version} on={ready} reload={refresh} last={lastSleep} lastMeals={lastMeals}>
        {(board, heart, sleep, meals) => (
          <Home
            view={view}
            rows={rows}
            days={days}
            scans={scans}
            fd={fd}
            rides={rides}
            dynamo={dyn}
            counts={counts}
            fresh={fresh}
            dropped={dropped}
            first={first}
            onDismissFirst={() => setTip(false)}
            onDismissFresh={() => setFresh(0)}
            onDismissDropped={() => setDropped(0)}
            onRetry={retryNow}
            onClear={clearDamaged}
            trying={trying}
            readFailed={readFailed}
            dbDetail={dbDetail}
            onReload={refresh}
            go={go}
            scan={() => scanDevice(deps)}
            upload={upload}
            apple={<AppleRow deps={deps} changed={refresh} dbReady={ready} onOpen={setAppleSheet} />}
            keepStart={appleSheet}
            pastKnown={!ready || pastStays !== null || stayList.failed}
            room={<RoomNotices deps={deps} room={room} />}
            roomLive={liveStay ? <SleepHero deps={deps} room={room} trend={sleep?.summary.trend ?? null} /> : null}
            settled={
              room.loaded &&
              meals !== undefined &&
              (!HOME_MEALS || !canteen || kitchen.status !== null) &&
              (!!liveStay || (sleep !== undefined && (pastStays !== null || stayList.failed)))
            }
            roomPast={
              !liveStay && past ? <RoomPastCard deps={deps} stay={past} go={go} /> : stayList.failed ? <RoomUnread go={go} /> : null
            }
            board={board}
            risk={heart && hasBoardCard(heart) ? <RiskRow view={heart} go={go} /> : null}
            rider={heart ? riderOf(heart) : heart}
            award={{
              due,
              hold: asking || !!scanAsk || !!shown || appleSheet || !!editing,
              opened: (d) => setPlayed((p) => ({ ...p, ...d })),
              landed: (d) => keepStamped(deps, d),
              showing: setAwarding,
            }}
          />
        )}
      </Board>
    ),
  };

  useEffect(() => {
    if (at) tab.current = at;
  });
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || spot.current === spotNow) return;
    spot.current = spotNow;
    const saved = spots.current.get(spotNow);
    if (saved !== undefined) el.scrollTop = saved;
    else if (sub !== "chat" && !sub.startsWith("chat/")) el.scrollTop = 0;
  }, [sub, spotNow]);
  useLayoutEffect(() => {
    if (showing.current === pane) return;
    showing.current = pane;
    const at = document.activeElement;
    if (at instanceof HTMLElement && at.closest(`[data-pane]:not([data-pane="${pane}"])`)) at.blur();
    if (pane && shownOnce.current.has(pane)) settle(root);
    if (pane) shownOnce.current.add(pane);
  }, [pane, root]);
  return (
    <div className="frame health" data-db={view} data-dash={pane === "home" ? "" : undefined} ref={setRoot}>
      <SheetHost.Provider value={root}>
        <TakeCtx.Provider value={{ state: takeState, take }}>
          <div className="h-shell" ref={scroller} onScroll={(e) => spots.current.set(spot.current, e.currentTarget.scrollTop)}>
            <SideNav
              here={
                at ??
                report ??
                (sub === "all"
                  ? sub
                  : sub === "meals" || sub.startsWith("meals/")
                    ? "meals"
                    : inRoom || sub === "sleep-room" || sub.startsWith("sleep-room/")
                      ? "room"
                      : null)
              }
              go={(path) => {
                fromAll.current = false;
                fromGuide.current = null;
                go(path);
              }}
              room={navRoom}
              roomPast={!!pastStays?.length}
              roomKnown={room.loaded && (pastStays !== null || stayList.failed || (!ready && view !== "opening"))}
              meals={hasMeals || !!canteen}
              reports={ready ? KINDS.filter((kind) => book.results[DEVICES[kind].results]?.length) : []}
            />
            <StampBookProvider value={book}>
              {page ? <div className="h-body">{page}</div> : null}
              {TABS.map((tab) =>
                opened.current.has(tab) ? (
                  <Activity key={tab} mode={pane === tab ? "visible" : "hidden"}>
                    <div className="h-body" data-pane={tab}>
                      {tabs[tab]()}
                    </div>
                  </Activity>
                ) : null,
              )}
            </StampBookProvider>
          </div>
          {scanAsk ? <ScanSheet key={scanAsk.title} ask={scanAsk} close={deps.closeScan} /> : null}
          {at && (view !== "opening" || at !== "home") ? <Tabs at={at} go={go} /> : null}
          {shown ? <Progress step={shown.step} index={inbox.index} total={inbox.total} /> : null}
          <BackupAsk
            deps={deps}
            ready={ready && at === "home" && !scanAsk && !awarding && (asking || !Object.keys(due).length)}
            onOpen={setAsking}
            toBackup={() => {
              setFlash((n) => n + 1);
              toMore();
            }}
          />
        </TakeCtx.Provider>
      </SheetHost.Provider>
    </div>
  );
}
