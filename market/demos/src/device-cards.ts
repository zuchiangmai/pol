import {
  type ActionOutcome,
  type CardFeedback,
  type CommandInteraction,
  interactionFormSchema,
  readInteraction,
  requiresSecretInput,
  s,
  venueOptionsArgs,
  venueOptionsResult,
} from "@pol/app-kit";
import type { DemosCtx } from "./bus.ts";
import type { RunPluginActionInput, RunPluginActionResult } from "./commands.ts";
import {
  type CardBridge,
  type CardSnapshot,
  currentCardScope,
  type interactionQueue,
  type PlaceSource,
  type SignupPreview,
  type VenueList,
} from "./interaction-loop.ts";
import { eventReceiptCode, isPlainRecord, previewDeliverable, resolveBotConnectedPlugins } from "./model.ts";
import { writeConflict } from "./operations.ts";

const suggestions = s.object({ items: s.array(s.object({ label: s.text(512), place: s.text(256) }), 5) });
const eventEditView = s.object({
  access: s.object({ canView: s.boolean(), canEdit: s.boolean() }),
  event: s.object({ approve: s.boolean(), scope: s.oneOf("public", "polis", "link"), checkin: s.oneOf("off", "self", "host") }),
  capabilities: s.array(s.string()),
});

function eventSettings(view: unknown, command: "update" | "saveRules", plan: unknown, cap: unknown) {
  if (!eventEditView.is(view) || !view.access.canView || !view.access.canEdit) throw new Error("Check the selection.");
  const { approve, scope, checkin } = view.event;
  return {
    approve,
    checkin,
    ...(s.int().is(plan) && plan > 0 ? { plan } : {}),
    ...(command === "update" ? { scope, ...(s.int().is(cap) && cap > 0 ? { cap } : {}) } : { live: view.capabilities.includes("live") }),
  };
}

const signupView = s.object({
  phase: s.oneOf("before", "day", "after", "cancelled"),
  access: s.object({ canView: s.boolean() }),
  event: s.object({ going: s.int(), approve: s.boolean(), scope: s.optional(s.oneOf("public", "polis", "link")) }),
  mySignup: s.optional(s.oneOf("pending", "going", "rejected")),
  myCheckedIn: s.optional(s.boolean()),
});

