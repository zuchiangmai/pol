import { Button } from "@pol/ui-kit/button";
import { PageBar } from "@pol/ui-kit/page-bar";
import { EmptyState, SectionSkeleton } from "@pol/ui-kit/page-state";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { computeReplaceBotSidebarPatch } from "../bots.ts";
import { selectedDraft } from "../chat.ts";
import { isGardenSite } from "../garden.ts";
import { type DemosDeliverable, deliverableToMarkdown, previewDeliverable, resolveBotConnectedPlugins } from "../model.ts";
import { canReceiveInPost, verifiedArticle } from "../recap-delivery.ts";
import { AgentBrainDrawer, BotEditorSheet, ConnectorsSheet } from "./agent-brain.tsx";
import { AgentRosterDock } from "./agent-roster.tsx";
import { useBotLifecycle } from "./bot-lifecycle.tsx";
import { ChatHeader } from "./chat-header.tsx";
import { DrawerIcon } from "./drawer-icon.tsx";
import { useEventDrafts } from "./event-drafts.tsx";
import { useEventCalendar, useReminders } from "./event-home.tsx";
import { GardenCanvas } from "./garden-canvas.tsx";
import { GroupList, GroupStage } from "./group-chat.tsx";
import type { HandoffTarget } from "./handoff.tsx";
import { HomeChatStage, InlinePluginActionsCard } from "./home-chat.tsx";
import { useDraftReview } from "./learning-panel.tsx";
import { PaperCanvasPane } from "./paper-canvas.tsx";
import { type DemosFace, type DemosProps, outcomeErrorMessage, recapPath, recapSourceFor } from "./shared.ts";
import { draftFor, draftOwner, personalLearning } from "./store.ts";
import type { ZuPostVerifyInput } from "./zupost-client.ts";
import "@pol/ui-kit/kiln.css";
import "./demos.css";
import "./home.css";

export { readBrowserFileAttachment } from "./attachment-input.tsx";
export type { DemosFace };

export function DemosPage(props: DemosProps): ReactNode {
  const account = props.useDemos((s) => JSON.stringify([s.city, s.me, s.canManageCity]));
  const current = props.useStore((s) => s.account);
  const { openAccount } = props.actions;
  useLayoutEffect(() => {
    openAccount(account);
  }, [account, openAccount]);
  return current === account ? <Workspace key={account} {...props} /> : null;
}

