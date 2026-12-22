import { serviceReadinessCopy } from "@pol/app-kit";
import type { MainProps, Source, SourceHook } from "@pol/ui";
import { PageBar } from "@pol/ui-kit/page-bar";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { BoardState } from "../model.ts";
import { Agents, Costs } from "./agents.tsx";
import { Editorial } from "./editorial.tsx";
import { Rules } from "./rules.tsx";
import { Services } from "./services.tsx";
import { type Commands, type Panel, waiting } from "./shared.tsx";
import { TaskDetails, Work } from "./tasks.tsx";
import "./board.css";

export interface Face {
  readonly hooks: { readonly state: Source<BoardState> };
  readonly commands: Commands;
}
export type BoardProps = MainProps<Face, "board"> & {
  readonly useStore?: SourceHook<{ tab: string }>;
  readonly actions?: { selectTab(tab: string): void };
};
const POLL_MS = 10000;
export function BoardPage(props: BoardProps): ReactNode {
  const { useState: read, useCity, renderFactorySlot, go, t } = props;
  const state = read((s) => s);
  const selected = props.useStore?.((state) => state.tab);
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
  const [localTab, setLocal] = useState("inbox");
  const requested = selected ?? localTab;
  const tab = requested === "services" && !board?.services?.length ? "inbox" : requested;
  const changeTab = selectTab ?? setLocal;
  const [id, open] = useState(() => new URLSearchParams(sub.split("?")[1] ?? "").get("task") ?? "");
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
  const tasks = board?.tasks.filter((task) => waiting(task) && (task.owner === board.me || !task.owner)) ?? [];
  const tabs = [
    ["inbox", t("Decisions")],
    ["work", t("Work")],
    ["editorial", t("Editorial")],
    ...(board?.services?.length ? [["services", t("Services")] as const] : []),
    ["rules", t("Rules")],
    ["agents", t("Agents")],
    ["costs", t("Costs")],
  ] as const;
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
          {key === "inbox" && tasks.length ? <b>{tasks.length}</b> : null}
        </button>
      ))}
      {board && (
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
      )}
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
  const active = board.tasks.find((task) => task.id === id);
  const panel: Panel = { board, t, go, commands, run, busy, readOnly };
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
      {active ? (
        <TaskDetails task={active} panel={panel} close={() => open("")} />
      ) : tab === "editorial" ? (
        <Editorial panel={panel} open={open} />
      ) : tab === "services" ? (
        <Services panel={panel} open={open} />
      ) : tab === "rules" ? (
        <Rules panel={panel} />
      ) : tab === "agents" ? (
        <Agents panel={panel} openEditorial={() => changeTab("editorial")} />
      ) : tab === "costs" ? (
        <Costs panel={panel} open={open} />
      ) : (
        <Work panel={panel} inbox={tab === "inbox"} open={open} newRule={() => changeTab("rules")} />
      )}
    </div>
  );
}
