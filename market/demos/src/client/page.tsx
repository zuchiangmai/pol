import { Button } from "@pol/ui-kit/button";
import { PageBar } from "@pol/ui-kit/page-bar";
import { EmptyState, SectionSkeleton } from "@pol/ui-kit/page-state";
import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { buildArchiveHandoffPrompt, parseArchiveHandoffParams } from "../archive-handoff.ts";
import { computeReplaceBotSidebarPatch } from "../bots.ts";
import { assignedRecaps, selectedDraft } from "../chat.ts";
import { isGardenSite } from "../garden.ts";
import { deliverableToMarkdown, previewDeliverable, resolveBotConnectedPlugins } from "../model.ts";
import { type PaletteActionId, projectRosterShortcutTargets } from "../palette-model.ts";
import { canReceiveInPost, verifiedArticle } from "../recap-delivery.ts";
import { resolvePrimaryBotId } from "../work.ts";
import { ActionDrafts } from "./action-drafts.tsx";
import { AgentBrainDrawer, BotEditorSheet, ConnectorsSheet } from "./agent-brain.tsx";
import { AgentRosterDock, DockTools } from "./agent-roster.tsx";
import { BotAvatar } from "./bot-avatar.tsx";
import { useBotLifecycle } from "./bot-lifecycle.tsx";
import { BotManagement, ChatHeader } from "./chat-header.tsx";
import { CommandPalette } from "./command-palette.tsx";
import { DemosSettingsDialog, KeyboardShortcutsDialog } from "./demos-dialogs.tsx";
import { DrawerIcon } from "./drawer-icon.tsx";
import { useEventDrafts } from "./event-drafts.tsx";
import { useEventCalendar, useReminders } from "./event-home.tsx";
import { GardenCanvas } from "./garden-canvas.tsx";
import { GroupStage } from "./group-chat.tsx";
import { HomeChatStage, InlinePluginActionsCard } from "./home-chat.tsx";
import { BotAvatarStack } from "./mention-capsule.tsx";
import { PaperCanvasPane } from "./paper-canvas.tsx";
import {
  botTitleOf,
  type DemosFace,
  type DemosProps,
  formatGroupBotCount,
  outcomeErrorMessage,
  recapPath,
  recapSourceFor,
} from "./shared.ts";
import type { DemosShortcutHandlers } from "./shortcuts.ts";
import { draftFor, draftOwner, personalLearning } from "./store.ts";
import { useTelegramGuide } from "./telegram-connector.tsx";
import { Versions } from "./versions.tsx";
import { renderInlineBotHandoffCards, useDemosHandoffs, useWorkPanel, WorkRoomStage } from "./work.tsx";
import type { ZuPostVerifyInput } from "./zupost-client.ts";
import "@pol/ui-kit/kiln.css";
import "./demos.css";
import "./home.css";

export { readBrowserFileAttachment } from "./attachment-input.tsx";
export type { DemosFace };

