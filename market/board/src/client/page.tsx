import type { MainProps, Source } from "@pol/ui";
import { PageBar } from "@pol/ui-kit/page-bar";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { BoardState } from "../index.ts";
import { Agents, Costs } from "./agents.tsx";
import { Rules } from "./rules.tsx";
import { type Commands, type Panel, waiting } from "./shared.tsx";
import { TaskDetails, Work } from "./tasks.tsx";
import "./board.css";

export interface Face {
  readonly hooks: { readonly state: Source<BoardState> };
  readonly commands: Commands;
}
export type BoardProps = MainProps<Face, "board">;
const POLL_MS = 10000;
export function BoardPage(props: BoardProps): ReactNode {
  const { useState: read, useCity, renderFactorySlot, go, t } = props;
  const state = read((s) => s);
  const readOnly = useCity((city) => city.closed !== undefined);
  const title = t("City Board");
  const fallback = <PageBar title={title} picture={null} back={{ label: t("Back to Home"), go: () => go("/") }} />;
  return (
    <div className="frame">
      {renderFactorySlot("city.bar", { title, picture: { app: { icon: "p-pinax", color: "teal" } } }, { fallback }) ?? fallback}
      {renderFactorySlot("city.line", {})}
      {state.scope ? (
        <Board key={state.scope} state={state} readOnly={readOnly} commands={props.commands} sub={props.sub} go={go} t={t} />
      ) : null}
    </div>
  );
}

export function Board({
  state,
  readOnly,
  commands,
  sub,
  go,
  t,
}: Pick<BoardProps, "commands" | "go" | "sub" | "t"> & { state: BoardState; readOnly: boolean }) {
  const { board } = state;
  const [tab, changeTab] = useState("inbox");
  const [id, open] = useState(() => new URLSearchParams(sub.split("?")[1] ?? "").get("task") ?? "");
  const [busy, setBusy] = useState(false);
  const [notice, say] = useState("");
  const running = useRef(false);
  const refresh = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    try {
      const result = await commands.snapshot({ cityId: state.scope.split("/")[0] ?? "" });
      if (!result.ok) say(result.error.messageKey);
    } finally {
      running.current = false;
    }
  }, [commands, state.scope]);
  useEffect(() => {
    void refresh();
    const wake = () => {
      if (document.visibilityState !== "hidden") void refresh();
    };
    const timer = setInterval(wake, POLL_MS);
    document.addEventListener("visibilitychange", wake);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [refresh]);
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
  if (!board)
    return (
      <div className="cb cb-empty" role="status">
        <p>{notice || state.error || t("Loading…")}</p>
        {notice || state.error ? (
          <button
            type="button"
            onClick={() => {
              say("");
              void refresh();
            }}
          >
            {t("Try Again")}
          </button>
        ) : null}
      </div>
    );
  const tasks = board.tasks.filter((task) => waiting(task) && (task.owner === board.me || !task.owner));
  const tabs = [
    ["inbox", t("Decisions")],
    ["work", t("Work")],
    ["rules", t("Rules")],
    ["agents", t("Agents")],
    ["costs", t("Costs")],
  ] as const;
  const active = board.tasks.find((task) => task.id === id);
  const panel: Panel = { board, t, go, commands, run, busy, readOnly };
  return (
    <div className="cb">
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
      </nav>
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
      ) : tab === "rules" ? (
        <Rules panel={panel} />
      ) : tab === "agents" ? (
        <Agents panel={panel} />
      ) : tab === "costs" ? (
        <Costs panel={panel} open={open} />
      ) : (
        <Work panel={panel} inbox={tab === "inbox"} open={open} newRule={() => changeTab("rules")} />
      )}
    </div>
  );
}
