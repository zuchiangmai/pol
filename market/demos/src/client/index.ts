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
    configure: (input) => cmds.configure(input),
    saveBot: (input) => cmds.saveBot(input),
    grantCityPass: (input) => cmds.grantPass(input),
    revokeCityPass: (bot) => cmds.revokePass({ bot }),
    open: (job, output) => cmds.open({ job, ...(output !== undefined ? { output } : {}) }),
    dispatch: (input) => cmds.dispatch({ ...input, uiLang: uiLanguage() }),
    answer: (input) => cmds.answer(input),
    resume: (input) => cmds.resume(input),
    steer: (input) => cmds.steer({ ...input, uiLang: uiLanguage() }),
    restore: (input) => cmds.restore(input),
    branchCheckpoint: (input) => cmds.branchCheckpoint({ ...input, uiLang: uiLanguage() }),
    saveMemory: (input) => cmds.saveMemory(input),
    deleteMemory: (input) => cmds.deleteMemory(input),
    saveRoutine: (input) => cmds.saveRoutine(input),
    deleteRoutine: (input) => cmds.deleteRoutine(input),
    runRoutine: (input) => cmds.runRoutine(input),
    handoffBot: (input) => cmds.handoffBot({ ...input, uiLang: uiLanguage() }),
    runAction: (input) => cmds.runAction(input),
    adopt: (input) => cmds.adopt(input),
    stop: (job) => cmds.stop(job !== undefined ? { job } : {}),
    remove: (job) => cmds.remove({ job }),
  });
  const store = demosUiStore();
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "demos", locale: "demos", store, inject: face }, DemosPage));
}
