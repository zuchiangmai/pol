import { lang } from "@pol/locale/words";
import { bindCommands, withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { DemosModel } from "../model.ts";
import { type DemosFace, DemosPage } from "./page.tsx";
import { demosUiStore } from "./store.ts";

export const inject = ["slots", "model.demos"];

function uiLanguage(): string {
  const { language, script } = new Intl.Locale(lang());
  return script ? `${language}-${script}` : language;
}

export function apply(ctx: Context): void {
  const raw = ctx["model.demos"];
  const model: DemosModel = withSaid(raw, "demos");
  const cmds = bindCommands(raw.commands, "demos");
  const face = (): DemosFace => ({
    hooks: { demos: model.sources.state },
    configure: cmds.configure,
    saveBot: cmds.saveBot,
    grantCityPass: cmds.grantPass,
    revokeCityPass: (bot) => cmds.revokePass({ bot }),
    open: (job, output) => cmds.open({ job, ...(output !== undefined ? { output } : {}) }),
    dispatch: (input) => cmds.dispatch({ ...input, uiLang: uiLanguage() }),
    answer: cmds.answer,
    resume: cmds.resume,
    steer: (input) => cmds.steer({ ...input, uiLang: uiLanguage() }),
    restore: cmds.restore,
    branchCheckpoint: (input) => cmds.branchCheckpoint({ ...input, uiLang: uiLanguage() }),
    saveMemory: cmds.saveMemory,
    deleteMemory: cmds.deleteMemory,
    saveRoutine: cmds.saveRoutine,
    deleteRoutine: cmds.deleteRoutine,
    runRoutine: cmds.runRoutine,
    handoffBot: (input) => cmds.handoffBot({ ...input, uiLang: uiLanguage() }),
    runAction: cmds.runAction,
    adopt: cmds.adopt,
    stop: (job) => cmds.stop(job !== undefined ? { job } : {}),
    remove: (job) => cmds.remove({ job }),
  });
  const store = demosUiStore();
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "demos", locale: "demos", store, inject: face }, DemosPage));
}
