import { serviceReadinessCopy } from "@pol/app-kit";
import type { MainProps, Source, SourceHook } from "@pol/ui";
import { PageBar } from "@pol/ui-kit/page-bar";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { BoardState } from "../model.ts";
import { Agents } from "./agents.tsx";
import { Costs } from "./costs.tsx";
import { Decisions } from "./decisions.tsx";
import { type Commands, type Panel, waiting } from "./shared.tsx";
import { TaskDetails } from "./tasks.tsx";
import { Workflows, type WorkflowView } from "./workflows.tsx";
import "./board.css";

export interface Face {
  readonly hooks: { readonly state: Source<BoardState> };
  readonly commands: Commands;
}
export type BoardProps = MainProps<Face, "board"> & {
  readonly useStore?: SourceHook<{ tab: string }>;
  readonly actions?: { selectTab(tab: string): void };
};

type BoardTab = "agents" | "workflows" | "decisions" | "costs";

function parseRoute(sub: string): { tab?: BoardTab; workflowView?: WorkflowView; task: string } {
  const [pathAndQuery, hash = ""] = sub.split("#");
  const params = new URLSearchParams((pathAndQuery ?? "").split("?")[1] ?? "");
  const task = params.get("task") ?? "";
  const raw = (params.get("tab") ?? hash).trim().toLowerCase();
  if (!raw) return { task };
  if (raw === "agents") return { tab: "agents", task };
  if (raw === "costs") return { tab: "costs", task };
  if (raw === "decisions" || raw === "inbox") return { tab: "decisions", task };
  if (raw === "orchestration" || raw === "rules" || raw === "services") return { tab: "workflows", workflowView: "orchestration", task };
  if (raw === "workflows" || raw === "work" || raw === "editorial" || raw === "tasks")
    return { tab: "workflows", workflowView: "tasks", task };
  return { task };
}

function normalizeTab(raw: string | undefined): BoardTab {
  if (raw === "workflows" || raw === "work" || raw === "editorial" || raw === "rules" || raw === "services") return "workflows";
  if (raw === "decisions" || raw === "inbox") return "decisions";
  if (raw === "costs") return "costs";
  return "agents";
}

const POLL_MS = 10000;

export function BoardPage(props: BoardProps): ReactNode {
  const { useState: read, useCity, renderFactorySlot, go, t } = props;
  const state = read((s) => s);
  const selected = props.useStore?.((s) => s.tab);
  const readOnly = useCity((city) => city.closed !== undefined);
  const title = t("City Board");
  const fallback = <PageBar title={title} picture={null} back={{ label: t("Back to Home"), go: () => go("/") }} />;
  return (
    <div className="frame">
      {renderFactorySlot("city.bar", { title, picture: { app: { icon: "p-pinax", color: "teal" } } }, { fallback }) ?? fallback}
      {renderFactorySlot("city.line", {})}
      {state.scope ? (
        <Board
          key={state.scope}
          selected={selected}
          selectTab={props.actions?.selectTab}
          state={state}
          readOnly={readOnly}
          commands={props.commands}
          sub={props.sub}
          go={go}
          t={t}
        />
      ) : null}
    </div>
  );
}

