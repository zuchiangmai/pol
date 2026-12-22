import { draftSchedule } from "@pol/app-kit";
import { Button } from "@pol/ui-kit/button";
import "@pol/ui-kit/select.css";
import { Sheet } from "@pol/ui-kit/sheet";
import { useEffect, useRef, useState } from "react";
import type { DemosRoutineItem, DemosSnapshot } from "../model.ts";
import { type DemosFace, type DemosProps, type DemosTranslator, outcomeErrorMessage } from "./shared.ts";

export type ToggleDrafts = (enabled: boolean) => Promise<boolean>;

export function useEventDrafts(
  snap: DemosSnapshot,
  inGroup: boolean,
  save: DemosFace["saveRoutine"],
  preview: DemosFace["runRoutine"],
  toast: DemosProps["toast"],
  t: DemosTranslator,
) {
  const bot = snap.activeBot.id;
  const scope =
    snap.ready &&
    snap.me &&
    snap.city &&
    (snap.canManageCity || snap.canUseAssistant === true) &&
    !snap.cityClosed &&
    !inGroup &&
    snap.activeBot.scope === "self" &&
    snap.scope === "self" &&
    snap.mode === "agent"
      ? JSON.stringify([snap.city, snap.me, bot])
      : undefined;
  const rule = snap.routines.find((r) => r.owner === snap.me && r.bot === bot && draftSchedule(r.schedule));
  const [opened, setOpened] = useState<string>();
  const pausing = useRef(false);
  useEffect(() => {
    if (scope !== opened || rule?.enabled) setOpened(undefined);
  }, [scope, opened, rule?.enabled]);
  const toggle: ToggleDrafts = async (enabled) => {
    if (!scope || snap.busy || pausing.current) {
      toast(t("Unavailable"), true);
      return false;
    }
    if (enabled && !rule?.enabled) {
      setOpened(scope);
      return true;
    }
    if (!enabled && rule?.enabled) {
      pausing.current = true;
      try {
        const res = await save({
          bot,
          id: rule.id,
          name: rule.name,
          prompt: rule.prompt,
          ...(rule.schedule ? { schedule: rule.schedule } : {}),
          enabled: false,
          plugins: ["archive", "post"],
        });
        if (!res.ok) {
          toast(outcomeErrorMessage(res, t("Couldn’t save routine. Try again.")), true);
          return false;
        }
      } finally {
        pausing.current = false;
      }
    }
    toast([t("Event Drafts"), enabled ? t("On") : t("Off")].join(" · "));
    return true;
  };
  return {
    toggle,
    dialog:
      opened && opened === scope && !rule?.enabled ? (
        <EventDrafts
          key={scope}
          bot={bot}
          rule={rule}
          busy={snap.busy}
          save={save}
          preview={preview}
          close={() => setOpened(undefined)}
          t={t}
        />
      ) : null,
  };
}

