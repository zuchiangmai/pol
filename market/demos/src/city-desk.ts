import { type ActionOutcome, cell } from "@pol/app-kit";
import type { Source } from "@pol/contract";
import type { WorkItemKind, WorkItemState } from "@pol/contract/svc/agent";
import { type DemosCtx, errorMessage } from "./bus.ts";

export type CityDeskAction = "do" | "later" | "dismiss";

export interface CityItem {
  readonly id: string;
  readonly kind: WorkItemKind;
  readonly title: string;
  readonly about: Readonly<Record<string, unknown>>;
  readonly state: WorkItemState;
  readonly assignee?: string;
  readonly job?: string;
  readonly outputs: readonly Readonly<Record<string, unknown>>[];
  readonly remindAt?: number;
  readonly version: number;
  readonly updatedAt: number;
}

export interface CityJobView {
  readonly job: string;
  readonly state: string;
  readonly itemId?: string;
  readonly owner?: string;
  readonly text?: string;
  readonly error?: string;
  readonly pending?: { readonly callId: string; readonly tool: string; readonly input: string };
}

export interface CityDeskState {
  readonly syncedAt?: number;
  readonly busy: boolean;
  readonly items: readonly CityItem[];
  readonly top?: CityItem;
  readonly view?: CityJobView;
  readonly error?: string;
}

const REMIND_LATER_MS = 4 * 3_600_000;

type ActResult = { readonly item?: CityItem; readonly job?: string; readonly state: string };

const KIND_RANK: Readonly<Record<WorkItemKind, number>> = {
  pending_review: 0,
  event_preflight: 1,
  event_recap: 2,
  scheduled_notice: 3,
};

const ASKS: Readonly<Record<WorkItemKind, string>> = {
  event_recap:
    "Draft a recap article for this event from its recordings, slides and photos, then propose publishing it to the city archive so a coordinator can review it.",
  event_preflight: "Check what this event still needs before it starts and draft the fixes for a coordinator to review.",
  pending_review: "Pick up this unfinished city work and prepare it for a coordinator to review.",
  scheduled_notice: "Look into this reminder and draft what the city should do, for a coordinator to review.",
};

