import { hashCommandInput } from "@pol/app-kit";
import { cell, isSource, type Source } from "@pol/app-kit/source";
import { lang } from "@pol/locale/words";
import { bindCommands, createObjectUrlPool, namesCell, sentence, withSaid } from "@pol/ui/helpers";
import { openDeckSlides } from "@pol/ui-kit/deck-slides";
import type { Context } from "cordis";
import type { DemosModel } from "../model.ts";
import { isPreviewEscapeMessage } from "../preview-sandbox.ts";
import { bindAttachmentUrlPool, clearStagedAttachments } from "./attachment-input.tsx";
import { onChatFind } from "./find-shortcut.ts";
import { clearInstalledMentionSkills } from "./mention-capsule.tsx";
import { bindMentionSkillLoader } from "./mentions.tsx";
import { type DemosFace, DemosPage } from "./page.tsx";
import { createPanelSwrCache } from "./panel-cache.ts";
import { onDraftReview } from "./review-events.ts";
import type { EventMaterials } from "./shared.ts";
import { bindDemosShortcuts, checkForAppUpdates, isApplePlatform } from "./shortcuts.ts";
import { demosUiStore } from "./store.ts";
import { createTurnCache } from "./turn-cache.ts";

export const inject = ["slots", "model.demos"];

function uiLanguage(): string {
  const { language, script } = new Intl.Locale(lang());
  return script ? `${language}-${script}` : language;
}

const minute = {
  getSnapshot: () => Math.floor(Date.now() / 60000) * 60000,
  subscribe(wake: () => void) {
    if (typeof document === "undefined") return () => {};
    const timer = setInterval(wake, 15000);
    document.addEventListener("visibilitychange", wake);
    return () => {
      document.removeEventListener("visibilitychange", wake);
      clearInterval(timer);
    };
  },
};

function materialSource(ctx: Context) {
  const empty: EventMaterials = new Map();
  const materials = cell(empty);
  ctx.inject(["domain.archive"], (inner) => {
    const domain: unknown = inner.get("domain.archive");
    if (!domain || typeof domain !== "object" || !("eventMaterials" in domain) || !isSource(domain.eventMaterials)) return;
    const source = domain.eventMaterials as Source<EventMaterials>;
    inner.effect(() => {
      const read = () => materials.set(source.getSnapshot());
      const off = source.subscribe(read);
      read();
      return () => {
        off();
        materials.set(empty);
      };
    }, "demos.archive");
  });
  return materials;
}