function signupPreview(view: unknown, cap: unknown): SignupPreview {
  if (!signupView.is(view) || !view.access.canView || view.event.going < 0 || (cap !== null && (!s.int().is(cap) || cap < 1)))
    throw new Error("Check the selection.");
  const { phase, event, mySignup, myCheckedIn } = view;
  const remaining = cap === null ? undefined : Math.max(0, cap - event.going);
  let state: SignupPreview["state"] = "open";
  if (phase === "cancelled") state = "cancelled";
  else if (phase === "after") state = "ended";
  else if (myCheckedIn || mySignup === "going") state = "going";
  else if (mySignup === "pending") state = "pending";
  else if (remaining === 0 && !event.approve) state = "full";
  return {
    state,
    ...(event.scope ? { scope: event.scope } : {}),
    approval: event.approve || mySignup === "rejected",
    ...(remaining !== undefined ? { remaining } : {}),
  };
}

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
      if (res.ok && res.data.executed) {
        const { resultJson, receiptKey } = res.data;
        const result = decode(resultJson);
        const replay = receiptKey && isPlainRecord(result) && result.receiptKey === receiptKey && Object.keys(result).length === 1;
        if (!replay) queue.push(scope, { app, command, surface, action, phase: "succeeded", args, result });
      } else if (!res.ok)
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
  function access(job: string, app: string) {
    const snap = snapshot();
    const scope = currentCardScope(snap);
    if (!scope || scope.job !== job || !resolveBotConnectedPlugins(snap.activeBot, snap.plugins, snap.disabledPlugins).includes(app))
      return;
    return () => {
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
  }
  async function placeRead({ job, app, command, field }: PlaceSource, kind: "source" | "search", args: Record<string, unknown>) {
    const current = access(job, app);
    if (!current || !bus) throw new Error("Conversation changed.");
    const desc = await bus.describeApp(app);
    const declared = desc && Object.hasOwn(desc.commands, command) && readInteraction(desc.commands[command]?.args);
    const hint = declared && Object.hasOwn(declared.fields, field) && declared.fields[field];
    const name = hint && hint.control === "place" && hint[kind];
    if (!desc || !name || !Object.hasOwn(desc.commands, name) || requiresSecretInput(app, name)) throw new Error("Lookup unavailable.");
    const read = desc.commands[name];
    if (
      read?.effect !== "read" ||
      read.confirm ||
      read.args.req?.some((k) => !Object.hasOwn(args, k)) ||
      Object.entries(args).some(([key, val]) => read.args.fields?.[key]?.type !== (typeof val === "number" ? "integer" : "string"))
    )
      throw new Error("Lookup unavailable.");
    if (!current()) throw new Error("Conversation changed.");
    const res = await bus.invoke(app, name, args);
    if (!current() || !res.ok) throw new Error("Check the selection.");
    return res.data;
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
    async venues(source, input) {
      if (!venueOptionsArgs.is(input)) throw new Error("Check the selection.");
      const args = Object.fromEntries(
        Object.entries(input).filter(([k, v]) => v !== undefined && Object.hasOwn(venueOptionsArgs.shape ?? {}, k)),
      );
      const current = access(source.job, source.app);
      const all = new Map<string, VenueList[number]>();
      const cursors = new Set<string>();
      while (current?.()) {
        const result = await placeRead(source, "source", { ...args });
        if (!current() || !venueOptionsResult.is(result)) throw new Error("Lookup unavailable.");
        for (const { id, name, detail, capacity, state } of result.items) {
          if (all.has(id)) throw new Error("Lookup unavailable.");
          all.set(id, { id, name, ...(detail ? { detail } : {}), ...(capacity ? { capacity } : {}), ...(state ? { state } : {}) });
        }
        const cursor = result.nextCursor;
        if (!cursor) return [...all.values()];
        if (!result.items.length || cursors.has(cursor) || cursors.size >= 99) throw new Error("Lookup unavailable.");
        cursors.add(cursor);
        args.cursor = cursor;
      }
      throw new Error("Conversation changed.");
    },
    async addresses(source, query, lang) {
      if (!s.text(100).is(query) || query.trim().length < 2 || !s.text(16).is(lang)) throw new Error("Check the selection.");
      const result = await placeRead(source, "search", { query, lang, limit: 5 });
      if (!suggestions.is(result)) throw new Error("Lookup unavailable.");
      return result.items.map(({ label, place }) => ({ label, place }));
    },
    async form(job, app, command, id) {
      if (!bus || !id || id.length > 600) return;
      const current = access(job, app);
      if (!current) return;
      const desc = await bus.describeApp(app);
      const created = app === "events" && command === "create" && desc?.commands.create?.effect === "write" && eventReceiptCode(id);
      const lookup: CommandInteraction["lookup"] = created
        ? {
            field: "event",
            command: "show",
            argument: "event",
            name: "view.event.title",
            detail: "view.event.place",
            start: "view.event.start",
            end: "view.event.end",
          }
        : readInteraction(desc?.commands[command]?.args)?.lookup;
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
      if (created && (field("view.access.canView") !== true || field("code") !== created)) throw new Error("Check the selection.");
      if (typeof label !== "string" || !label.trim()) throw new Error("Check the selection.");
      const def = field(lookup.form);
      if (def !== undefined && !interactionFormSchema.is(def)) throw new Error("Form unavailable.");
      const detail = field(lookup.detail);
      const start = field(lookup.start);
      const end = field(lookup.end);
      const reference = field(lookup.id);
      const slug = field("slug");
      const eventView = app === "events" && lookup.command === "show";
      const zone = eventView && field("view.event.tz");
      return {
        name: label.slice(0, 256),
        ...(created ? { eventSlug: created } : {}),
        ...(s.text(64).is(zone) ? { tz: zone } : {}),
        ...(eventView && field("view.event.allDay") === true ? { allDay: true } : {}),
        ...(typeof reference === "string" && reference.trim() && reference.length <= 200 ? { id: reference } : {}),
        ...(typeof start === "number" && Number.isSafeInteger(start) ? { start } : {}),
        ...(typeof end === "number" && Number.isSafeInteger(end) ? { end } : {}),
        detail: typeof detail === "string" ? detail.slice(0, 256) : "",
        ...(def ? { definition: def } : {}),
        ...(app === "events" && (command === "update" || command === "saveRules") && lookup.command === "show"
          ? { eventSettings: eventSettings(field("view"), command, field("view.event.plan"), field("view.event.cap")) }
          : {}),
        ...(app === "events" && command === "join" && lookup.command === "show"
          ? {
              signup: signupPreview(field("view"), field("view.event.cap")),
              ...(typeof slug === "string" && /^[\p{L}\p{N}_-]{1,256}$/u.test(slug) ? { eventSlug: slug } : {}),
            }
          : {}),
      };
    },
  };
  function watch(job: string, emit: (e: CardFeedback) => void) {
    const scope = currentCardScope(snapshot());
    return scope?.job === job ? queue.listen(scope, emit) : () => {};
  }
  return { cards, pending, submit, watch };
}
