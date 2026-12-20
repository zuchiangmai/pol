import { type ActionOutcome, type CardFeedback, interactionFormSchema, readInteraction, requiresSecretInput } from "@pol/app-kit";
import type { DemosCtx } from "./bus.ts";
import type { RunPluginActionInput, RunPluginActionResult } from "./commands.ts";
import { type CardBridge, type CardSnapshot, currentCardScope, type interactionQueue } from "./interaction-loop.ts";
import { isPlainRecord, previewDeliverable, resolveBotConnectedPlugins } from "./model.ts";
import { writeConflict } from "./operations.ts";

type Submit = (input: RunPluginActionInput, file?: Parameters<CardBridge["upload"]>[1]) => Promise<ActionOutcome<RunPluginActionResult>>;
function decode(text?: string): unknown {
  try {
    return text ? JSON.parse(text) : undefined;
  } catch {
    return undefined;
  }
}

export function deviceCards(
  queue: ReturnType<typeof interactionQueue>,
  snapshot: () => CardSnapshot,
  bus: DemosCtx["commandBus"],
  execute: Submit,
) {
  function pending(bot: string, job: string, apps: readonly string[]) {
    const scope = currentCardScope(snapshot());
    if (!scope || scope.bot !== bot || scope.job !== job) return;
    const batch = queue.peek(scope, apps);
    if (!batch.entries.length) return;
    return { context: JSON.stringify({ bot, job, entries: batch.entries }), ack: batch.ack };
  }
  async function submit(input: RunPluginActionInput, file?: Parameters<CardBridge["upload"]>[1]) {
    const scope = currentCardScope(snapshot());
    const { app, command, deliverableId: surface, actionId: action } = input;
    const job = input.job ?? scope?.job;
    if (surface && (!scope || scope.job !== job)) return writeConflict();
    const res = await execute(input, file);
    const live = currentCardScope(snapshot());
    if (!input.dryRun && surface && action && scope && scope.job === job && scope.owner === live?.owner && scope.city === live.city) {
      const args = decode(input.argsJson);
      if (res.ok && res.data.executed)
        queue.push(scope, { app, command, surface, action, phase: "succeeded", args, result: decode(res.data.resultJson) });
      else if (!res.ok)
        queue.push(scope, {
          app,
          command,
          surface,
          action,
          phase: res.error.code === "outcome_unknown" ? "uncertain" : "failed",
          reason: res.error.code,
          args,
        });
    }
    return res;
  }
  const cards: CardBridge = {
    change(input) {
      const snap = snapshot();
      const scope = currentCardScope(snap);
      if (!scope || scope.job !== input.job) return;
      const deliverable = snap.active?.deliverables.find((d) => d.id === input.surface);
      if (!deliverable) return;
      const view = previewDeliverable(deliverable);
      if (view.kind === "report" && input.phase === "selected" && input.choice) {
        queue.push(scope, { app: "report", command: "select", surface: input.surface, choice: input.choice, phase: input.phase });
      } else if (view.kind === "plugin_actions") {
        const act = view.actions.find((a) => a.id === input.action);
        if (!act) return;
        queue.push(scope, {
          app: act.app,
          command: act.command,
          action: act.id,
          surface: input.surface,
          phase: input.phase,
          args: input.args,
          ...(input.choice ? { choice: input.choice } : {}),
        });
      }
    },
    telegram(bot) {
      const scope = currentCardScope(snapshot());
      return (command, phase) => {
        const live = currentCardScope(snapshot());
        if (
          !scope ||
          scope.bot !== bot ||
          !live ||
          live.bot !== bot ||
          live.job !== scope.job ||
          live.owner !== scope.owner ||
          live.city !== scope.city
        )
          return;
        queue.push(scope, { app: "telegram", command, phase });
      };
    },
    upload: submit,
    async form(job, app, command, id) {
      if (!bus || !id || id.length > 600) return;
      const snap = snapshot();
      const scope = currentCardScope(snap);
      if (!scope || scope.job !== job || !resolveBotConnectedPlugins(snap.activeBot, snap.plugins, snap.disabledPlugins).includes(app))
        return;
      const desc = await bus.describeApp(app);
      const lookup = readInteraction(desc?.commands[command]?.args)?.lookup;
      if (!lookup || !desc || !Object.hasOwn(desc.commands, lookup.command) || requiresSecretInput(app, lookup.command))
        throw new Error("Lookup unavailable.");
      const read = desc.commands[lookup.command];
      if (
        read?.effect !== "read" ||
        read.confirm ||
        read.args?.fields?.[lookup.argument]?.type !== "string" ||
        read.args?.req?.some((k) => k !== lookup.argument)
      )
        throw new Error("Lookup unavailable.");
      const current = () => {
        const now = snapshot();
        const here = currentCardScope(now);
        return (
          here?.job === job &&
          here.city === scope.city &&
          here.owner === scope.owner &&
          here.bot === scope.bot &&
          resolveBotConnectedPlugins(now.activeBot, now.plugins, now.disabledPlugins).includes(app)
        );
      };
      if (!current()) throw new Error("Conversation changed.");
      const res = await bus.invoke(app, lookup.command, { [lookup.argument]: id });
      if (!current() || !res.ok || !isPlainRecord(res.data)) throw new Error("Check the selection.");
      const field = (path?: string): unknown => {
        if (!path) return;
        let value: unknown = res.data;
        for (const key of path.split(".")) {
          if (!isPlainRecord(value) || !Object.hasOwn(value, key)) return;
          value = value[key];
        }
        return value;
      };
      const label = field(lookup.name);
      if (typeof label !== "string" || !label.trim()) throw new Error("Check the selection.");
      const def = field(lookup.form);
      if (def !== undefined && !interactionFormSchema.is(def)) throw new Error("Form unavailable.");
      const detail = field(lookup.detail);
      return {
        name: label.slice(0, 256),
        detail: typeof detail === "string" ? detail.slice(0, 256) : "",
        ...(def ? { definition: def } : {}),
      };
    },
  };
  function watch(job: string, emit: (e: CardFeedback) => void) {
    const scope = currentCardScope(snapshot());
    return scope?.job === job ? queue.listen(scope, emit) : () => {};
  }
  return { cards, pending, submit, watch };
}
