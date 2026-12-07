import { type AppContext, cell } from "@pol/app-kit";
import type { ValueMap } from "@pol/zu";
import { agentCommands } from "./commands.ts";
import type { AgentActiveJob, AgentEventItem, AgentJobItem, AgentMode, AgentModel, AgentPending, AgentSnapshot } from "./model.ts";

export type Ctx = AppContext<"clock" | "data" | "random", "svc.agent" | "svc.ai">;

const HISTORY = "agent/history";
const MAX_HISTORY = 30;
const POLL_MS = 400;

function hexId(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function parseJobRecord(key: string, value: ValueMap): AgentJobItem | undefined {
  const ask = typeof value.ask === "string" ? value.ask : "";
  if (!ask) return undefined;
  return {
    job: typeof value.job === "string" ? value.job : key,
    state: typeof value.state === "string" ? value.state : "done",
    ask,
    steps: Number(value.steps ?? 0),
    tokens: Number(value.tokens ?? 0),
    ...(typeof value.model === "string" && value.model ? { model: value.model } : {}),
    createdAt: Number(value.createdAt ?? 0),
    updatedAt: Number(value.updatedAt ?? 0),
  };
}

function mergeJobs(local: readonly AgentJobItem[], remote: readonly AgentJobItem[]): AgentJobItem[] {
  const byId = new Map<string, AgentJobItem>();
  for (const item of local) byId.set(item.job, item);
  for (const item of remote) byId.set(item.job, item);
  return [...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt).slice(0, MAX_HISTORY);
}

export function assistantOf(ctx: Ctx): AgentModel {
  const modeOf = (): AgentMode => (ctx["svc.agent"] !== undefined ? "agent" : ctx["svc.ai"] !== undefined ? "ai" : "none");

  const state = cell<AgentSnapshot>({
    mode: modeOf(),
    busy: false,
    jobs: [],
  });

  let disposed = false;
  let pollGen = 0;

  const set = (patch: Partial<AgentSnapshot> & { readonly clearError?: boolean; readonly clearActive?: boolean }): void => {
    const cur = state.getSnapshot();
    const nextError = patch.clearError ? undefined : patch.error !== undefined ? patch.error : cur.error;
    const nextActive = patch.clearActive ? undefined : patch.active !== undefined ? patch.active : cur.active;
    state.set({
      mode: patch.mode ?? modeOf(),
      busy: patch.busy ?? cur.busy,
      jobs: patch.jobs ?? cur.jobs,
      ...(nextError !== undefined ? { error: nextError } : {}),
      ...(nextActive !== undefined ? { active: nextActive } : {}),
    });
  };

  const keepJobSummary = async (item: AgentJobItem): Promise<void> => {
    const body: ValueMap = {
      job: item.job,
      state: item.state,
      ask: item.ask,
      steps: item.steps,
      tokens: item.tokens,
      ...(item.model !== undefined ? { model: item.model } : {}),
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    };
    await ctx.data.write(HISTORY, item.job, body).catch(() => {});
  };

  const loadLocal = async (): Promise<void> => {
    const rows = await ctx.data.read(HISTORY).catch(() => []);
    const parsed: AgentJobItem[] = [];
    for (const row of rows) {
      const item = parseJobRecord(row.key, row.value);
      if (item) parsed.push(item);
    }
    if (disposed) return;
    set({ jobs: mergeJobs(parsed, state.getSnapshot().jobs) });
  };

  const applyGetSnapshot = async (
    jobId: string,
    snap: {
      readonly state: string;
      readonly steps: number | bigint;
      readonly tokens: number | bigint;
      readonly model?: string;
      readonly text?: string;
      readonly error?: string;
      readonly pending?: AgentPending;
      readonly events: readonly {
        readonly seq: number | bigint;
        readonly kind: string;
        readonly at: number | bigint;
        readonly data: string;
      }[];
    },
    append: boolean,
  ): Promise<AgentActiveJob> => {
    const prev = state.getSnapshot().active;
    const incoming: AgentEventItem[] = snap.events.map((ev) => ({
      seq: Number(ev.seq),
      kind: ev.kind,
      at: Number(ev.at),
      data: ev.data,
    }));
    const existing = append && prev?.job === jobId ? prev.events : [];
    const seen = new Set(existing.map((e) => e.seq));
    const events = [...existing, ...incoming.filter((e) => !seen.has(e.seq))].sort((a, b) => a.seq - b.seq);
    const active: AgentActiveJob = {
      job: jobId,
      state: snap.state,
      steps: Number(snap.steps),
      tokens: Number(snap.tokens),
      ...(snap.model !== undefined ? { model: snap.model } : {}),
      ...(snap.text !== undefined ? { text: snap.text } : {}),
      ...(snap.error !== undefined ? { error: snap.error } : {}),
      ...(snap.pending !== undefined ? { pending: snap.pending } : {}),
      events,
    };
    const existingItem = state.getSnapshot().jobs.find((j) => j.job === jobId);
    const updatedItem: AgentJobItem = {
      job: jobId,
      state: active.state,
      ask: existingItem?.ask ?? "",
      steps: active.steps,
      tokens: active.tokens,
      ...(active.model !== undefined ? { model: active.model } : {}),
      createdAt: existingItem?.createdAt ?? ctx.clock.now(),
      updatedAt: ctx.clock.now(),
    };
    const jobs = existingItem ? mergeJobs(state.getSnapshot().jobs, [updatedItem]) : state.getSnapshot().jobs;
    set({ active, jobs, clearError: true });
    if (existingItem) void keepJobSummary(updatedItem);
    return active;
  };

  const watch = async (jobId: string, startCursor: number): Promise<void> => {
    const gen = ++pollGen;
    let cursor = startCursor;
    while (!disposed && gen === pollGen) {
      const agent = ctx["svc.agent"];
      if (!agent) return;
      try {
        const snap = await agent.call("get", { job: jobId, after: cursor });
        if (disposed || gen !== pollGen) return;
        const active = await applyGetSnapshot(jobId, snap, true);
        const lastSeq = active.events.at(-1)?.seq ?? cursor;
        if (lastSeq > cursor) cursor = lastSeq;
        if (active.state !== "queued" && active.state !== "running") return;
      } catch (err) {
        if (disposed || gen !== pollGen) return;
        set({ error: errorMessage(err) });
        return;
      }
      if (ctx.clock.pause) await ctx.clock.pause(POLL_MS);
      else return;
    }
  };

  const refresh = async (): Promise<void> => {
    set({ mode: modeOf() });
    const agent = ctx["svc.agent"];
    if (!agent) return;
    try {
      const res = await agent.call("list", { limit: MAX_HISTORY });
      if (disposed) return;
      const remote: AgentJobItem[] = res.jobs.map((j) => ({
        job: j.job,
        state: j.state,
        ask: j.ask,
        steps: Number(j.steps),
        tokens: Number(j.tokens),
        ...(j.model !== undefined ? { model: j.model } : {}),
        createdAt: Number(j.createdAt),
        updatedAt: Number(j.updatedAt),
      }));
      set({ jobs: mergeJobs(state.getSnapshot().jobs, remote), clearError: true });
      for (const item of remote.slice(0, 10)) void keepJobSummary(item);
    } catch (err) {
      if (!disposed) set({ error: errorMessage(err) });
    }
  };

  const open = async (jobId: string): Promise<void> => {
    pollGen++;
    const agent = ctx["svc.agent"];
    if (!agent) {
      const item = state.getSnapshot().jobs.find((j) => j.job === jobId);
      if (item) {
        set({
          active: {
            job: item.job,
            state: item.state,
            steps: item.steps,
            tokens: item.tokens,
            ...(item.model !== undefined ? { model: item.model } : {}),
            events: [{ seq: 1, kind: "user", at: item.createdAt, data: JSON.stringify({ text: item.ask }) }],
          },
        });
      }
      return;
    }
    set({ busy: true, clearError: true });
    try {
      const snap = await agent.call("get", { job: jobId, after: 0 });
      if (disposed) return;
      const active = await applyGetSnapshot(jobId, snap, false);
      const lastSeq = active.events.at(-1)?.seq ?? 0;
      if (active.state === "queued" || active.state === "running") {
        void watch(jobId, lastSeq);
      }
    } catch (err) {
      if (!disposed) set({ error: errorMessage(err) });
    } finally {
      if (!disposed) set({ busy: false });
    }
  };

  const start = async (rawAsk: string, options?: { readonly sandbox?: boolean }): Promise<string | undefined> => {
    const ask = rawAsk.trim();
    if (!ask) return undefined;
    const agent = ctx["svc.agent"];
    if (agent) {
      set({ busy: true, clearError: true });
      try {
        const clientId = `ui_${hexId(ctx.random.bytes(6))}`;
        const started = await agent.call("start", {
          id: clientId,
          ask,
          ...(options?.sandbox === true ? { sandbox: true } : {}),
        });
        if (disposed) return undefined;
        const now = ctx.clock.now();
        const item: AgentJobItem = {
          job: started.job,
          state: started.state,
          ask,
          steps: 0,
          tokens: 0,
          createdAt: now,
          updatedAt: now,
        };
        set({
          jobs: mergeJobs(state.getSnapshot().jobs, [item]),
          active: {
            job: started.job,
            state: started.state,
            steps: 0,
            tokens: 0,
            events: [{ seq: 1, kind: "user", at: now, data: JSON.stringify({ text: ask }) }],
          },
        });
        void keepJobSummary(item);
        void watch(started.job, 0);
        return started.job;
      } catch (err) {
        if (!disposed) set({ error: errorMessage(err) });
        return undefined;
      } finally {
        if (!disposed) set({ busy: false });
      }
    }

    const ai = ctx["svc.ai"];
    if (!ai) {
      set({ error: "No cloud agent or AI service is available in this city." });
      return undefined;
    }

    set({ busy: true, clearError: true });
    try {
      const now = ctx.clock.now();
      const localId = `ai_${hexId(ctx.random.bytes(6))}`;
      const res = await ai.call("chat", { messages: [{ role: "user", content: ask }] });
      if (disposed) return undefined;
      const doneAt = ctx.clock.now();
      const item: AgentJobItem = {
        job: localId,
        state: "done",
        ask,
        steps: 1,
        tokens: Number(res.tokens),
        model: res.model,
        createdAt: now,
        updatedAt: doneAt,
      };
      set({
        jobs: mergeJobs(state.getSnapshot().jobs, [item]),
        active: {
          job: localId,
          state: "done",
          steps: 1,
          tokens: Number(res.tokens),
          model: res.model,
          text: res.text,
          events: [
            { seq: 1, kind: "user", at: now, data: JSON.stringify({ text: ask }) },
            { seq: 2, kind: "done", at: doneAt, data: JSON.stringify({ text: res.text, steps: 1, tokens: Number(res.tokens) }) },
          ],
        },
      });
      void keepJobSummary(item);
      return localId;
    } catch (err) {
      if (!disposed) set({ error: errorMessage(err) });
      return undefined;
    } finally {
      if (!disposed) set({ busy: false });
    }
  };

  const approve = async (callId: string, allow: boolean, input?: string): Promise<void> => {
    const agent = ctx["svc.agent"];
    const active = state.getSnapshot().active;
    if (!agent || !active) return;
    set({ busy: true, clearError: true });
    try {
      await agent.call("approve", {
        job: active.job,
        callId,
        allow,
        ...(input !== undefined ? { input } : {}),
      });
      if (disposed) return;
      const lastSeq = active.events.at(-1)?.seq ?? 0;
      void watch(active.job, lastSeq);
    } catch (err) {
      if (!disposed) set({ error: errorMessage(err) });
    } finally {
      if (!disposed) set({ busy: false });
    }
  };

  const say = async (rawText: string): Promise<void> => {
    const text = rawText.trim();
    if (!text) return;
    const agent = ctx["svc.agent"];
    const active = state.getSnapshot().active;
    if (!agent || !active) {
      await start(text);
      return;
    }
    set({ busy: true, clearError: true });
    try {
      await agent.call("say", { job: active.job, text });
      if (disposed) return;
      const lastSeq = active.events.at(-1)?.seq ?? 0;
      void watch(active.job, lastSeq);
    } catch (err) {
      if (!disposed) set({ error: errorMessage(err) });
    } finally {
      if (!disposed) set({ busy: false });
    }
  };

  const stop = async (): Promise<void> => {
    const agent = ctx["svc.agent"];
    const active = state.getSnapshot().active;
    if (!agent || !active) return;
    pollGen++;
    try {
      const res = await agent.call("stop", { job: active.job });
      if (disposed) return;
      set({ active: { ...active, state: res.state }, clearError: true });
      await open(active.job);
    } catch (err) {
      if (!disposed) set({ error: errorMessage(err) });
    }
  };

  const clearActive = (): void => {
    pollGen++;
    set({ clearActive: true, clearError: true });
  };

  const stopServices = ctx.on?.("services/changed", (svcName) => {
    if (svcName === "agent" || svcName === "ai") {
      set({ mode: modeOf() });
      if (svcName === "agent" && ctx["svc.agent"]) void refresh();
    }
  });
  ctx.effect(() => {
    void loadLocal().then(() => refresh());
    return () => {
      disposed = true;
      pollGen++;
      stopServices?.();
    };
  }, "agent.lifecycle");

  const commands = agentCommands({
    snapshot: () => state.getSnapshot(),
    refresh,
    open,
    start,
    approve,
    say,
    stop,
  });

  return {
    sources: { state },
    commands,
    refresh,
    open,
    clearActive,
    start,
    approve,
    say,
    stop,
  };
}