function EventDrafts({
  bot,
  rule,
  busy,
  save,
  preview,
  close,
  t,
}: {
  bot: string;
  rule: DemosRoutineItem | undefined;
  busy: boolean;
  save: DemosFace["saveRoutine"];
  preview: DemosFace["runRoutine"];
  close: () => void;
  t: DemosTranslator;
}) {
  const current = draftSchedule(rule?.schedule);
  const fields = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState(rule?.prompt === "*" ? "" : (rule?.prompt ?? ""));
  const [delay, setDelay] = useState(current?.delay ?? 30);
  const [language, setLanguage] = useState(current?.language ?? "zh-Hans");
  const [tracks, setTracks] = useState(!!current?.subtitleLanguages.length);
  const [limit, setLimit] = useState(current?.limit ?? 1);
  const [checked, setChecked] = useState<{ id: string; schedule: string; prompt: string; status: string }>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const disabled = pending || busy;
  const languages = ["zh-Hans", "en", "th"];
  const captions = languages.filter((lang) => lang !== language);
  const schedule = ["draft-event", delay, language, tracks ? captions.join(",") : "-", limit].join(":");
  const prompt = filter.trim() || "*";
  const reviewed =
    checked &&
    checked.schedule === schedule &&
    checked.prompt === prompt &&
    checked.id === rule?.id &&
    rule.schedule === schedule &&
    rule.prompt === prompt;
  const name = t("Event Drafts");
  const langName = (key: string) => (key === "zh-Hans" ? t("Chinese") : key === "en" ? t("English") : t("Thai"));
  const act = async (action: "preview" | "enable") => {
    if (disabled || (action === "enable" && !reviewed)) return;
    setPending(true);
    setError("");
    setChecked(undefined);
    try {
      const res = await save({
        bot,
        name,
        enabled: action === "enable",
        plugins: ["archive", "post"],
        ...(rule ? { id: rule.id } : {}),
        schedule,
        prompt,
      });
      if (!res.ok) {
        setError(outcomeErrorMessage(res, t("Couldn’t save routine. Try again.")));
        return;
      }
      if (!fields.current) return;
      if (action === "preview") {
        const id = res.data.routine.id;
        const result = await preview({ bot, id });
        if (!result.ok) {
          setError(outcomeErrorMessage(result, t("Couldn’t preview drafts.")));
          return;
        }
        const status = result.data.reason;
        if (status === "waiting" || status?.startsWith("match:")) setChecked({ id, schedule, prompt, status });
        else setError(t("Couldn’t preview drafts."));
      } else close();
    } finally {
      setPending(false);
    }
  };
  return (
    <Sheet
      open
      title={name}
      closeLabel={t("Close")}
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
      closable={!pending}
      error={error}
      actions={
        <Button variant="primary" disabled={disabled} onClick={() => void act(reviewed ? "enable" : "preview")}>
          {reviewed ? t("Enable") : t("Preview")}
        </Button>
      }
    >
      <div ref={fields} className="dm-event-fields" onChangeCapture={() => setChecked(undefined)}>
        <input
          type="text"
          className="dm-event-filter"
          aria-label={t("Event title contains")}
          placeholder={t("All public events")}
          value={filter}
          maxLength={100}
          disabled={disabled}
          onChange={(e) => setFilter(e.currentTarget.value)}
        />
        <select
          className="ui-select"
          aria-label={t("After Event")}
          value={delay}
          disabled={disabled}
          onChange={(e) => setDelay(Number(e.currentTarget.value))}
        >
          {[0, 30, 60].map((minutes) => (
            <option key={minutes} value={minutes}>
              {minutes ? t("{minutes} min after the event", { minutes }) : t("When the event ends")}
            </option>
          ))}
        </select>
        <select
          className="ui-select"
          aria-label={t("Recap Language")}
          value={language}
          disabled={disabled}
          onChange={(e) => setLanguage(e.currentTarget.value)}
        >
          {languages.map((lang) => (
            <option key={lang} value={lang}>
              {langName(lang)} → Post
            </option>
          ))}
        </select>
        <label>
          <input type="checkbox" disabled={disabled} checked={tracks} onChange={(e) => setTracks(e.currentTarget.checked)} />{" "}
          {t("Subtitles")} · {captions.map(langName).join(" + ")}
        </label>
        <select
          className="ui-select"
          aria-label={t("Draft Limit")}
          value={limit}
          disabled={disabled}
          onChange={(e) => setLimit(Number(e.currentTarget.value))}
        >
          {[1, 3, 10].map((n) => (
            <option key={n} value={n}>
              {n === 1 ? t("One draft") : t("Up to {count} drafts", { count: n })}
            </option>
          ))}
        </select>
        {reviewed && checked ? (
          <div role="status">
            <strong>
              {checked.status === "waiting"
                ? t("Waiting for event recordings")
                : t("Sample event · {name}", { name: checked.status.slice(6) })}
            </strong>
            <div>{t("New events only. Each revision counts toward the limit and uses your AI budget.")}</div>
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}
