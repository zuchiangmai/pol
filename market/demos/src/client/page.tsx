import type { SourceHook } from "@pol/ui";
import { Button } from "@pol/ui-kit/button";
import { PageBar } from "@pol/ui-kit/page-bar";
import { EmptyState, SectionSkeleton } from "@pol/ui-kit/page-state";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { computeReplaceBotSidebarPatch } from "../bots.ts";
import { AgentBrainDrawer, BotEditorSheet, ConnectorsSheet } from "./agent-brain.tsx";
import { AgentRosterDock } from "./agent-roster.tsx";
import { HomeChatStage } from "./home-chat.tsx";
import { PaperCanvasPane } from "./paper-canvas.tsx";
import { type DemosFace, type DemosProps, outcomeErrorMessage } from "./shared.ts";
import { createFallbackDemosUiActions, createInitialDemosUiState, type DemosUiState } from "./store.ts";
import "@pol/ui-kit/kiln.css";
import "./demos.css";

export { readBrowserFileAttachment } from "./composer.tsx";
export type { DemosFace };

export function DemosPage({
  useDemos,
  useFile,
  useApps,
  useStore,
  actions,
  renderFactorySlot,
  go,
  toast,
  t,
  configure,
  saveBot,
  grantCityPass,
  revokeCityPass,
  dispatch,
  answer,
  steer,
  restore,
  branchCheckpoint,
  deleteMemory,
  saveRoutine,
  runRoutine,
  handoffBot,
  runAction,
  adopt,
  stop,
}: DemosProps): ReactNode {
  const allShellApps = useApps((apps) => apps);
  const title = allShellApps.find((a) => a.name === "demos")?.title ?? t("Assistant");
  const shellAppTitles = new Map(allShellApps.map((a) => [a.name, a.title]));
  const snap = useDemos((s) => s);

  const [fallbackState, setFallbackState] = useState<DemosUiState>(createInitialDemosUiState);
  const fallbackActions = useMemo(() => createFallbackDemosUiActions(setFallbackState), []);
  const fallbackHook: SourceHook<DemosUiState> = (select) => select(fallbackState);
  const readStore = useStore ?? fallbackHook;
  const ui = readStore((s) => s);
  const uiActions = actions ?? fallbackActions;

  const active = snap.active;
  const activeForCurrentBot = active && active.bot === snap.activeBot.id ? active : undefined;
  const activeDeliverables = activeForCurrentBot ? activeForCurrentBot.deliverables : [];
  const isWebLocked = Boolean(activeForCurrentBot?.tainted || snap.botStatuses[snap.activeBot.id]?.tainted) || ui.includeLocalContext;
  const urlBotSyncedRef = useRef(false);

  useEffect(() => {
    if (!snap.ready || !snap.canManageCity) return;
    uiActions.syncDraftBot(snap.activeBot.id);
  }, [snap.ready, snap.canManageCity, snap.activeBot.id, uiActions]);

  useEffect(() => {
    if (!snap.ready || !snap.canManageCity || urlBotSyncedRef.current) return;
    urlBotSyncedRef.current = true;
    const rawSearch = typeof globalThis.location?.search === "string" ? globalThis.location.search : "";
    if (!rawSearch) return;
    const requestedBot = new URLSearchParams(rawSearch).get("bot")?.trim();
    if (requestedBot && requestedBot !== snap.activeBot.id && snap.bots.some((b) => b.id === requestedBot)) {
      uiActions.syncDraftBot(requestedBot);
      void configure({ bot: requestedBot });
    }
  }, [snap.ready, snap.canManageCity, snap.activeBot.id, snap.bots, configure, uiActions]);

  const canvasDeliverable =
    ui.drawerOpen && ui.drawerTab === "canvas" && activeForCurrentBot
      ? (activeDeliverables.find((d) => d.id === ui.canvasDeliverableId) ?? activeDeliverables.at(-1))
      : undefined;

  const backTarget = { label: t("Home"), go: () => go("/") };
  const plain = <PageBar title={title} picture={null} back={backTarget} />;
  const bar =
    renderFactorySlot(
      "city.bar",
      {
        title,
        picture: { app: { icon: "p-grammateus", color: "green" } },
      },
      { fallback: plain },
    ) ?? plain;
  const line = renderFactorySlot("city.line", {});

  const onSaveBotEditor = async (removeBot = false): Promise<void> => {
    const ed = ui.botEditor;
    if (!ed) return;
    const nextPrompt = ed.custom ? ed.description.trim() : ed.prompt;
    const res = await saveBot({
      ...(ed.id ? { id: ed.id } : {}),
      name: ed.name.trim() || "Agent",
      icon: ed.icon,
      scope: "city",
      role: ed.role,
      prompt: nextPrompt,
      plugins: ed.plugins,
      ...(removeBot ? { remove: true } : {}),
    });
    if (res.ok) {
      if (ed.mode === "create" && ed.replaceSourceBotId && !removeBot) {
        const patch = computeReplaceBotSidebarPatch({
          bots: [...snap.bots, res.data.bot],
          pinnedBots: snap.pinnedBots,
          hiddenBots: snap.hiddenBots,
          botOrder: snap.botOrder,
          sourceBotId: ed.replaceSourceBotId,
          targetBotId: res.data.bot.id,
        });
        uiActions.syncDraftBot(res.data.bot.id);
        void configure({ bot: res.data.bot.id, ...patch });
      }
      uiActions.closeBotEditor();
    } else {
      toast(outcomeErrorMessage(res, t("Couldn’t save Agent settings. Try again.")), true);
    }
  };

  const drawerMode = !ui.drawerOpen ? "closed" : canvasDeliverable ? "canvas" : "open";

  return (
    <div className="frame dm-root">
      {bar}
      {line}
      {!snap.ready ? (
        <main className="dm-skeleton-wrap">
          <SectionSkeleton variant="cards" rows={2} label={title} />
        </main>
      ) : !snap.canManageCity ? (
        <main className="dm-guard-wrap">
          <EmptyState
            title={t("Only coordinators can open Assistant.")}
            action={
              <Button type="button" variant="primary" onClick={() => go("/")}>
                {t("Home")}
              </Button>
            }
          />
        </main>
      ) : (
        <>
          <div className="dm-shell" data-drawer={drawerMode}>
            <AgentRosterDock
              me={snap.me}
              activeBot={snap.activeBot}
              {...(activeForCurrentBot ? { activeJobId: activeForCurrentBot.job } : {})}
              bots={snap.bots}
              pinnedBots={snap.pinnedBots}
              hiddenBots={snap.hiddenBots}
              unreadBots={snap.unreadBots}
              botOrder={snap.botOrder}
              currentDraft={ui.draft}
              draftsByBot={ui.draftsByBot}
              botStatuses={snap.botStatuses}
              tasks={snap.tasks}
              allAgentsOpen={ui.allAgentsOpen}
              connectorsOpen={ui.connectorsOpen}
              configure={configure}
              onSelectBot={(botId) => {
                uiActions.setShareMenuOpen(false);
                uiActions.syncDraftBot(botId);
                void configure({ bot: botId });
              }}
              onCreateBot={(replaceSourceBotId) => uiActions.openCreateBot(replaceSourceBotId)}
              onSetAllAgentsOpen={(openFlag) => uiActions.setAllAgentsOpen(openFlag)}
              onSetConnectorsOpen={(openFlag) => uiActions.setConnectorsOpen(openFlag)}
              toast={toast}
              t={t}
            />

            <HomeChatStage
              useFile={useFile}
              snap={snap}
              {...(activeForCurrentBot ? { activeForCurrentBot } : {})}
              ui={ui}
              uiActions={uiActions}
              configure={configure}
              dispatch={dispatch}
              answer={answer}
              steer={steer}
              restore={restore}
              branchCheckpoint={branchCheckpoint}
              saveRoutine={saveRoutine}
              runRoutine={runRoutine}
              handoffBot={handoffBot}
              runAction={runAction}
              adopt={adopt}
              stop={stop}
              go={go}
              toast={toast}
              t={t}
            />

            {ui.drawerOpen ? (
              canvasDeliverable && activeForCurrentBot ? (
                <PaperCanvasPane
                  useFile={useFile}
                  job={activeForCurrentBot.job}
                  deliverable={canvasDeliverable}
                  deliverables={activeDeliverables}
                  receipts={snap.receipts}
                  canManageCity={snap.canManageCity}
                  cityClosed={snap.cityClosed}
                  busy={snap.busy}
                  adopt={adopt}
                  go={go}
                  toast={toast}
                  onSelectDeliverable={(id) => uiActions.openCanvas({ job: activeForCurrentBot.job, deliverableId: id })}
                  onBackToProfile={() => uiActions.setDrawerTab("activity")}
                  onClose={() => uiActions.setDrawerOpen(false)}
                  t={t}
                />
              ) : (
                <AgentBrainDrawer
                  activeBot={snap.activeBot}
                  {...(activeForCurrentBot ? { activeTask: activeForCurrentBot } : {})}
                  deliverables={activeDeliverables}
                  memories={snap.memories}
                  routines={snap.routines}
                  webLocked={isWebLocked}
                  busy={snap.busy}
                  mode={snap.mode}
                  ui={ui}
                  uiActions={uiActions}
                  deleteMemory={deleteMemory}
                  saveRoutine={saveRoutine}
                  toast={toast}
                  t={t}
                />
              )
            ) : null}
          </div>

          {ui.botEditor
            ? (() => {
                const matchedPass = ui.botEditor.id ? snap.cityPasses.find((p) => p.bot === ui.botEditor?.id) : undefined;
                return (
                  <BotEditorSheet
                    editor={ui.botEditor}
                    availablePlugins={snap.plugins}
                    disabledPlugins={snap.disabledPlugins}
                    {...(matchedPass !== undefined ? { cityPass: matchedPass } : {})}
                    busy={snap.busy}
                    onPatch={(patch) => uiActions.patchBotEditor(patch)}
                    onOpenConnectors={() => uiActions.setConnectorsOpen(true)}
                    onGrantPass={async (botId, can) => {
                      const res = await grantCityPass({ bot: botId, can });
                      if (!res.ok) {
                        toast(outcomeErrorMessage(res, t("Couldn’t issue city pass.")), true);
                      } else {
                        toast(t("City pass issued."));
                      }
                    }}
                    onRevokePass={async (botId) => {
                      const res = await revokeCityPass(botId);
                      if (!res.ok) {
                        toast(outcomeErrorMessage(res, t("Couldn’t revoke city pass.")), true);
                      } else {
                        toast(t("City pass revoked."));
                      }
                    }}
                    onSave={(removeBot) => void onSaveBotEditor(removeBot)}
                    onClose={() => uiActions.closeBotEditor()}
                    t={t}
                  />
                );
              })()
            : null}

          {ui.connectorsOpen ? (
            <ConnectorsSheet
              availablePlugins={snap.plugins}
              disabledPlugins={snap.disabledPlugins}
              shellAppTitles={shellAppTitles}
              webEnabled={snap.webEnabled}
              webLocked={isWebLocked}
              mode={snap.mode}
              busy={snap.busy}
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
