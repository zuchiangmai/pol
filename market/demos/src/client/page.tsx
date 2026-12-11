import type { SourceHook } from "@pol/ui";
import { Button } from "@pol/ui-kit/button";
import { PageBar } from "@pol/ui-kit/page-bar";
import { EmptyState, SectionSkeleton } from "@pol/ui-kit/page-state";
import { type ReactNode, useMemo, useState } from "react";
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
  useApps,
  useStore,
  actions,
  renderFactorySlot,
  go,
  toast,
  t,
  configure,
  saveBot,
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
              bots={snap.bots}
              botStatuses={snap.botStatuses}
              tasks={snap.tasks}
              allAgentsOpen={ui.allAgentsOpen}
              connectorsOpen={ui.connectorsOpen}
              onSelectBot={(botId) => {
                uiActions.setShareMenuOpen(false);
                void configure({ bot: botId });
              }}
              onCreateBot={() => uiActions.openCreateBot()}
              onSetAllAgentsOpen={(openFlag) => uiActions.setAllAgentsOpen(openFlag)}
              onSetConnectorsOpen={(openFlag) => uiActions.setConnectorsOpen(openFlag)}
              t={t}
            />

            <HomeChatStage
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

          {ui.botEditor ? (
            <BotEditorSheet
              editor={ui.botEditor}
              availablePlugins={snap.plugins}
              disabledPlugins={snap.disabledPlugins}
              busy={snap.busy}
              onPatch={(patch) => uiActions.patchBotEditor(patch)}
              onOpenConnectors={() => uiActions.setConnectorsOpen(true)}
              onSave={(removeBot) => void onSaveBotEditor(removeBot)}
              onClose={() => uiActions.closeBotEditor()}
              t={t}
            />
          ) : null}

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