function parsed<T>(text: unknown, fallback: T): T {
  if (typeof text !== "string" || !text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

function cityItem(raw: Readonly<Record<string, unknown>>): CityItem {
  const about = parsed<Record<string, unknown>>(raw.about, {});
  const outputs = parsed<unknown>(raw.outputs, []);
  return {
    id: String(raw.id),
    kind: raw.kind as WorkItemKind,
    title: String(raw.title ?? ""),
    about: about && typeof about === "object" ? about : {},
    state: raw.state as WorkItemState,
    ...(typeof raw.assignee === "string" ? { assignee: raw.assignee } : {}),
    ...(typeof raw.job === "string" ? { job: raw.job } : {}),
    outputs: Array.isArray(outputs) ? (outputs as Record<string, unknown>[]) : [],
    ...(typeof raw.remindAt === "number" ? { remindAt: raw.remindAt } : {}),
    version: Number(raw.version),
    updatedAt: Number(raw.updatedAt ?? 0),
  };
}

export function topCityItem(items: readonly CityItem[], now: number): CityItem | undefined {
  const due = items.filter(
    (item) => item.state === "new" || item.state === "review" || (item.state === "snoozed" && (item.remindAt ?? 0) <= now),
  );
  return [...due].sort(
    (a, b) =>
      Number(b.state === "review") - Number(a.state === "review") ||
      (KIND_RANK[a.kind] ?? 9) - (KIND_RANK[b.kind] ?? 9) ||
      b.updatedAt - a.updatedAt,
  )[0];
}

function failed(err: unknown): ActionOutcome<never> {
  const word = err && typeof err === "object" && "word" in err ? String((err as { word: unknown }).word) : "";
  if (word === "conflict") {
    return { ok: false, error: { code: "conflict", retryable: false, messageKey: "Another coordinator changed this item first." } };
  }
  if (word === "denied" || word === "forbidden") {
    return { ok: false, error: { code: "forbidden", retryable: false, messageKey: "Only coordinators can work on city items." } };
  }
  return { ok: false, error: { code: "external_failed", retryable: true, messageKey: errorMessage(err) } };
}

const offline: ActionOutcome<never> = {
  ok: false,
  error: { code: "unavailable", retryable: true, messageKey: "Connect to the city assistant and try again." },
};

export interface CityDesk {
  readonly state: Source<CityDeskState>;
  refresh(): Promise<ActionOutcome<{ readonly items: readonly CityItem[]; readonly top?: CityItem }>>;
  act(input: { readonly id: string; readonly action: CityDeskAction; readonly version: number }): Promise<ActionOutcome<ActResult>>;
  open(job: string): Promise<ActionOutcome<CityJobView>>;
  revise(input: { readonly job: string; readonly text: string }): Promise<ActionOutcome<CityJobView>>;
  confirm(input: {
    readonly job: string;
    readonly callId: string;
    readonly allow: boolean;
    readonly input?: string;
  }): Promise<ActionOutcome<CityJobView>>;
}

export function cityDesk(ctx: Pick<DemosCtx, "svc.agent" | "clock">): CityDesk {
  const state = cell<CityDeskState>({ busy: false, items: [] });
  const patch = (next: Partial<CityDeskState>, clear: readonly ("error" | "view" | "top")[] = []) => {
    const merged: { -readonly [K in keyof CityDeskState]: CityDeskState[K] } = { ...state.getSnapshot(), ...next };
    for (const key of clear) delete merged[key];
    state.set(merged);
  };

  const busy = async <T>(work: () => Promise<ActionOutcome<T>>): Promise<ActionOutcome<T>> => {
    patch({ busy: true });
    try {
      const out = await work();
      if (out.ok) patch({ busy: false }, ["error"]);
      else patch({ busy: false, error: out.error.messageKey ?? out.error.code });
      return out;
    } catch (err) {
      const out = failed(err);
      patch({ busy: false, ...(!out.ok ? { error: out.error.messageKey ?? out.error.code } : {}) });
      return out;
    }
  };

  const refresh: CityDesk["refresh"] = async () => {
    const agent = ctx["svc.agent"];
    if (!agent) return offline;
    try {
      const res = await agent.call("item-list", { scope: "city", limit: 100 });
      const items = res.items.map((raw) => cityItem(raw as Record<string, unknown>));
      const top = topCityItem(items, ctx.clock.now());
      patch({ syncedAt: ctx.clock.now(), items, ...(top ? { top } : {}) }, top ? [] : ["top"]);
      return { ok: true, data: { items, ...(top ? { top } : {}) } };
    } catch (err) {
      return failed(err);
    }
  };

  const view = async (job: string): Promise<ActionOutcome<CityJobView>> => {
    const agent = ctx["svc.agent"];
    if (!agent) return offline;
    const res = await agent.call("get", { job });
    const shown: CityJobView = {
      job: res.job,
      state: res.state,
      ...(res.itemId !== undefined ? { itemId: res.itemId } : {}),
      ...(res.owner !== undefined ? { owner: res.owner } : {}),
      ...(res.text !== undefined ? { text: res.text } : {}),
      ...(res.error !== undefined ? { error: res.error } : {}),
      ...(res.pending ? { pending: { callId: res.pending.callId, tool: res.pending.tool, input: res.pending.input } } : {}),
    };
    patch({ view: shown });
    return { ok: true, data: shown };
  };

  const settle = async <T>(out: ActionOutcome<T>): Promise<ActionOutcome<T>> => {
    await refresh();
    return out;
  };

  const act: CityDesk["act"] = (input) =>
    busy<ActResult>(async () => {
      const agent = ctx["svc.agent"];
      if (!agent) return offline;
      const item = state.getSnapshot().items.find((row) => row.id === input.id);
      try {
        if (input.action === "later" || input.action === "dismiss") {
          const res = await agent.call("item-action", {
            id: input.id,
            action: input.action === "later" ? "snooze" : "dismiss",
            expectedVersion: input.version,
            ...(input.action === "later" ? { remindAt: ctx.clock.now() + REMIND_LATER_MS } : {}),
          });
          const acted = cityItem(res.item as Record<string, unknown>);
          return settle({ ok: true, data: { item: acted, state: acted.state } });
        }
        if (item?.job && (item.state === "review" || item.state === "doing")) {
          const opened = await view(item.job);
          return settle(opened.ok ? { ok: true, data: { item, job: item.job, state: opened.data.state } } : opened);
        }
        const waiting = typeof item?.about.job === "string" ? item.about.job : undefined;
        if (item?.kind === "pending_review" && waiting) {
          const res = await agent.call("item-action", { id: input.id, action: "claim", expectedVersion: input.version });
          const claimed = cityItem(res.item as Record<string, unknown>);
          const opened = await view(waiting);
          return settle(opened.ok ? { ok: true, data: { item: claimed, job: waiting, state: opened.data.state } } : opened);
        }
        const started = await agent.call("start", {
          scope: "city",
          itemId: input.id,
          ask: ASKS[item?.kind ?? "scheduled_notice"],
        });
        await view(started.job);
        return settle({ ok: true, data: { job: started.job, state: started.state } });
      } catch (err) {
        return settle(failed(err));
      }
    });

  const open: CityDesk["open"] = (job) =>
    busy(async () => {
      try {
        return await view(job);
      } catch (err) {
        return failed(err);
      }
    });

  const revise: CityDesk["revise"] = (input) =>
    busy(async () => {
      const agent = ctx["svc.agent"];
      if (!agent) return offline;
      try {
        const current = await agent.call("get", { job: input.job });
        const active = ["queued", "running", "waiting_approval"].includes(current.state);
        await agent.call("say", { job: input.job, text: input.text, mode: active ? "steer" : "followup" });
        if (current.pending) await agent.call("approve", { job: input.job, callId: current.pending.callId, allow: false });
        return settle(await view(input.job));
      } catch (err) {
        return failed(err);
      }
    });

  const confirm: CityDesk["confirm"] = (input) =>
    busy(async () => {
      const agent = ctx["svc.agent"];
      if (!agent) return offline;
      try {
        await agent.call("approve", {
          job: input.job,
          callId: input.callId,
          allow: input.allow,
          ...(input.input !== undefined ? { input: input.input } : {}),
        });
        return settle(await view(input.job));
      } catch (err) {
        return settle(failed(err));
      }
    });

  return { state, refresh, act, open, revise, confirm };
}
