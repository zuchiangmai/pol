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
  readonly hooks: { readonly state: Source<BoardState>; readonly foreground: Source<boolean> };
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
  const foreground = props.useForeground((value) => value);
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
          foreground={foreground}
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
  foreground = true,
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
  foreground?: boolean;
  selected?: string | undefined;
  selectTab?: ((tab: string) => void) | undefined;
}) {
  const { board } = state;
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
    const id = ++request.current;
    try {
      const result = await commands.snapshot({ cityId: state.scope.split("/")[0] ?? "" });
      if (id === request.current) setReadFailed(!result.ok);
    } catch {
      if (id === request.current) setReadFailed(true);
    } finally {
      if (id === request.current) running.current = false;
    }
  }, [commands, state.scope]);
  useEffect(() => {
    if (!foreground || !state.waitingForWorkflow || readFailed) return;
    const timer = setTimeout(() => setReadFailed(true), 25_000);
    return () => clearTimeout(timer);
  }, [foreground, state.waitingForWorkflow, readFailed]);
  useEffect(() => {
    setReadFailed(false);
    if (!foreground || state.waitingForWorkflow) return;
    void refresh();
    const timer = setInterval(refresh, POLL_MS);
    return () => {
      ++request.current;
      running.current = false;
      clearInterval(timer);
    };
  }, [foreground, refresh, state.waitingForWorkflow]);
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
    return (
      <div className="cb">
        {navigation}
        {readFailed ? (
          <div className="cb-empty" role="status">
            <p>{t("Couldn’t open City Board. Try again.")}</p>
            <button
              type="button"
              onClick={() => {
                setReadFailed(false);
                if (state.waitingForWorkflow) void commands.snapshot({ cityId: state.scope.split("/")[0] ?? "" }).catch(() => undefined);
                else void refresh();
              }}
            >
              {t("Try Again")}
            </button>
          </div>
        ) : (
          <SectionSkeleton variant="cards" label={t("Loading…")} />
        )}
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
