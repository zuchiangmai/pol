import { cell, isSource, type Source } from "@pol/app-kit/source";
import { lang } from "@pol/locale/words";
import { bindCommands, withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { DemosModel } from "../model.ts";
import { onChatFind } from "./find-shortcut.ts";
import { type DemosFace, DemosPage } from "./page.tsx";
import { onDraftReview } from "./review-events.ts";
import type { EventMaterials } from "./shared.ts";
import { demosUiStore } from "./store.ts";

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
  const model: DemosModel = withSaid(raw, "demos");
  const cmds = bindCommands(raw.commands, "demos");
  const face = (): DemosFace => ({
    hooks: {
      demos: model.sources.state,
      calendar: model.sources.calendar,
      cityDesk: model.sources.cityDesk,
      personal: model.sources.personal,
      minute,
      materials,
    },
    onChatFind,
    onDraftReview,
    groupChat: raw.groupChat,
    learning: raw.learning,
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
    saveMemory: cmds.saveMemory,
    deleteMemory: cmds.deleteMemory,
    handoffBot: (input) => cmds.handoffBot({ ...input, uiLang: uiLanguage() }),
    runAction: cmds.runAction,
    adopt: cmds.adopt,
    previewGarden: cmds.previewGarden,
    saveGarden: cmds.saveGarden,
    gardenDraft: cmds.gardenDraft,
    archiveRecap: cmds.archiveRecap,
    cityItems: cmds.cityItems,
    cityItem: cmds.cityItem,
    cityJob: cmds.cityJob,
    cityRevise: cmds.cityRevise,
    cityConfirm: cmds.cityConfirm,
    personalMemory: cmds.personalMemory,
    personalRemember: cmds.personalRemember,
    personalForget: cmds.personalForget,
    personalResolve: cmds.personalResolve,
    personalRecall: cmds.personalRecall,
    personalTurn: cmds.personalTurn,
    personalAsk: cmds.personalAsk,
    personalJob: cmds.personalJob,
    personalConfirm: cmds.personalConfirm,
    personalReminders: cmds.personalReminders,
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
