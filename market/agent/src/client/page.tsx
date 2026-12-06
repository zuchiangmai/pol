import type { MainProps, Source, SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { PageBar } from "@pol/ui-kit/page-bar";
import { Textarea } from "@pol/ui-kit/textarea";
import { type FormEvent, type ReactNode, useState } from "react";
import type { AgentEventItem, AgentSnapshot } from "../model.ts";
import "@pol/ui-kit/kiln.css";
import "./agent.css";

export interface AgentFace {
  readonly hooks: { readonly agent: Source<AgentSnapshot> };
  refresh(): Promise<void>;
  open(jobId: string): Promise<void>;
  clearActive(): void;
  start(ask: string, options?: { readonly sandbox?: boolean }): Promise<string | undefined>;
  approve(callId: string, allow: boolean, input?: string): Promise<void>;
  say(text: string): Promise<void>;
  stop(): Promise<void>;
}

interface AgentUiState {
  draft: string;
  sandbox: boolean;
}

export const agentUiStore = () =>
  defineStore({
    init: (): AgentUiState => ({ draft: "", sandbox: false }),
    actions: {
      setDraft(state, draft: string) {
        state.draft = draft;
      },
      setSandbox(state, sandbox: boolean) {
        state.sandbox = sandbox;
      },
    },
  });

interface AgentStoreProps {
  readonly useStore?: SourceHook<AgentUiState>;
  readonly actions?: {
    readonly setDraft: (draft: string) => void;
    readonly setSandbox: (sandbox: boolean) => void;
  };
}

type AgentProps = MainProps<AgentFace, "agent"> & AgentStoreProps;
type T = AgentProps["t"];

function renderEventBody(ev: AgentEventItem): string {
  try {
    const parsed = JSON.parse(ev.data) as Record<string, unknown>;
    if (typeof parsed.text === "string" && parsed.text.length > 0) return parsed.text;
    if (typeof parsed.error === "string" && parsed.error.length > 0) return parsed.error;
    if (typeof parsed.reason === "string" && parsed.reason.length > 0) return parsed.reason;
    if (typeof parsed.tool === "string") {
      return `${parsed.tool}: ${JSON.stringify(parsed.input ?? parsed.result ?? parsed, null, 2)}`;
    }
    return JSON.stringify(parsed, null, 2);
  } catch {
    return ev.data;
  }
}

function stateLabel(state: string, t: T): string {
  if (state === "queued") return t("Queued");
  if (state === "running") return t("Running");
  if (state === "waiting_approval") return t("Waiting approval");
  if (state === "done") return t("Done");
  if (state === "stopped") return t("Stopped");
  if (state === "failed") return t("Failed");
  return state;
}

export function AgentPage({
  useAgent,
  useApps,
  useStore,
  actions,
  renderFactorySlot,
  go,
  t,
  refresh,
  open,
  clearActive,
  start,
  approve,
  say,
  stop,
}: AgentProps): ReactNode {
  const title = useApps((apps) => apps.find((a) => a.name === "agent")?.title ?? t("Assistant"));
  const snap = useAgent((s) => s);
  const [localDraft, setLocalDraft] = useState("");
  const [localSandbox, setLocalSandbox] = useState(false);
  const fallbackStore: SourceHook<AgentUiState> = (select) => select({ draft: localDraft, sandbox: localSandbox });
  const readStore = useStore ?? fallbackStore;
  const draft = readStore((s) => s.draft);
  const sandbox = readStore((s) => s.sandbox);
  const setDraft = actions ? actions.setDraft : setLocalDraft;
  const setSandbox = actions ? actions.setSandbox : setLocalSandbox;
  const active = snap.active;
  const isRunning = active?.state === "queued" || active?.state === "running";
  const pending = active?.state === "waiting_approval" ? active.pending : undefined;
  const isWaiting = pending !== undefined;

  const onSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    setDraft("");
    if (active && snap.mode === "agent") {
      await say(text);
    } else {
      await start(text, { sandbox });
    }
  };

  const barActions = (
    <div className="ag-acts">
      <Button variant="ghost" onClick={() => void refresh()}>
        {t("Refresh")}
      </Button>
      {active ? (
        <Button variant="ghost" onClick={clearActive}>
          {t("New task")}
        </Button>
      ) : null}
    </div>
  );
  const plain = <PageBar title={title} picture={null} back={{ label: t("Back to Home"), go: () => go("/") }} actions={barActions} />;
  const bar =
    renderFactorySlot(
      "city.bar",
      { title, picture: { app: { icon: "p-asklepios", color: "violet" } }, actions: barActions },
      { fallback: plain },
    ) ?? plain;
  const line = renderFactorySlot("city.line", {});

  return (
    <div className="frame">
      {bar}
      {line}
      <main className="ag">
        <div className="ag-bar">
          <span className="ag-badge">
            {snap.mode === "agent"
              ? t("Cloud Agent connected")
              : snap.mode === "ai"
                ? t("Single-turn AI fallback")
                : t("Assistant service unavailable")}
          </span>
          {active ? (
            <span className="ag-badge">
              {stateLabel(active.state, t)} · {active.steps} · {active.tokens}
            </span>
          ) : null}
        </div>

        {snap.error ? (
          <p className="ag-error" role="alert">
            {snap.error}
          </p>
        ) : null}

        {snap.jobs.length > 0 ? (
          <nav className="ag-jobs" aria-label={t("Recent tasks")}>
            {snap.jobs.map((item) => (
              <button
                key={item.job}
                type="button"
                className="ag-job-btn"
                data-active={active?.job === item.job ? "true" : "false"}
                onClick={() => void open(item.job)}
              >
                <span className="ag-job-title">{item.ask || item.job}</span>
                <span className="ag-badge">{stateLabel(item.state, t)}</span>
              </button>
            ))}
          </nav>
        ) : null}

        {active ? (
          <section className="ag-feed" aria-label={t("Task timeline")}>
            {active.events.map((ev) => (
              <article key={ev.seq} className="ag-event">
                <div className="ag-event-head">
                  <span>{ev.kind}</span>
                  <span>#{ev.seq}</span>
                </div>
                <p className="ag-event-body">{renderEventBody(ev)}</p>
              </article>
            ))}

            {pending ? (
              <section className="ag-approval" aria-label={t("Approval required")}>
                <strong>
                  {t("Approval required")}: {pending.tool}
                </strong>
                <pre className="ag-code">{pending.input}</pre>
                <div className="ag-acts">
                  <Button variant="primary" disabled={snap.busy} onClick={() => void approve(pending.callId, true)}>
                    {t("Approve")}
                  </Button>
                  <Button variant="ghost" disabled={snap.busy} onClick={() => void approve(pending.callId, false)}>
                    {t("Reject")}
                  </Button>
                </div>
              </section>
            ) : null}
          </section>
        ) : (
          <p className="ag-empty">
            {snap.mode === "none"
              ? t("Turn on Cloud Agent or AI in Embassy to start asking the assistant.")
              : t("Ask the assistant to search city records, draft posts for approval, or run sandboxed scripts.")}
          </p>
        )}

        <form className="ag-form" onSubmit={(e) => void onSubmit(e)}>
          <Textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={
              isRunning
                ? t("Send a steering note to redirect the running task…")
                : active
                  ? t("Send a follow-up message…")
                  : t("Ask the cloud assistant…")
            }
            rows={3}
          />
          <div className="ag-acts">
            {!active && snap.mode === "agent" ? (
              <label className="ag-toggle">
                <input type="checkbox" checked={sandbox} onChange={(e) => setSandbox(e.target.checked)} />
                <span>{t("Allow cloud sandbox")}</span>
              </label>
            ) : (
              <span />
            )}
            <div className="ag-acts">
              {isRunning || isWaiting ? (
                <Button type="button" variant="ghost" onClick={() => void stop()}>
                  {t("Stop")}
                </Button>
              ) : null}
              <Button type="submit" variant="primary" disabled={snap.busy || snap.mode === "none" || draft.trim() === ""}>
                {isRunning ? t("Steer") : t("Send")}
              </Button>
            </div>
          </div>
        </form>
      </main>
    </div>
  );
}