export function DemosPage(props: DemosProps): ReactNode {
  const account = props.useDemos((s) => JSON.stringify([s.city, s.me, s.canManageCity, s.canUseAssistant === true]));
  const owner = props.useDemos((s) =>
    s.me && (s.canManageCity || s.canUseAssistant === true) && s.scope === "self" && s.activeBot.scope === "self" ? draftOwner(s) : "",
  );
  const current = props.useStore((s) => s.account);
  const { openAccount } = props.actions;
  useLayoutEffect(() => {
    openAccount(account);
  }, [account, openAccount]);
  return current === account ? (
    <ActionDrafts key={account} owner={owner}>
      <Workspace {...props} />
    </ActionDrafts>
  ) : null;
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
    channels,
    toggleChannel,
    open,
    runAction,
    adopt,
    stop,
  } = props;
  const allShellApps = useApps((apps) => apps);
  const title = allShellApps.find((a) => a.name === "demos")?.title ?? t("Assistant");
  const shellAppTitles = new Map(allShellApps.map((a) => [a.name, a.title]));
  const snap = useDemos((s) => s);
  const names = props.useNames((n) => n);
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
  const calendar = useEventCalendar(
    props,
    installed("events") && (snap.canManageCity || snap.canUseAssistant === true) && !snap.cityClosed,
    archive,
  );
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
  const archiveHandoffRef = useRef<string | undefined>(undefined);
  const [target, setTarget] = useState<{ bot: string; key: string }>();
  const visit = useRef(0);
  const source = JSON.stringify([snap.city, snap.me, snap.scope, owner]);
  const openTask = async (job: string, bot: string) => {
    const revision = ++visit.current;
    const res = await open(job);
    if (revision !== visit.current) return;
    if (!res.ok || res.data.job !== job || res.data.bot !== bot || res.data.owner !== snap.me) {
      toast(t("Couldn’t open this chat."), true);
    }
  };

  const identityLoading = useMe((m) => m.loading === true);
  const cityLoaded = useCity((c) => c.loaded);
  const signedIn = Boolean(snap.me) && (snap.canManageCity || snap.canUseAssistant === true);
  const ready = snap.ready && !identityLoading && (!snap.me || cityLoaded);
  const work = useWorkPanel(props, snap, ready && signedIn, search);
  const activated = useRef(false);
  useEffect(() => {
    if (!ready || !signedIn || activated.current) return;
    activated.current = true;
    if (snap.libraryTasks.some((task) => !task.postDraftId && canReceiveInPost(snap, task) && verifiedArticle(task)))
      void configure({ refresh: true });
  }, [ready, snap, signedIn, configure]);

  const switching = useRef<{ bot: string; id: string } | null>(null);
  const { composerInputRef } = lifecycle;
  const [hiddenRoutineTips, setHiddenRoutineTips] = useState<ReadonlySet<string>>(() => new Set());
  const prefilled = useRef<string | null>(null);
  const routineSuggestion =
    snap.cityClosed || hiddenRoutineTips.has(snap.activeBot.id)
      ? undefined
      : {
          prefill: () => {
            const prompt = t("Help me set up a routine. Ask what it should do and when it should run.");
            if (!ui.draft.endsWith(prompt)) uiActions.setDraft(owner, ui.draft ? `${ui.draft}\n\n${prompt}` : prompt);
            prefilled.current = owner;
            uiActions.setDrawerOpen(false);
          },
          hide: () => setHiddenRoutineTips((previous) => new Set(previous).add(snap.activeBot.id)),
        };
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

  useEffect(() => {
    if (!ready || !signedIn) return;
    const ref = parseArchiveHandoffParams(search);
    if (!ref) return;
    const token = `${ref.id}:${ref.title ?? ""}`;
    if (archiveHandoffRef.current === token) return;
    archiveHandoffRef.current = token;
    uiActions.setDraft(owner, buildArchiveHandoffPrompt(ref));
    if (typeof window !== "undefined" && window.location.search.includes("archive=")) {
      const next = new URLSearchParams(window.location.search);
      next.delete("archive");
      next.delete("title");
      const query = next.toString();
      window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`);
    }
  }, [ready, signedIn, search, owner, uiActions]);

  const returnTab = useRef<"activity" | "library">("activity");
  useEffect(() => {
    if (!ui.drawerOpen) returnTab.current = "activity";
    else if (ui.drawerTab !== "canvas") returnTab.current = ui.drawerTab;
  }, [ui.drawerOpen, ui.drawerTab]);

  const canvasTask =
    ui.drawerOpen && ui.drawerTab === "canvas"
      ? ui.canvasJobId && ui.canvasJobId !== activeForCurrentBot?.job
        ? snap.libraryTasks.find((task) => task.job === ui.canvasJobId)
        : activeForCurrentBot
      : undefined;
  const canvasDeliverable = canvasTask?.deliverables.find((d) => d.id === ui.canvasDeliverableId);
  const prevCanvasRef = useRef<{ readonly job: string; readonly count: number; readonly ids: ReadonlySet<string> } | undefined>(undefined);
  useEffect(() => {
    if (!ui.drawerOpen || ui.drawerTab !== "canvas" || !canvasTask) {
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
  }, [ui.drawerOpen, ui.drawerTab, ui.canvasDeliverableId, canvasTask, uiActions]);
  const recapBot = archive && canvasTask && snap.bots.find((bot) => bot.id === canvasTask.bot);
  const canArchive = recapBot && resolveBotConnectedPlugins(recapBot, snap.plugins, snap.disabledPlugins).includes("archive");

  const gardenRef =
    canvasTask && canvasDeliverable && isGardenSite(canvasDeliverable)
      ? { job: canvasTask.job, deliverableId: canvasDeliverable.id }
      : undefined;
  const canRevise = gardenRef && selectedDraft(activeForCurrentBot, canvasTask, gardenRef);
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
  const [workRoomId, setWorkRoomId] = useState<string>();
  const [focusedEventRef, setFocusedEventRef] = useState<string>();
  const urlWorkSyncedRef = useRef<string | undefined>(undefined);
  const handoffs = useDemosHandoffs({
    work: props.work,
    snap,
    ready: ready && signedIn,
    openedWorkRoomId: workRoomId,
    focusedEventRef,
  });

  useEffect(() => {
    const route = `${move}:${search}`;
    if (!ready || !signedIn || urlWorkSyncedRef.current === route) return;
    urlWorkSyncedRef.current = route;
    const params = new URLSearchParams(search);
    const urlRoom = params.get("room")?.trim();
    const urlEvent = params.get("eventRef")?.trim();
    if (urlRoom && snap.canManageCity && !snap.cityClosed) {
      setRoomId(undefined);
      setFocusedEventRef(undefined);
      setWorkRoomId(urlRoom);
      uiActions.setDrawerOpen(false);
      uiActions.setAllAgentsOpen(false);
      uiActions.setShareMenuOpen(false);
      return;
    }
    if (!urlRoom) setWorkRoomId(undefined);
    if (urlEvent) {
      const mainId = resolvePrimaryBotId(snap);
      setRoomId(undefined);
      setWorkRoomId(undefined);
      setFocusedEventRef(urlEvent);
      uiActions.setDrawerOpen(false);
      uiActions.setAllAgentsOpen(false);
      uiActions.setShareMenuOpen(false);
      if (mainId && mainId !== snap.activeBot.id) {
        uiActions.syncDraftBot(mainId);
        void configure({ bot: mainId });
      }
    }
  }, [move, search, ready, signedIn, snap, configure, uiActions]);

  useEffect(() => {
    if (!focusedEventRef || !handoffs.primaryBotId || !snap.me) return;
    const links = assignedRecaps(snap.libraryTasks, snap.me, handoffs.primaryBotId, focusedEventRef);
    const firstHref = links[0]?.href;
    const msgKey = firstHref ? new URLSearchParams(firstHref.split("?")[1] ?? "").get("message") : null;
    if (msgKey) {
      setTarget((prev) =>
        prev?.bot === handoffs.primaryBotId && prev.key === msgKey ? prev : { bot: handoffs.primaryBotId, key: msgKey },
      );
    }
  }, [focusedEventRef, handoffs.primaryBotId, snap.libraryTasks, snap.me]);

  const dispatchWithHandoffs: DemosFace["dispatch"] = async (input) => {
    const res = await dispatch(input);
    if (res.ok) void handoffs.refreshMail();
    return res;
  };
  const steerWithHandoffs: DemosFace["steer"] = async (input) => {
    const res = await steer(input);
    if (res.ok) void handoffs.refreshMail();
    return res;
  };
  const retryWithHandoffs: DemosFace["retrySubmission"] = props.retrySubmission
    ? async (requestId) => {
        const res = await props.retrySubmission!(requestId);
        if (res.ok) void handoffs.refreshMail();
        return res;
      }
    : undefined;

  const telegram = useTelegramGuide(snap, props, (bot) => {
    uiActions.setConnectorsOpen(false);
    uiActions.closeBotEditor();
    uiActions.setDrawerOpen(false);
    uiActions.setAllAgentsOpen(false);
    uiActions.setShareMenuOpen(false);
    setRoomId(undefined);
    setWorkRoomId(undefined);
    setFocusedEventRef(undefined);
    setTarget(undefined);
    visit.current += 1;
    if (snap.activeBot.id !== bot) {
      uiActions.syncDraftBot(bot);
      void configure({ bot });
    }
    composerInputRef.current?.focus();
  });
  const room = snap.groups?.find((g) => g.id === roomId);
  const roomKey = JSON.stringify(["room", roomId, "draft"]);
  const roomDraft = draftFor(state, roomKey);
  const inGroup = !!props.groupChat && (roomId === "" || !!room);
  const inWorkRoom = Boolean(workRoomId) && snap.canManageCity && !snap.cityClosed;
  const activeWorkRoom = inWorkRoom ? handoffs.workData?.items.find((item) => item.id === workRoomId) : undefined;
  const { toggle: toggleDrafts, dialog: draftDialog } = useEventDrafts(snap, inGroup || inWorkRoom, saveRoutine, runRoutine, toast, t);
  const clearWorkQueryParams = () => {
    const params = new URLSearchParams(search);
    if (params.has("room") || params.has("eventRef")) go(home ? "/" : "/demos");
  };
  const openGroup = (id: string) => {
    setWorkRoomId(undefined);
    setFocusedEventRef(undefined);
    setRoomId(id === "exit" ? undefined : id);
    uiActions.setShareMenuOpen(false);
    uiActions.setDrawerOpen(false);
    uiActions.setAllAgentsOpen(false);
    clearWorkQueryParams();
  };
  const openWorkRoom = (id: string | undefined) => {
    setRoomId(undefined);
    setFocusedEventRef(undefined);
    setWorkRoomId(id);
    uiActions.setShareMenuOpen(false);
    uiActions.setDrawerOpen(false);
    uiActions.setAllAgentsOpen(false);
    if (!id) clearWorkQueryParams();
  };
  const allowFind =
    !inGroup &&
    !inWorkRoom &&
    ready &&
    signedIn &&
    snap.bots.length > 0 &&
    !ui.drawerOpen &&
    !ui.allAgentsOpen &&
    !ui.shortcutsOpen &&
    !ui.settingsTab &&
    !ui.botEditor &&
    !ui.connectorsOpen &&
    !context?.reminders.opened;
  useEffect(() => {
    const root = mast.current?.closest(".dm-root");
    if (allowFind && root)
      return onChatFind(root, () => {
        uiActions.setShareMenuOpen(false);
        find.current?.();
      });
  }, [allowFind, onChatFind, uiActions]);

  const appleShortcuts = props.appleShortcuts ?? true;
  const shortcutBinder = props.onDemosShortcuts;
  const updateChecker = props.checkForUpdates;
  const locked = lifecycle.saving || snap.busy || snap.cityClosed;

  const selectBot = (botId: string) => {
    setRoomId(undefined);
    setWorkRoomId(undefined);
    setFocusedEventRef(undefined);
    visit.current += 1;
    setTarget(undefined);
    uiActions.setShareMenuOpen(false);
    if (botId !== snap.activeBot.id) uiActions.syncDraftBot(botId);
    void configure({ bot: botId });
    clearWorkQueryParams();
  };

  const selectChatHit = (botId: string, turnKey: string) => {
    setRoomId(undefined);
    setWorkRoomId(undefined);
    setFocusedEventRef(undefined);
    visit.current += 1;
    uiActions.setDrawerOpen(false);
    uiActions.setShareMenuOpen(false);
    setTarget({ bot: botId, key: turnKey });
    if (botId !== snap.activeBot.id) uiActions.syncDraftBot(botId);
    void configure({ bot: botId });
    clearWorkQueryParams();
  };

  const handleToggleCurrentBotUnread = () => {
    uiActions.setAllAgentsOpen(false);
    if (!snap.bots.length) return;
    const currentId = snap.activeBot.id;
    const hasCount = (snap.botStatuses[currentId]?.unread ?? 0) > 0;
    const isUnread = snap.unreadBots.includes(currentId) || hasCount;
    const nextUnread = isUnread
      ? snap.unreadBots.filter((id) => id !== currentId)
      : [...snap.unreadBots.filter((id) => id !== currentId), currentId];
    if (isUnread && hasCount) {
      void configure({ bot: currentId, unreadBots: nextUnread });
    } else {
      void configure({ unreadBots: nextUnread });
    }
  };

  const handleCheckForUpdates = async () => {
    uiActions.setAllAgentsOpen(false);
    const result = updateChecker ? await updateChecker() : "up-to-date";
    if (result === "updated") toast(t("Updating…"));
    else if (result === "offline") toast(t("Check your connection and try again."), true);
    else toast(t("Up to date."));
  };

  const handlePaletteAction = (actionId: PaletteActionId) => {
    switch (actionId) {
      case "new-bot":
        uiActions.openCreateBot();
        return;
      case "create-group":
        openGroup("");
        return;
      case "toggle-unread":
        handleToggleCurrentBotUnread();
        return;
      case "shortcuts":
        uiActions.setShortcutsOpen(true);
        return;
      case "connect-apps":
        uiActions.setConnectorsOpen(true);
        return;
      case "check-updates":
        void handleCheckForUpdates();
        return;
    }
  };

  const shortcutHandlersRef = useRef<DemosShortcutHandlers>({
    onTogglePalette: () => {},
    onSelectIndex: (_slot: number) => false,
    onToggleShortcuts: () => {},
  });
  shortcutHandlersRef.current = {
    onTogglePalette: () => {
      if (ui.allAgentsOpen) {
        uiActions.setAllAgentsOpen(false);
      } else {
        uiActions.setShareMenuOpen(false);
        uiActions.setDrawerOpen(false);
        uiActions.setAllAgentsOpen(true);
      }
    },
    onToggleShortcuts: () => {
      uiActions.setShortcutsOpen(!ui.shortcutsOpen);
    },
    onSelectIndex: (slot) => {
      const targets = projectRosterShortcutTargets({
        bots: snap.bots,
        pinnedBots: snap.pinnedBots,
        hiddenBots: snap.hiddenBots,
        botOrder: snap.botOrder,
        activeBotId: snap.activeBot.id,
        ...(snap.groups !== undefined ? { groups: snap.groups } : {}),
        groupChatEnabled: Boolean(props.groupChat),
      });
      const picked = targets[slot - 1];
      if (!picked) return false;
      uiActions.setAllAgentsOpen(false);
      uiActions.setShortcutsOpen(false);
      uiActions.closeSettings();
      uiActions.setConnectorsOpen(false);
      if (picked.kind === "bot") selectBot(picked.botId);
      else openGroup(picked.roomId);
      return true;
    },
  };

  useEffect(() => {
    const root = mast.current?.closest(".dm-root");
    if (!ready || !signedIn || !root || !shortcutBinder) return;
    return shortcutBinder(
      root,
      {
        onTogglePalette: () => shortcutHandlersRef.current.onTogglePalette(),
        onSelectIndex: (slot) => shortcutHandlersRef.current.onSelectIndex(slot),
        onToggleShortcuts: () => shortcutHandlersRef.current.onToggleShortcuts(),
      },
      appleShortcuts,
    );
  }, [ready, signedIn, shortcutBinder, appleShortcuts]);

  const ownerName = snap.me ? names.of(snap.me).trim() : "";
  const ownerHandle = snap.me ? (names.handle(snap.me)?.trim() ?? "") : "";
  const ownerDisplay = (ownerName && !ownerName.startsWith("did:") ? ownerName : ownerHandle) || snap.me;
  useEffect(() => {
    if (!mast.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setCompact(entry.contentRect.width <= 760);
    });
    observer.observe(mast.current);
    return () => observer.disconnect();
  }, []);
  const appPermissions = {
    activeBot: snap.activeBot,
    availablePlugins: snap.plugins,
    disabledPlugins: snap.disabledPlugins,
    shellAppTitles,
    shellApps: allShellApps,
    busy: snap.busy || lifecycle.saving || snap.cityClosed,
    configure,
    t,
    onSelectApps: (plugins: string[]) => void lifecycle.save({ id: snap.activeBot.id, name: snap.activeBot.name, plugins }),
  };
  const mobileRoom = home && compact && (inGroup || inWorkRoom);
  const roomMembers = room ? room.members.flatMap((m) => snap.bots.filter((b) => b.scope === "self" && b.id === m.bot)) : [];
  const workRoomMembers = activeWorkRoom?.bot ? snap.bots.filter((b) => b.scope === "self" && b.id === activeWorkRoom.bot) : [];
  const roomSummary = inWorkRoom ? (
    <>
      {workRoomMembers.length ? <BotAvatarStack bots={workRoomMembers} /> : null}
      <span className="dm-capsule-name" dir="auto">
        {activeWorkRoom?.title || t("Work Group")}
      </span>
    </>
  ) : (
    <>
      {room ? <BotAvatarStack bots={roomMembers} /> : null}
      <span className="dm-capsule-name" dir="auto">
        {room?.title || t("New Group Chat")}
      </span>
      {room ? <small className="dm-room-count">{formatGroupBotCount(room.members.length, t)}</small> : null}
    </>
  );
  const chatActions =
    inGroup || inWorkRoom ? (
      <>
        {mobileRoom ? (
          <span className="dm-agent-capsule dm-room-back">{roomSummary}</span>
        ) : (
          <button
            type="button"
            className="dm-agent-capsule dm-room-back"
            aria-label={t("Back")}
            title={t("Back")}
            onClick={() => (inWorkRoom ? openWorkRoom(undefined) : openGroup("exit"))}
          >
            <DrawerIcon icon="chevron" />
            {roomSummary}
          </button>
        )}
        <button type="button" className="dm-share-pill" aria-label={t("All Bots")} onClick={() => uiActions.setAllAgentsOpen(true)}>
          <DrawerIcon icon="bots" />
        </button>
      </>
    ) : ready && signedIn && snap.bots.length ? (
      <ChatHeader key={owner} snap={snap} ui={ui} uiActions={uiActions} t={t} />
    ) : undefined;
  const header = chatActions;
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

  const editedBot = ui.botEditor?.id ? snap.bots.find((bot) => bot.id === ui.botEditor?.id) : undefined;
  const initialMode = editedBot?.replyMode ?? (snap.activeBot.replyMode || snap.deletedBots[0]?.replyMode ? "chat" : undefined);
  const onSaveBotEditor = async (removeBot = false): Promise<void> => {
    const ed = ui.botEditor;
    if (!ed) return;
    if (removeBot && ed.id) return lifecycle.requestDelete(ed.id);
    const name = ed.name.trim();
    if (!name) return;
    const saved = await lifecycle.save({
      ...(ed.id ? { id: ed.id } : {}),
      name: editedBot && name === botTitleOf(editedBot, t) ? editedBot.name : name,
      icon: ed.icon,
      prompt: ed.prompt,
      ...(ed.mode === "create" ? { plugins: ed.plugins } : {}),
      ...(initialMode && ed.replyMode ? { replyMode: ed.replyMode } : {}),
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

  const [dockSize, setDockSize] = useState(() => props.sidebar?.read(state.account) ?? { collapsed: false });
  const [previewWidth, setPreviewWidth] = useState<number>();
  const dockWidth = previewWidth ?? (dockSize.collapsed ? 88 : dockSize.wide);
  const resizeDock = (width: number | undefined) => {
    const next = width === 88 ? { ...dockSize, collapsed: true } : { collapsed: false, ...(width ? { wide: width } : {}) };
    setPreviewWidth(undefined);
    setDockSize(next);
    props.sidebar?.write(state.account, width === undefined ? undefined : next);
  };
  const toolsInHeader = Boolean(home && ready && signedIn && dockWidth !== 88 && !compact);
  const launcherLabel = mobileRoom ? t("Back") : t("Apps");
  const launcher = (
    <button
      type="button"
      className="dm-home-apps"
      aria-label={launcherLabel}
      title={launcherLabel}
      onClick={() => (mobileRoom ? (inWorkRoom ? openWorkRoom(undefined) : openGroup("exit")) : go("/?apps=1"))}
    >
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
  );
  const dockStyle: CSSProperties & { "--dm-dock-width"?: string } = dockWidth ? { "--dm-dock-width": `${dockWidth}px` } : {};
  const drawerMode = !ui.drawerOpen || !snap.bots.length ? "closed" : canvasDeliverable ? "canvas" : "open";
  const shell = useRef<HTMLElement>(null);
  const [overlay, setOverlay] = useState(false);
  const showingDrawer = drawerMode !== "closed" && !ui.shareMenuOpen && ready && signedIn;

  useLayoutEffect(() => {
    const host = shell.current;
    const dock = host?.querySelector<HTMLElement>(".dm-dock");
    if (!showingDrawer || !host || !dock) {
      setOverlay(false);
      return;
    }
    const measure = () => {
      const space = host.clientWidth - dock.offsetWidth;
      const chat = drawerMode === "canvas" ? space * 0.44 : space - 310;
      setOverlay(dock.offsetWidth > 0 && chat < 424);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    observer.observe(dock);
    return () => observer.disconnect();
  }, [showingDrawer, drawerMode]);

  const floating = showingDrawer && overlay;
  const previousDrawer = useRef(drawerMode);
  useLayoutEffect(() => {
    if (drawerMode === "closed" && prefilled.current === owner) {
      prefilled.current = null;
      const input = composerInputRef.current;
      input?.focus({ preventScroll: true });
      if (input) input.setSelectionRange(input.value.length, input.value.length);
    } else if (
      previousDrawer.current !== "closed" &&
      drawerMode === "closed" &&
      mast.current?.ownerDocument.activeElement === mast.current?.ownerDocument.body
    ) {
      mast.current?.querySelector<HTMLButtonElement>(".dm-agent-capsule")?.focus({ preventScroll: true });
    }
    previousDrawer.current = drawerMode;
  }, [drawerMode, owner, composerInputRef]);
  useLayoutEffect(() => {
    const host = shell.current;
    if (!floating || !host) return;
    const behind = host.querySelectorAll<HTMLElement>(":scope > :is(.dm-dock, .dm-stage)");
    for (const section of behind) section.inert = true;
    const pane = drawerMode === "canvas" ? ".dm-canvas-pane" : ".dm-drawer";
    host.querySelector<HTMLButtonElement>(`${pane} .dm-drawer-top button:not(:disabled)`)?.focus({ preventScroll: true });
    return () => {
      for (const section of behind) section.inert = false;
    };
  }, [floating, drawerMode]);

  return (
    <div className="frame dm-root" style={dockStyle} data-home-chat={home || !!context || undefined}>
      <div ref={mast} className="dm-mast">
        {home ? (
          <header className="dm-home-bar">
            {toolsInHeader ? (
              <DockTools t={t} onSetAllAgentsOpen={uiActions.setAllAgentsOpen} onCreateBot={() => uiActions.openCreateBot()}>
                {launcher}
              </DockTools>
            ) : (
              launcher
            )}
            {header}
          </header>
        ) : (
          bar
        )}
      </div>
      {line}
      {!ready ? (
        <main className="dm-skeleton-wrap">
          <BotAvatar bot={snap.activeBot} state="thinking" className="dm-loading-bot" />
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
          <section
            ref={shell}
            className="dm-shell"
            aria-label={title}
            data-drawer={drawerMode}
            data-overlay={floating || undefined}
            onKeyDown={(event) => {
              if (
                !showingDrawer ||
                event.key !== "Escape" ||
                event.defaultPrevented ||
                event.nativeEvent.isComposing ||
                event.keyCode === 229
              )
                return;
              if (
                !(event.target instanceof Element) ||
                event.target.closest('[role="dialog"], [role="menu"], input, textarea, [contenteditable]')
              )
                return;
              if (!floating && !event.target.closest(".dm-drawer")) return;
              event.preventDefault();
              event.stopPropagation();
              uiActions.setDrawerOpen(false);
            }}
          >
            <AgentRosterDock
              onResize={resizeDock}
              previewWidth={setPreviewWidth}
              wideWidth={dockSize.wide}
              toolsInHeader={toolsInHeader}
              onConnectApps={() => uiActions.setConnectorsOpen(true)}
              activeBot={snap.activeBot}
              {...(inGroup && room ? { activeGroupId: room.id } : {})}
              {...(inWorkRoom && workRoomId ? { activeWorkRoomId: workRoomId } : {})}
              bots={snap.bots}
              onDeleteBot={lifecycle.requestDelete}
              locked={locked}
              pinnedBots={snap.pinnedBots}
              hiddenBots={snap.hiddenBots}
              unreadBots={snap.unreadBots}
              attentionBots={handoffs.attentionBots}
              botOrder={snap.botOrder}
              mainBot={snap.mainBot ?? ""}
              botGroups={snap.botGroups ?? {}}
              {...(snap.groups !== undefined ? { groups: snap.groups } : {})}
              groupChatEnabled={Boolean(props.groupChat)}
              workRooms={handoffs.visibleWorkRooms}
              ownerDisplay={ownerDisplay}
              currentDraft={ui.draft}
              draftsByBot={Object.fromEntries(Object.entries(ui.draftsByBot).map(([id, draft]) => [id, draft.draft]))}
              botStatuses={snap.botStatuses}
              tasks={snap.tasks}
              configure={configure}
              onSelectBot={selectBot}
              onSelectGroup={openGroup}
              onSelectWorkRoom={(id) => openWorkRoom(id)}
              onDuplicateBot={lifecycle.duplicate}
              onCreateBot={(replaceSourceBotId) => uiActions.openCreateBot(replaceSourceBotId)}
              onSetAllAgentsOpen={(openFlag) => uiActions.setAllAgentsOpen(openFlag)}
              toast={toast}
              t={t}
            />

            {!inGroup && !inWorkRoom && ui.shareMenuOpen && snap.bots.length > 0 ? (
              <BotManagement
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
            ) : null}
            {inWorkRoom && workRoomId ? (
              <WorkRoomStage
                key={`work-room:${workRoomId}`}
                roomId={workRoomId}
                data={handoffs.workData}
                waiting={handoffs.workWaiting}
                failed={handoffs.workFailed}
                onRetry={handoffs.retryWorkRead}
                actWork={handoffs.actWork}
                snap={snap}
                names={names}
                go={go}
                t={t}
              />
            ) : inGroup && props.groupChat ? (
              <GroupStage
                key={roomId}
                room={room}
                draft={{
                  text: roomDraft.draft,
                  bindings: roomDraft.bindings ?? [],
                  edit: (text, bindings) => uiActions.setDraft(roomKey, text, bindings),
                  sent: () => uiActions.markSent(roomKey, { ...roomDraft, account: state.account, draftRef: null }),
                }}
                bots={snap.bots}
                change={props.groupChat}
                open={openGroup}
                locked={snap.cityClosed}
                t={t}
              />
            ) : snap.bots.length ? (
              <HomeChatStage
                requests={props.requests}
                work={props.work}
                roomContextId={
                  focusedEventRef
                    ? `event:${focusedEventRef}`
                    : handoffs.routedMail.some((entry) => entry.botId === snap.activeBot.id)
                      ? `handoff:${snap.activeBot.id}`
                      : undefined
                }
                groupChat={props.groupChat}
                openGroup={openGroup}
                names={names}
                cards={props.cards}
                telegram={telegram.node}
                handoffs={
                  !snap.cityClosed
                    ? renderInlineBotHandoffCards({
                        snap,
                        names,
                        primaryBotId: handoffs.primaryBotId,
                        mailItems: handoffs.routedMail.filter((entry) => entry.botId === snap.activeBot.id),
                        roomlessTasks: handoffs.roomlessTasks,
                        editorialItems: handoffs.visibleEditorial,
                        focusedEventRef,
                        coordinators: handoffs.workData?.coordinators ?? [],
                        actMail: handoffs.actMail,
                        dismissCheck: handoffs.dismissCheck,
                        actWork: handoffs.actWork,
                        go,
                        t,
                      })
                    : null
                }
                saveBot={saveBot}
                onTelegram={props.guideChannel ? telegram.onTelegram : undefined}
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
                shellApps={allShellApps}
                {...(activeForCurrentBot ? { activeForCurrentBot } : {})}
                ui={ui}
                uiActions={uiActions}
                configure={configure}
                dispatch={dispatchWithHandoffs}
                answer={answer}
                resume={resume}
                steer={steerWithHandoffs}
                retrySubmission={retryWithHandoffs}
                dismissSubmission={props.dismissSubmission}
                learning={props.learning}
                saveRoutine={saveRoutine}
                runRoutine={runRoutine}
                onOpenTask={openTask}
                runAction={runAction}
                adopt={adopt}
                stop={stop}
                go={go}
                toast={toast}
                t={t}
              />
            ) : null}

            {floating ? (
              <button
                type="button"
                className="dm-drawer-scrim"
                aria-label={t("Back")}
                tabIndex={-1}
                onClick={() => uiActions.setDrawerOpen(false)}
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
                  onPreviewEscape={props.onPreviewEscape}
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
                  versions={
                    canvasTask.checkpoints.length && canvasTask.bot === snap.activeBot.id ? (
                      <Versions
                        task={canvasTask}
                        busy={snap.busy || snap.cityClosed || snap.mode !== "agent"}
                        restore={restore}
                        branchCheckpoint={branchCheckpoint}
                        toast={toast}
                        t={t}
                      />
                    ) : null
                  }
                  pair={recapPath(canvasTask)}
                  canReceive={canReceiveInPost(snap, canvasTask)}
                  imported={Boolean(canvasTask.postDraftId)}
                  postDraftId={canvasTask.postDraftId}
                  onVerifyZuPost={snap.mode === "none" ? undefined : verifyZuPostWithAgent}
                  source={recapSourceFor(canvasTask, canvasDeliverable)}
                  archiveRecap={canArchive ? props.archiveRecap : undefined}
                  key={JSON.stringify([snap.city, snap.me, canvasTask.job, canvasDeliverable.id])}
                  actionCard={
                    actionPreview?.kind === "plugin_actions" ? (
                      <InlinePluginActionsCard
                        job={canvasTask.job}
                        deliverable={canvasDeliverable}
                        preview={actionPreview}
                        plugins={snap.plugins}
                        shellApps={allShellApps}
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
                  onBackToProfile={() => uiActions.setDrawerTab(returnTab.current)}
                  onClose={() => uiActions.setDrawerOpen(false)}
                  t={t}
                />
              ) : (
                <AgentBrainDrawer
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
                  routineSuggestion={routineSuggestion}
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
          </section>

          {work.dialog}
          {draftDialog}
          {lifecycle.dialog}
          <CommandPalette
            open={ui.allAgentsOpen}
            apple={appleShortcuts}
            bots={snap.bots}
            deletedBots={snap.deletedBots}
            activeBot={snap.activeBot}
            {...(inGroup && room ? { activeRoomId: room.id } : {})}
            {...(inWorkRoom && workRoomId ? { activeWorkRoomId: workRoomId } : {})}
            pinnedBots={snap.pinnedBots}
            hiddenBots={snap.hiddenBots}
            unreadBots={snap.unreadBots}
            attentionBots={handoffs.attentionBots}
            botOrder={snap.botOrder}
            botGroups={snap.botGroups ?? {}}
            botStatuses={snap.botStatuses}
            tasks={snap.tasks}
            {...(snap.groups !== undefined ? { groups: snap.groups } : {})}
            workRooms={handoffs.visibleWorkRooms.map(({ room: wr, needsAttention }) => ({
              id: wr.id,
              title: wr.title,
              ...(wr.bot ? { bot: wr.bot } : {}),
              needsAttention,
            }))}
            groupChatEnabled={Boolean(props.groupChat)}
            ownerDisplay={ownerDisplay}
            {...(props.search !== undefined ? { searchMessages: props.search } : {})}
            locked={locked}
            onClose={() => uiActions.setAllAgentsOpen(false)}
            onSelectBot={selectBot}
            onSelectGroup={openGroup}
            onSelectWorkRoom={(id) => openWorkRoom(id)}
            onSelectChatHit={(botId, turnKey) => selectChatHit(botId, turnKey)}
            onAction={handlePaletteAction}
            onOpenSettings={(tab) => uiActions.openSettings(tab)}
            onUnhideBot={(botId) => {
              void configure({ hiddenBots: snap.hiddenBots.filter((id) => id !== botId) });
            }}
            onRestoreBot={lifecycle.restore}
            t={t}
          />
          <KeyboardShortcutsDialog open={ui.shortcutsOpen} apple={appleShortcuts} onClose={() => uiActions.setShortcutsOpen(false)} t={t} />
          <DemosSettingsDialog
            tab={ui.settingsTab}
            snap={snap}
            ownerDisplay={ownerDisplay}
            {...(ownerHandle ? { ownerHandle } : {})}
            cityName={cityName}
            groupChatEnabled={Boolean(props.groupChat)}
            locked={locked}
            onChangeTab={(nextTab) => uiActions.openSettings(nextTab)}
            onClose={() => uiActions.closeSettings()}
            configure={configure}
            onOpenConnectors={() => uiActions.setConnectorsOpen(true)}
            workConsent={handoffs.workData?.consent}
            onToggleWorkConsent={
              props.work && handoffs.workData
                ? async (nextEnabled) => {
                    const mainId = handoffs.workData?.primary || handoffs.primaryBotId;
                    if (!mainId) return false;
                    const res = await handoffs.actWork({ action: "consent", id: mainId, enabled: nextEnabled });
                    return res.ok;
                  }
                : undefined
            }
            go={go}
            toast={toast}
            t={t}
          />
          {ui.botEditor ? (
            <BotEditorSheet
              editor={ui.botEditor}
              replyMode={initialMode && (ui.botEditor.replyMode ?? initialMode)}
              availablePlugins={snap.plugins}
              disabledPlugins={snap.disabledPlugins}
              shellAppTitles={shellAppTitles}
              shellApps={allShellApps}
              busy={snap.busy || lifecycle.saving || snap.cityClosed}
              onPatch={(patch) => uiActions.patchBotEditor(patch)}
              onSave={(removeBot) => void onSaveBotEditor(removeBot)}
              onClose={() => uiActions.closeBotEditor()}
              t={t}
            />
          ) : null}

          {ui.connectorsOpen ? (
            <ConnectorsSheet
              {...appPermissions}
              me={snap.me}
              cityId={snap.city ?? ""}
              imChannels={snap.imChannels ?? []}
              onStartTelegram={telegram.start}
              bots={snap.bots}
              webEnabled={snap.webEnabled}
              mode={snap.mode}
              refreshChannels={channels}
              toggleChannel={toggleChannel}
              workApi={props.work}
              onOpenMySkills={work.showSkills}
              onOpenBotSkills={work.showBotSkills}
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