export function Board({
  selected,
  selectTab,
  state,
  readOnly,
  commands,
  sub,
  go,
  t,
}: Pick<BoardProps, "commands" | "go" | "sub" | "t"> & {
  state: BoardState;
  readOnly: boolean;
  selected?: string | undefined;
  selectTab?: ((tab: string) => void) | undefined;
}): ReactNode {
  const { board } = state;
  const readiness = state.readiness ?? "ready";
  const initialRoute = parseRoute(sub);
  const [localTab, setLocal] = useState<BoardTab>(() => initialRoute.tab ?? "agents");
  const [workflowView, setWorkflowView] = useState<WorkflowView>(() => initialRoute.workflowView ?? "tasks");
  const tab = selected ? normalizeTab(selected) : localTab;
  const changeTab = (nextTab: BoardTab) => {
    if (selectTab) selectTab(nextTab);
    else setLocal(nextTab);
  };
  const [id, open] = useState(() => initialRoute.task);
  const [busy, setBusy] = useState(false);
  const [notice, say] = useState("");
  const [readFailed, setReadFailed] = useState(false);
  const request = useRef(0);
  const running = useRef(false);

  const refresh = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    const reqId = ++request.current;
    try {
      const result = await commands.snapshot({ cityId: state.scope.split("/")[0] ?? "" });
      if (reqId === request.current) setReadFailed(!result.ok);
    } catch {
      if (reqId === request.current) setReadFailed(true);
    } finally {
      if (reqId === request.current) running.current = false;
    }
  }, [commands, state.scope]);

  useEffect(() => {
    setReadFailed(false);
    if (readiness !== "ready") return;
    void refresh();
    const timer = setInterval(refresh, POLL_MS);
    return () => {
      ++request.current;
      running.current = false;
      clearInterval(timer);
    };
  }, [readiness, refresh]);

  const run: Panel["run"] = async (call, after) => {
    setBusy(true);
    say("");
    try {
      const result = await call();
      if (result.ok) after?.();
      else {
        say(result.error.messageKey);
        await refresh();
      }
    } finally {
      setBusy(false);
    }
  };

  const pendingDecisions = board?.tasks.filter((task) => waiting(task) && (task.owner === board.me || !task.owner)) ?? [];
  const tabs: readonly (readonly [BoardTab, string])[] = [
    ["agents", t("Agents")],
    ["workflows", t("Workflows")],
    ["decisions", t("Decisions")],
    ["costs", t("Costs")],
  ];

  const navigation = (
    <nav className="cb-nav">
      {tabs.map(([key, label]) => (
        <button
          type="button"
          aria-pressed={key === tab}
          key={key}
          onClick={() => {
            open("");
            changeTab(key);
            say("");
          }}
        >
          {label}
          {key === "decisions" && pendingDecisions.length ? <b>{pendingDecisions.length}</b> : null}
        </button>
      ))}
      {board ? (
        <button
          className="cb-sync"
          type="button"
          aria-label={t("Refresh")}
          disabled={busy}
          onClick={() => {
            say("");
            void refresh();
          }}
        >
          ↻
        </button>
      ) : null}
    </nav>
  );

  if (!board) {
    const isConnecting = readiness === "discovering" || readiness === "authenticating";
    const isLoadingSnapshot = readiness === "ready" && !state.error && !readFailed;
    if (isConnecting || isLoadingSnapshot) {
      const skeletonLabel = isConnecting ? t(serviceReadinessCopy(readiness)) : t("Loading…");
      return (
        <div className="cb">
          {navigation}
          <SectionSkeleton variant="cards" label={skeletonLabel} />
        </div>
      );
    }
    const statusText =
      readiness !== "ready" ? t(serviceReadinessCopy(readiness)) : state.error ? t(state.error) : t("Couldn’t open City Board. Try again.");
    const canRetry = readiness === "unavailable" || readiness === "ready";
    return (
      <div className="cb">
        {navigation}
        <div className="cb-empty" role="status">
          <p>{statusText}</p>
          {canRetry ? (
            <button
              type="button"
              onClick={() => {
                setReadFailed(false);
                void refresh();
              }}
            >
              {t("Try Again")}
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  const activeTask = board.tasks.find((task) => task.id === id);
  const panel: Panel = { board, t, go, commands, run, busy, readOnly };
  const openWorkflows = (view: WorkflowView) => {
    setWorkflowView(view);
    open("");
    changeTab("workflows");
  };

  return (
    <div className="cb">
      {navigation}
      {notice ? (
        <div role="alert" className="cb-notice">
          {notice}
          <button type="button" onClick={() => say("")}>
            {t("Dismiss")}
          </button>
        </div>
      ) : null}
      {activeTask ? (
        <TaskDetails task={activeTask} panel={panel} close={() => open("")} />
      ) : tab === "workflows" ? (
        <Workflows panel={panel} view={workflowView} setView={setWorkflowView} open={open} />
      ) : tab === "decisions" ? (
        <Decisions panel={panel} open={open} manageWorkflows={() => openWorkflows("orchestration")} />
      ) : tab === "costs" ? (
        <Costs panel={panel} open={open} />
      ) : (
        <Agents panel={panel} openTask={open} openWorkflows={openWorkflows} />
      )}
    </div>
  );
}