export function apply(ctx: Context): void {
  const materials = materialSource(ctx);
  const store = demosUiStore();
  const raw = ctx["model.demos"];
  const rawWake = raw.wake;
  const workWake = cell(0);
  if (rawWake) {
    const wake = () => {
      rawWake();
      workWake.set(workWake.getSnapshot() + 1);
    };
    ctx.on?.("link/state", (linkState: unknown) => {
      const hasServiceTable = (ctx as { get?(name: string): unknown }).get?.("domain.services") !== undefined;
      if (linkState === "up" && !hasServiceTable) wake();
    });
    ctx.effect(() => {
      const cleanups: (() => void)[] = [];
      if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
        const onVisibility = () => {
          if (document.visibilityState === "visible") wake();
        };
        document.addEventListener("visibilitychange", onVisibility);
        cleanups.push(() => document.removeEventListener("visibilitychange", onVisibility));
      }
      if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
        window.addEventListener("online", wake);
        window.addEventListener("focus", wake);
        cleanups.push(() => {
          window.removeEventListener("online", wake);
          window.removeEventListener("focus", wake);
        });
      }
      return () => {
        for (const cleanup of cleanups) cleanup();
      };
    }, "demos.wake");
  }
  const register = raw.registerSlideRenderer;
  if (register) ctx.effect(() => register((bytes) => openDeckSlides(bytes, "application/pdf")), "demos.slides");
  const initialUrlBot =
    typeof globalThis.location?.search === "string"
      ? new URLSearchParams(globalThis.location.search).get("bot")?.trim() || undefined
      : undefined;
  if (initialUrlBot) raw.setInitialBotHint?.(initialUrlBot);
  const registerLocalStore = raw.registerLocalStore;
  if (registerLocalStore) {
    ctx.effect(
      () =>
        registerLocalStore({
          read(key) {
            try {
              return localStorage.getItem(key);
            } catch {
              return null;
            }
          },
          write(key, value) {
            try {
              localStorage.setItem(key, value);
            } catch {}
          },
          remove(key) {
            try {
              localStorage.removeItem(key);
            } catch {}
          },
        }),
      "demos.local-store",
    );
  }
  const model: DemosModel = withSaid(raw, "demos");
  const registerTurnCache = raw.registerTurnCache;
  if (registerTurnCache) {
    ctx.effect(() => registerTurnCache(createTurnCache(() => model.sources.state.getSnapshot().me)), "demos.turn-cache");
  }
  const cmds = bindCommands(raw.commands, "demos");
  const panelCache = createPanelSwrCache(cmds, () => model.sources.state.getSnapshot(), workWake.subscribe);
  const attachmentUrls = createObjectUrlPool(ctx, "demos.attachments");
  ctx.effect(() => {
    const unbindUrls = bindAttachmentUrlPool(attachmentUrls);
    return () => {
      unbindUrls();
      clearStagedAttachments();
    };
  }, "demos.attachment-urls");
  ctx.effect(() => {
    const unbindSkills = bindMentionSkillLoader(panelCache.work);
    return () => {
      unbindSkills();
      clearInstalledMentionSkills();
    };
  }, "demos.mention-skills");
  const names = namesCell(ctx);
  const sidebarKey = (account: string) => `demos.sidebar.${hashCommandInput({ account })}`;
  const sidebar: NonNullable<DemosFace["sidebar"]> = {
    read(account) {
      try {
        const saved = JSON.parse(localStorage.getItem(sidebarKey(account)) ?? "null");
        if (
          typeof saved?.collapsed === "boolean" &&
          (saved.wide === undefined || (Number.isInteger(saved.wide) && saved.wide >= 216 && saved.wide <= 400))
        )
          return { collapsed: saved.collapsed, ...(saved.wide ? { wide: saved.wide } : {}) };
      } catch {}
      return { collapsed: false };
    },
    write(account, size) {
      try {
        if (!size) localStorage.removeItem(sidebarKey(account));
        else localStorage.setItem(sidebarKey(account), JSON.stringify(size));
      } catch {}
    },
  };
  const appleShortcuts = isApplePlatform();
  const previewEscapeHandlers = new Set<{ readonly frame: () => Window | null; readonly close: () => void }>();
  ctx.effect(() => {
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return () => {};
    const onMessage = (event: MessageEvent) => {
      if (!isPreviewEscapeMessage(event.data)) return;
      for (const entry of [...previewEscapeHandlers]) {
        const target = entry.frame();
        if (target !== null && event.source === target) {
          entry.close();
        }
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, "demos.preview-escape");
  const onPreviewEscape: NonNullable<DemosFace["onPreviewEscape"]> = (frame, close) => {
    const entry = { frame, close };
    previewEscapeHandlers.add(entry);
    return () => {
      previewEscapeHandlers.delete(entry);
    };
  };
  const face = (): DemosFace => ({
    sidebar,
    hooks: { names, demos: model.sources.state, calendar: model.sources.calendar, minute, materials, live: model.sources.live },
    onChatFind,
    onPreviewEscape,
    onDemosShortcuts: bindDemosShortcuts,
    checkForUpdates: checkForAppUpdates,
    appleShortcuts,
    search: cmds.search,
    onDraftReview,
    cards: raw.cards,
    readDeck: raw.readDeck,
    requests: { onWake: workWake.subscribe, serviceProgress: cmds.serviceProgress, unfollowService: cmds.unfollowService },
    work: panelCache.work,
    loadEarlier: raw.loadEarlier,
    prefetchBot: raw.prefetchBot,
    ...(raw.retrySubmission
      ? {
          retrySubmission: (requestId: string) => {
            const fn = raw.retrySubmission;
            return fn
              ? fn(requestId, uiLanguage())
              : cmds
                  .configure({ refresh: true })
                  .then(() => ({ ok: false as const, error: { code: "offline" as const, retryable: true, messageKey: "Unavailable" } }));
          },
        }
      : {}),
    ...(raw.dismissSubmission ? { dismissSubmission: raw.dismissSubmission } : {}),
    ...(raw.uploadAttachment
      ? {
          uploadAttachment: async (input) => {
            const fn = raw.uploadAttachment;
            if (!fn) {
              return {
                ok: false as const,
                error: { code: "offline" as const, retryable: true, messageKey: sentence("demos", "Unavailable") },
              };
            }
            const res = await fn(input);
            if (res.ok) return res;
            return {
              ok: false as const,
              error: {
                ...res.error,
                messageKey: sentence("demos", res.error.messageKey, res.error.messageValues),
              },
            };
          },
        }
      : {}),
    configure: cmds.configure,
    saveBot: cmds.saveBot,
    open: (job, output) => cmds.open({ job, ...(output !== undefined ? { output } : {}) }),
    dispatch: (input) => cmds.dispatch({ ...input, uiLang: uiLanguage() }),
    answer: cmds.answer,
    resume: cmds.resume,
    steer: (input) => cmds.steer({ ...input, uiLang: uiLanguage() }),
    restore: cmds.restore,
    branchCheckpoint: (input) => cmds.branchCheckpoint({ ...input, uiLang: uiLanguage() }),
    saveRoutine: cmds.saveRoutine,
    deleteRoutine: cmds.deleteRoutine,
    runRoutine: cmds.runRoutine,
    memories: cmds.memories,
    saveMemory: cmds.saveMemory,
    deleteMemory: cmds.deleteMemory,
    channels: panelCache.channels,
    guideChannel: cmds.guideChannel,
    confirmChannel: async (input) => {
      const res = await cmds.confirmChannel(input);
      panelCache.invalidateChannels();
      return res;
    },
    connectChannel: async (input) => {
      const res = await cmds.connectChannel(input);
      panelCache.invalidateChannels();
      return res;
    },
    toggleChannel: async (input) => {
      const res = await cmds.toggleChannel(input);
      panelCache.invalidateChannels();
      return res;
    },
    disconnectChannel: async (input) => {
      const res = await cmds.disconnectChannel(input);
      panelCache.invalidateChannels();
      return res;
    },
    runAction: cmds.runAction,
    adopt: cmds.adopt,
    previewGarden: cmds.previewGarden,
    saveGarden: cmds.saveGarden,
    gardenSeats: cmds.gardenSeats,
    deployGarden: cmds.deployGarden,
    gardenDraft: cmds.gardenDraft,
    archiveRecap: cmds.archiveRecap,
    stop: (job) => cmds.stop(job !== undefined ? { job } : {}),
    remove: (job) => cmds.remove({ job }),
  });
  ctx.slots.registerFactory(
    {
      name: "demos.chat",
      scope: "root",
      store,
      locale: "demos",
      children: { "demos.garden": { kind: "keyed", scope: "root" }, "demos.materials": { kind: "keyed", scope: "root" } },
      inject: face,
    },
    DemosPage,
  );
  ctx.slots.inject("desk.agent", () =>
    ctx.slots.register({ name: "desk.agent", key: "demos", store, inject: () => ({}) }, ({ renderFactorySlot, sub }) =>
      renderFactorySlot("demos.chat", { sub, home: true }),
    ),
  );
  ctx.slots.inject("main", () =>
    ctx.slots.register({ name: "main", key: "demos", store, inject: () => ({}) }, ({ renderFactorySlot, sub }) =>
      renderFactorySlot("demos.chat", { sub, home: false }),
    ),
  );
}