function Workspace(props: DemosProps): ReactNode {
  const home = props.home;
  const {
    useDemos,
    useMe,
    useCity,
    useFile,
    useApps,
    useStore,
    actions,
    renderFactorySlot,
    go,
    toast,
    t,
    configure,
    onChatFind,
    saveBot,
    dispatch,
    answer,
    resume,
    steer,
    restore,
    branchCheckpoint,
    saveRoutine,
    runRoutine,
    handoffBot,
    open,
    runAction,
    adopt,
    stop,
  } = props;
  const allShellApps = useApps((apps) => apps);
  const title = allShellApps.find((a) => a.name === "demos")?.title ?? t("Assistant");
  const shellAppTitles = new Map(allShellApps.map((a) => [a.name, a.title]));
  const snap = useDemos((s) => s);
  const cityName = props.useCity((city) => (city.loaded && city.did === snap.city ? city.name.trim() : ""));

  const state = useStore((s) => s);
  const learning = personalLearning(snap);
  const owner = draftOwner(snap);
  const ui = { ...state, ...draftFor(state, owner) };
  const uiActions = actions;
  const reminders = useReminders(snap, state.eventInbox, uiActions.setEventInbox, props);
  const installed = (name: string) => allShellApps.some((app) => app.enabled && app.name === name && app.publisher === "pol");
  const archive = installed("archive");
  const garden = installed("garden");
  const fromGarden = !home && props.sub === "garden";
  const materials = props.useMaterials((s) => s);
  const calendar = useEventCalendar(props, installed("events") && snap.canManageCity && !snap.cityClosed, archive);
  const context = calendar ? { archive, calendar, materials, renderSlot: props.renderSlot, reminders } : undefined;

  const lifecycle = useBotLifecycle({ snap, saveBot, configure, uiActions, toast, t });
  const active = snap.active;
  const activeForCurrentBot = active && active.bot === snap.activeBot.id ? active : undefined;
  const activeDeliverables = activeForCurrentBot ? activeForCurrentBot.deliverables : [];
  const find = useRef<(() => void) | null>(null);
  const { search, move } = props.usePanelInfo((info) => info);
  const fromGardenSeat = fromGarden ? new URLSearchParams(search).get("seat")?.trim() || undefined : undefined;
  const [visaHandle, setVisaHandle] = useState<string | undefined>(() => fromGardenSeat?.replace(/^@+/, ""));
  useEffect(() => {
    const next = fromGardenSeat?.replace(/^@+/, "");
    if (next) setVisaHandle(next);
  }, [fromGardenSeat]);
  const urlBotSyncedRef = useRef<string | undefined>(undefined);
  const [target, setTarget] = useState<{ bot: string; key: string }>();
  const visit = useRef(0);
  const source = JSON.stringify([snap.city, snap.me, snap.scope, owner]);
  const [returned, setReturned] = useState<{ source: string; job: string; bot: string; deliverables: readonly DemosDeliverable[] }>();
  const openHandoff = async (target: HandoffTarget) => {
    const revision = ++visit.current;
    const res = await open(target.job, target.output);
    if (revision !== visit.current) return;
    const expectedOwner = snap.me;
    if (!res.ok || res.data.job !== target.job || res.data.bot !== target.bot || res.data.owner !== expectedOwner) {
      toast(target.output ? t("This result is no longer available.") : t("Couldn’t open this chat."), true);
      return;
    }
    if (!target.output) return;
    const item = res.data.deliverables.find((entry) => entry.id === target.output);
    if (!item) {
      toast(t("This result is no longer available."), true);
      return;
    }
    setReturned({ source, job: target.job, bot: target.bot, deliverables: [item] });
    uiActions.openCanvas({ job: target.job, deliverableId: item.id }, false);
  };

  const identityLoading = useMe((m) => m.loading === true);
  const cityLoaded = useCity((c) => c.loaded);
  const signedIn = Boolean(snap.me) && snap.canManageCity;
  const ready = snap.ready && !identityLoading && (!snap.me || cityLoaded);
  useDraftReview(ready && signedIn && !snap.cityClosed ? learning : undefined, props.learning, props.onDraftReview);
  const activated = useRef(false);
  useEffect(() => {
    if (!ready || !signedIn || activated.current) return;
    activated.current = true;
    if (snap.libraryTasks.some((task) => !task.postDraftId && canReceiveInPost(snap, task) && verifiedArticle(task)))
      void configure({ refresh: true });
  }, [ready, snap, signedIn, configure]);

  const switching = useRef<{ bot: string; id: string } | null>(null);
  const { composerInputRef } = lifecycle;
  const switchProject = async (id: string) => {
    if (!props.learning || !learning || switching.current) return;
    if ((learning.current ?? "") === id) {
      composerInputRef.current?.focus({ preventScroll: true });
      return;
    }
    const pending = { bot: learning.bot, id };
    switching.current = pending;
    const fallback = t("Couldn’t save changes. Try again.");
    try {
      const result = await props.learning({ type: "select", ...(id ? { id } : {}), bot: learning.bot, revision: learning.revision });
      if (result.ok || switching.current !== pending) return;
      toast(result.error.code === "conflict" ? t("Settings changed. Check them and try again.") : fallback, true);
    } catch {
      if (switching.current === pending) toast(fallback, true);
    }
    if (switching.current === pending) switching.current = null;
  };
  useLayoutEffect(() => {
    if (!ready || !signedIn) return;
    uiActions.syncDraftBot(snap.activeBot.id, learning?.current);
    const pending = switching.current;
    switching.current = null;
    if (pending && pending.bot === learning?.bot && pending.id === (learning.current ?? ""))
      composerInputRef.current?.focus({ preventScroll: true });
  }, [ready, signedIn, snap.activeBot.id, learning?.bot, learning?.current, uiActions, composerInputRef]);

  const showingReturned =
    returned &&
    source === returned.source &&
    signedIn &&
    ui.drawerOpen &&
    ui.drawerTab === "canvas" &&
    returned.job === ui.canvasJobId &&
    snap.bots.some((bot) => bot.id === returned.bot);
  useEffect(() => {
    if (returned && !showingReturned) setReturned(undefined);
  }, [returned, showingReturned]);

  useEffect(() => {
    const route = `${move}:${search}`;
    if (!ready || !signedIn || urlBotSyncedRef.current === route) return;
    urlBotSyncedRef.current = route;
    const params = new URLSearchParams(search);
    const bot = params.get("bot")?.trim();
    const key = params.get("message");
    if (!bot || !snap.bots.some((b) => b.id === bot)) {
      setTarget(undefined);
      return;
    }
    if (key) {
      uiActions.setDrawerOpen(false);
      uiActions.setAllAgentsOpen(false);
    }
    setTarget(key ? { bot, key } : undefined);
    if (bot !== snap.activeBot.id || (key && !activeForCurrentBot)) {
      if (bot !== snap.activeBot.id) uiActions.syncDraftBot(bot);
      void configure({ bot });
    }
  }, [move, search, ready, signedIn, snap.activeBot.id, activeForCurrentBot, snap.bots, configure, uiActions]);

  const returnTab = useRef<"activity" | "library">("activity");
  useEffect(() => {
    if (!ui.drawerOpen) returnTab.current = "activity";
    else if (ui.drawerTab !== "canvas") returnTab.current = ui.drawerTab;
  }, [ui.drawerOpen, ui.drawerTab]);

  const canvasTask = showingReturned
    ? returned
    : ui.drawerOpen && ui.drawerTab === "canvas"
      ? ui.canvasJobId && ui.canvasJobId !== activeForCurrentBot?.job
        ? snap.libraryTasks.find((task) => task.job === ui.canvasJobId)
        : activeForCurrentBot
      : undefined;
  const canvasDeliverable = canvasTask?.deliverables.find((d) => d.id === ui.canvasDeliverableId);
  const prevCanvasRef = useRef<{ readonly job: string; readonly count: number; readonly ids: ReadonlySet<string> } | undefined>(undefined);
  useEffect(() => {
    if (showingReturned || !ui.drawerOpen || ui.drawerTab !== "canvas" || !canvasTask) {
      prevCanvasRef.current = undefined;
      return;
    }
    const prev = prevCanvasRef.current;
    const nextIds = new Set(canvasTask.deliverables.map((d) => d.id));
    prevCanvasRef.current = { job: canvasTask.job, count: canvasTask.deliverables.length, ids: nextIds };
    if (!prev || prev.job !== canvasTask.job || canvasTask.deliverables.length <= prev.count) return;
    const latestArticle = canvasTask.deliverables.slice(prev.count).findLast((d) => !prev.ids.has(d.id) && d.kind === "post_article");
    if (latestArticle && latestArticle.id !== ui.canvasDeliverableId) {
      uiActions.openCanvas({ job: canvasTask.job, deliverableId: latestArticle.id }, false);
    }
  }, [showingReturned, ui.drawerOpen, ui.drawerTab, ui.canvasDeliverableId, canvasTask, uiActions]);
  const recapTask = canvasTask && "events" in canvasTask ? canvasTask : undefined;
  const recapBot = archive && recapTask && snap.bots.find((bot) => bot.id === recapTask.bot);
  const canArchive = recapBot && resolveBotConnectedPlugins(recapBot, snap.plugins, snap.disabledPlugins).includes("archive");

  const gardenRef =
    canvasTask && canvasDeliverable && isGardenSite(canvasDeliverable)
      ? { job: canvasTask.job, deliverableId: canvasDeliverable.id }
      : undefined;
  const canRevise = gardenRef && selectedDraft(activeForCurrentBot, recapTask, gardenRef);
  const actionPreview = canvasDeliverable?.kind === "plugin_actions" ? previewDeliverable(canvasDeliverable) : undefined;
  const verifyZuPostWithAgent = async (verifyInput: ZuPostVerifyInput): Promise<boolean> => {
    if (snap.busy || snap.cityClosed || snap.mode === "none") return false;
    const continuing = Boolean(activeForCurrentBot && snap.mode === "agent" && !ui.includeLocalContext);
    const sourceTask =
      verifyInput.draftRef.job === activeForCurrentBot?.job
        ? activeForCurrentBot
        : snap.libraryTasks.find((task) => task.job === verifyInput.draftRef.job);
    const canAttachRef = continuing && Boolean(selectedDraft(activeForCurrentBot, sourceTask, verifyInput.draftRef));
    const draftMarkdown = !canAttachRef && canvasDeliverable ? deliverableToMarkdown(canvasDeliverable).slice(0, 200_000) : "";
    const mergedAttachments =
      draftMarkdown && verifyInput.attachments.length < 20
        ? [{ name: "Selected-draft.md", mime: "text/markdown", text: draftMarkdown }, ...verifyInput.attachments]
        : verifyInput.attachments;
    const attachments = mergedAttachments.length > 0 ? { attachments: mergedAttachments } : {};
    const res =
      continuing && activeForCurrentBot
        ? await steer({
            job: activeForCurrentBot.job,
            text: verifyInput.text,
            ...attachments,
            ...(canAttachRef ? { draftRef: verifyInput.draftRef } : {}),
          })
        : await dispatch({
            ask: verifyInput.text,
            bot: snap.activeBot.id,
            web: snap.webEnabled,
            continueBot: !activeForCurrentBot,
            keepSelection: true,
            ...attachments,
          });
    if (!res.ok) {
      toast(outcomeErrorMessage(res, t("Couldn’t send message. Try again.")), true);
      return false;
    }
    if (compact) uiActions.setDrawerOpen(false);
    return true;
  };

  const backTarget = { label: t("Home"), go: () => go("/") };
  const mast = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  const [roomId, setRoomId] = useState<string>();
  const room = snap.groups?.find((g) => g.id === roomId);
  const inGroup = !!props.groupChat && (roomId === "" || !!room);
  const { toggle: toggleDrafts, dialog: draftDialog } = useEventDrafts(snap, inGroup, saveRoutine, runRoutine, toast, t);
  const openGroup = (id: string) => {
    setRoomId(id === "exit" ? undefined : id);
    uiActions.setDrawerOpen(false);
    uiActions.setAllAgentsOpen(false);
  };
  const allowFind =
    !inGroup &&
    ready &&
    signedIn &&
    snap.bots.length > 0 &&
    !ui.drawerOpen &&
    !ui.allAgentsOpen &&
    !ui.botEditor &&
    !ui.connectorsOpen &&
    !context?.reminders.opened;
  useEffect(() => {
    const root = mast.current?.closest(".dm-root");
    if (allowFind && root) return onChatFind(root, () => find.current?.());
  }, [allowFind, onChatFind]);
  useEffect(() => {
    if (!mast.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setCompact(entry.contentRect.width <= 760);
    });
    observer.observe(mast.current);
    return () => observer.disconnect();
  }, []);
  const header = inGroup ? (
    <>
      <button type="button" className="dm-agent-capsule" onClick={() => openGroup("exit")}>
        {t("Back")}
      </button>
      <button type="button" className="dm-share-pill" aria-label={t("All Bots")} onClick={() => uiActions.setAllAgentsOpen(true)}>
        <DrawerIcon icon="bots" />
      </button>
    </>
  ) : ready && signedIn && snap.bots.length ? (
    <ChatHeader
      home={home}
      reminders={context?.reminders.open}
      onProject={props.learning ? switchProject : undefined}
      onProjectChange={props.learning}
      onFind={() => {
        uiActions.setDrawerOpen(false);
        find.current?.();
      }}
      key={owner}
      snap={snap}
      activeForCurrentBot={activeForCurrentBot}
      ui={ui}
      uiActions={uiActions}
      saving={lifecycle.saving}
      duplicate={lifecycle.duplicate}
      adopt={adopt}
      go={go}
      toast={toast}
      t={t}
    />
  ) : undefined;
  const plain = <PageBar title={title} picture={null} back={backTarget} named={!compact || !header} actions={header} />;
  const bar =
    renderFactorySlot(
      "city.bar",
      {
        title,
        actions: header,
        named: !compact || !header,
        picture: { app: { icon: "p-grammateus", color: "green" } },
      },
      { fallback: plain },
    ) ?? plain;
  const line = renderFactorySlot("city.line", {});

  const onSaveBotEditor = async (removeBot = false): Promise<void> => {
    const ed = ui.botEditor;
    if (!ed) return;
    if (removeBot && ed.id) return lifecycle.requestDelete(ed.id);
    const name = ed.name.trim();
    if (!name) return;
    const saved = await lifecycle.save({
      ...(ed.id ? { id: ed.id } : {}),
      ...(ed.scope ? { scope: ed.scope } : {}),
      name,
      icon: ed.icon,
      prompt: ed.prompt,
    });
    if (!saved) return;
    if (ed.mode === "create" && ed.replaceSourceBotId) {
      const patch = computeReplaceBotSidebarPatch({
        bots: [...snap.bots, saved],
        pinnedBots: snap.pinnedBots,
        hiddenBots: snap.hiddenBots,
        botOrder: snap.botOrder,
        sourceBotId: ed.replaceSourceBotId,
        targetBotId: saved.id,
      });
      void configure({ bot: saved.id, ...patch });
    }
    uiActions.closeBotEditor();
  };

  const drawerMode = !ui.drawerOpen || !snap.bots.length ? "closed" : canvasDeliverable ? "canvas" : "open";

  return (
    <div className="frame dm-root" data-home-chat={home || !!context || undefined}>
      <div ref={mast} className="dm-mast">
        {home ? (
          <header className="dm-home-bar">
            <button type="button" className="dm-home-apps" aria-label={t("Apps")} title={t("Apps")} onClick={() => go("/?apps=1")}>
              <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true" fill="currentColor">
                {[4, 10, 16].map((y) => [4, 10, 16].map((x) => <circle key={x + y * 20} cx={x} cy={y} r="1.65" />))}
              </svg>
              <svg
                className="dm-back"
                viewBox="0 0 24 24"
                width="23"
                height="23"
                aria-hidden="true"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M19 12H5m7-7-7 7 7 7" />
              </svg>
            </button>
            {header}
          </header>
        ) : (
          bar
        )}
      </div>
      {line}
      {!ready ? (
        <main className="dm-skeleton-wrap">
          <SectionSkeleton variant="cards" rows={2} label={title} />
        </main>
      ) : !signedIn ? (
        <main className="dm-guard-wrap">
          <EmptyState
            title={snap.me ? t("Only coordinators can use Assistant.") : t("Sign in to use Assistant.")}
            action={
              <Button type="button" variant="primary" onClick={() => go(home ? "/?apps=1" : "/")}>
                {home ? t("Apps") : t("Home")}
              </Button>
            }
          />
        </main>
      ) : (
        <>
          <div className="dm-shell" data-drawer={drawerMode}>
            <AgentRosterDock
              groupChats={props.groupChat ? <GroupList rooms={snap.groups ?? []} open={openGroup} t={t} locked={snap.cityClosed} /> : null}
              activeBot={snap.activeBot}
              bots={snap.bots}
              deletedBots={snap.deletedBots}
              onDeleteBot={lifecycle.requestDelete}
              onRestoreBot={lifecycle.restore}
              locked={lifecycle.saving || snap.busy || snap.cityClosed}
              pinnedBots={snap.pinnedBots}
              hiddenBots={snap.hiddenBots}
              unreadBots={snap.unreadBots}
              botOrder={snap.botOrder}
              mainBot={snap.mainBot ?? ""}
              botGroups={snap.botGroups ?? {}}
              currentDraft={ui.draft}
              draftsByBot={Object.fromEntries(Object.entries(ui.draftsByBot).map(([id, draft]) => [id, draft.draft]))}
              botStatuses={snap.botStatuses}
              tasks={snap.tasks}
              allAgentsOpen={ui.allAgentsOpen}
              configure={configure}
              onSelectBot={(botId) => {
                setRoomId(undefined);
                visit.current += 1;
                setTarget(undefined);
                uiActions.setShareMenuOpen(false);
                if (botId !== snap.activeBot.id) uiActions.syncDraftBot(botId);
                void configure({ bot: botId });
              }}
              onDuplicateBot={lifecycle.duplicate}
              onCreateBot={(replaceSourceBotId) => uiActions.openCreateBot(replaceSourceBotId)}
              onSetAllAgentsOpen={(openFlag) => uiActions.setAllAgentsOpen(openFlag)}
              toast={toast}
              t={t}
            />

            {inGroup && props.groupChat ? (
              <GroupStage
                key={roomId}
                room={room}
                bots={snap.bots}
                change={props.groupChat}
                open={openGroup}
                locked={snap.cityClosed}
                t={t}
              />
            ) : snap.bots.length ? (
              <HomeChatStage
                cityName={cityName}
                toggleDrafts={toggleDrafts}
                find={find}
                target={target?.bot === snap.activeBot.id ? target : undefined}
                context={context}
                gardenDraft={garden ? props.gardenDraft : undefined}
                gardenSeats={garden ? props.gardenSeats : undefined}
                fromGarden={fromGarden}
                fromGardenSeat={fromGardenSeat}
                onAttachVisa={setVisaHandle}
                key={`chat-${source}`}
                composerInputRef={lifecycle.composerInputRef}
                useFile={useFile}
                snap={snap}
                {...(activeForCurrentBot ? { activeForCurrentBot } : {})}
                ui={ui}
                uiActions={uiActions}
                configure={configure}
                dispatch={dispatch}
                answer={answer}
                resume={resume}
                steer={steer}
                learning={props.learning}
                saveRoutine={saveRoutine}
                runRoutine={runRoutine}
                handoffBot={handoffBot}
                onOpenHandoff={openHandoff}
                runAction={runAction}
                adopt={adopt}
                stop={stop}
                go={go}
                toast={toast}
                t={t}
              />
            ) : null}

            {ui.drawerOpen && snap.bots.length > 0 ? (
              gardenRef && canvasDeliverable ? (
                <GardenCanvas
                  key={JSON.stringify([source, gardenRef, canvasDeliverable.blobs])}
                  {...gardenRef}
                  title={canvasDeliverable.title}
                  previewGarden={props.previewGarden}
                  saveGarden={props.saveGarden}
                  gardenSeats={props.gardenSeats}
                  deployGarden={props.deployGarden}
                  defaultSeat={visaHandle ? `@${visaHandle}` : undefined}
                  go={go}
                  toast={toast}
                  t={t}
                  renderSlot={props.renderSlot}
                  close={() => uiActions.setDrawerOpen(false)}
                  revise={
                    canRevise
                      ? () => {
                          uiActions.openCanvas(gardenRef);
                          uiActions.setDrawerOpen(false);
                          lifecycle.composerInputRef.current?.focus();
                        }
                      : undefined
                  }
                />
              ) : canvasDeliverable && canvasTask ? (
                <PaperCanvasPane
                  pair={recapPath(recapTask)}
                  canReceive={Boolean(recapTask && canReceiveInPost(snap, recapTask))}
                  imported={Boolean(recapTask?.postDraftId)}
                  postDraftId={recapTask?.postDraftId}
                  onVerifyZuPost={snap.mode === "none" ? undefined : verifyZuPostWithAgent}
                  source={recapSourceFor(recapTask, canvasDeliverable)}
                  archiveRecap={canArchive ? props.archiveRecap : undefined}
                  key={JSON.stringify([snap.city, snap.me, canvasTask.job, canvasDeliverable.id])}
                  actionCard={
                    actionPreview?.kind === "plugin_actions" ? (
                      <InlinePluginActionsCard
                        job={canvasTask.job}
                        deliverable={canvasDeliverable}
                        preview={actionPreview}
                        plugins={snap.plugins}
                        receipts={snap.receipts}
                        cityClosed={snap.cityClosed}
                        busy={snap.busy}
                        runAction={runAction}
                        t={t}
                      />
                    ) : null
                  }
                  useFile={useFile}
                  readDeck={props.readDeck}
                  job={canvasTask.job}
                  deliverable={canvasDeliverable}
                  deliverables={canvasTask.deliverables}
                  receipts={snap.receipts}
                  canManageCity={snap.canManageCity}
                  cityClosed={snap.cityClosed}
                  busy={snap.busy}
                  adopt={adopt}
                  go={go}
                  toast={toast}
                  onSelectDeliverable={(id) => uiActions.openCanvas({ job: canvasTask.job, deliverableId: id })}
                  onBackToProfile={showingReturned ? undefined : () => uiActions.setDrawerTab(returnTab.current)}
                  onClose={() => uiActions.setDrawerOpen(false)}
                  t={t}
                />
              ) : (
                <AgentBrainDrawer
                  restore={restore}
                  branchCheckpoint={branchCheckpoint}
                  canManageCity={snap.canManageCity}
                  key={JSON.stringify([snap.city, snap.me, snap.activeBot.id])}
                  useFile={useFile}
                  configure={configure}
                  libraryTasks={snap.libraryTasks}
                  starredItems={snap.starredItems}
                  activeBot={snap.activeBot}
                  onRename={async (name) => Boolean(await lifecycle.save({ id: snap.activeBot.id, name }))}
                  renameDisabled={snap.busy || snap.cityClosed || lifecycle.saving}
                  {...(activeForCurrentBot ? { activeTask: activeForCurrentBot } : {})}
                  deliverables={activeDeliverables}
                  routines={snap.routines}
                  busy={snap.busy || snap.cityClosed}
                  mode={snap.mode}
                  ui={ui}
                  uiActions={uiActions}
                  saveRoutine={saveRoutine}
                  toggleDrafts={toggleDrafts}
                  toast={toast}
                  t={t}
                />
              )
            ) : null}
          </div>

          {draftDialog}
          {lifecycle.dialog}
          {ui.botEditor ? (
            <BotEditorSheet
              editor={ui.botEditor}
              availablePlugins={snap.plugins}
              disabledPlugins={snap.disabledPlugins}
              busy={snap.busy || lifecycle.saving || snap.cityClosed}
              onPatch={(patch) => uiActions.patchBotEditor(patch)}
              onOpenConnectors={() => uiActions.setConnectorsOpen(true)}
              onSave={(removeBot) => void onSaveBotEditor(removeBot)}
              onClose={() => uiActions.closeBotEditor()}
              t={t}
            />
          ) : null}

          {ui.connectorsOpen ? (
            <ConnectorsSheet
              activeBot={snap.activeBot}
              onSelectApps={(plugins) => void lifecycle.save({ id: snap.activeBot.id, name: snap.activeBot.name, plugins })}
              availablePlugins={snap.plugins}
              disabledPlugins={snap.disabledPlugins}
              shellAppTitles={shellAppTitles}
              webEnabled={snap.webEnabled}
              mode={snap.mode}
              busy={snap.busy || lifecycle.saving || snap.cityClosed}
              configure={configure}
              go={go}
              onClose={() => uiActions.setConnectorsOpen(false)}
              t={t}
            />
          ) : null}
        </>
      )}
    </div>
  );
}
