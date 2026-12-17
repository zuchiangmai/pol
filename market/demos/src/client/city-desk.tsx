import { Button } from "@pol/ui-kit/button";
import { type ReactNode, useEffect, useState } from "react";
import type { CityDeskAction, CityDeskState, CityItem, CityJobView } from "../city-desk.ts";
import type { DemosFace, DemosTranslator } from "./shared.ts";

export type DeskMode = "city" | "self" | "memory";

type DeskFace = Pick<DemosFace, "cityItems" | "cityItem" | "cityJob" | "cityRevise" | "cityConfirm">;

export function DeskToggle({
  mode,
  waiting,
  onMode,
  t,
}: {
  readonly mode: DeskMode;
  readonly waiting: boolean;
  readonly onMode: (mode: DeskMode) => void;
  readonly t: DemosTranslator;
}): ReactNode {
  return (
    <div className="dm-desk-toggle" role="tablist" aria-label={t("Workspace")}>
      {(["city", "self", "memory"] as const).map((value) => (
        <button
          key={value}
          type="button"
          role="tab"
          aria-selected={mode === value}
          data-active={mode === value || undefined}
          onClick={() => onMode(value)}
        >
          {value === "city" ? t("City") : value === "self" ? t("Mine") : t("My memory")}
          {value === "city" && waiting ? <span className="dm-desk-dot" role="img" aria-label={t("Needs attention")} /> : null}
        </button>
      ))}
    </div>
  );
}

function kindLabel(item: CityItem, t: DemosTranslator): string {
  if (item.kind === "event_recap") return t("Event recap");
  if (item.kind === "event_preflight") return t("Event check");
  if (item.kind === "pending_review") return t("Waiting for review");
  return t("Reminder");
}

function lastSummary(item: CityItem): string | undefined {
  const last = item.outputs.at(-1);
  return typeof last?.summary === "string" ? last.summary : undefined;
}

function ReviewPanel({
  view,
  busy,
  face,
  onClose,
  t,
}: {
  readonly view: CityJobView;
  readonly busy: boolean;
  readonly face: DeskFace;
  readonly onClose: () => void;
  readonly t: DemosTranslator;
}): ReactNode {
  const [input, setInput] = useState(view.pending?.input ?? "");
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState("");
  useEffect(() => {
    setInput(view.pending?.input ?? "");
    setProblem("");
  }, [view.pending?.input]);
  const pending = view.pending;
  const confirm = async (allow: boolean) => {
    if (!pending) return;
    let edited: string | undefined;
    if (allow && input !== pending.input) {
      try {
        const parsed: unknown = JSON.parse(input);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
        edited = input;
      } catch {
        setProblem(t("The input must be a JSON object."));
        return;
      }
    }
    await face.cityConfirm({ job: view.job, callId: pending.callId, allow, ...(edited !== undefined ? { input: edited } : {}) });
  };
  const revise = async () => {
    const text = note.trim();
    if (!text) return;
    const out = await face.cityRevise({ job: view.job, text });
    if (out.ok) setNote("");
  };
  return (
    <section className="dm-desk-review" aria-label={t("Shared draft")}>
      <header>
        <strong>{t("Shared draft")}</strong>
        <span className="dm-desk-state">{view.state === "done" ? t("Done") : pending ? t("Waiting for confirmation") : t("Working…")}</span>
        <Button type="button" variant="ghost" onClick={onClose}>
          {t("Close")}
        </Button>
      </header>
      {view.text ? (
        <p className="dm-desk-text" dir="auto">
          {view.text}
        </p>
      ) : null}
      {view.error ? <p role="alert">{view.error}</p> : null}
      {pending ? (
        <div className="dm-desk-pending">
          <label>
            {t("Proposed change: {tool}", { tool: pending.tool })}
            <textarea value={input} rows={8} spellCheck={false} onChange={(e) => setInput(e.target.value)} />
          </label>
          {problem ? <p role="alert">{problem}</p> : null}
          <div className="dm-desk-actions">
            <Button type="button" variant="primary" disabled={busy} onClick={() => void confirm(true)}>
              {t("Confirm and publish")}
            </Button>
            <Button type="button" disabled={busy} onClick={() => void confirm(false)}>
              {t("Decline")}
            </Button>
          </div>
        </div>
      ) : null}
      <div className="dm-desk-revise">
        <textarea value={note} rows={2} placeholder={t("What should change?")} onChange={(e) => setNote(e.target.value)} />
        <Button type="button" disabled={busy || !note.trim()} onClick={() => void revise()}>
          {t("Ask for changes")}
        </Button>
      </div>
    </section>
  );
}

export function CityDeskPane({
  desk,
  me,
  locked,
  face,
  t,
}: {
  readonly desk: CityDeskState;
  readonly me: string;
  readonly locked: boolean;
  readonly face: DeskFace;
  readonly t: DemosTranslator;
}): ReactNode {
  const [closed, setClosed] = useState<string | undefined>();
  const { cityItems } = face;
  useEffect(() => {
    void cityItems({ sync: true });
  }, [cityItems]);
  const top = desk.top;
  const act = (action: CityDeskAction) => {
    if (!top) return;
    setClosed(undefined);
    void face.cityItem({ id: top.id, action, version: top.version });
  };
  const view = desk.view && desk.view.job !== closed ? desk.view : undefined;
  const claimed = desk.items.filter((item) => item.state === "doing");
  const summary = top ? lastSummary(top) : undefined;
  return (
    <main className="dm-desk">
      <p className="dm-desk-banner" role="note">
        {t("Everything here is shared with all coordinators of this city.")}
      </p>
      {desk.error ? <p role="alert">{desk.error}</p> : null}
      {top ? (
        <article className="dm-desk-card" aria-label={top.title} data-kind={top.kind}>
          <span className="dm-desk-kind">{top.state === "review" ? t("Draft ready for review") : kindLabel(top, t)}</span>
          <h2 dir="auto">{top.title}</h2>
          {summary ? <p dir="auto">{summary}</p> : null}
          <div className="dm-desk-actions">
            <Button type="button" variant="primary" disabled={locked || desk.busy} onClick={() => act("do")}>
              {t("Do now")}
            </Button>
            <Button type="button" disabled={locked || desk.busy} onClick={() => act("later")}>
              {t("Remind later")}
            </Button>
            <Button type="button" variant="ghost" disabled={locked || desk.busy} onClick={() => act("dismiss")}>
              {t("Not needed")}
            </Button>
          </div>
        </article>
      ) : desk.syncedAt !== undefined ? (
        <p className="dm-desk-empty">{t("Nothing needs attention right now.")}</p>
      ) : null}
      {claimed.length > 0 ? (
        <ul className="dm-desk-claimed">
          {claimed.map((item) => (
            <li key={item.id}>
              <span dir="auto">{item.title}</span>
              <span>{item.assignee === me ? t("You are on it") : t("Another coordinator is on it")}</span>
              {item.job ? (
                <Button type="button" variant="ghost" onClick={() => void face.cityJob({ job: item.job ?? "" })}>
                  {t("Open")}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {view ? <ReviewPanel key={view.job} view={view} busy={desk.busy} face={face} onClose={() => setClosed(view.job)} t={t} /> : null}
    </main>
  );
}
