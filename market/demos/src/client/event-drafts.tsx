import { draftSchedule } from "@pol/app-kit";
import { useState } from "react";
import type { DemosRoutineItem } from "../model.ts";
import { type DemosFace, type DemosTranslator, outcomeErrorMessage } from "./shared.ts";

export function EventDrafts({
  bot,
  rule,
  busy,
  save,
  preview,
  t,
}: {
  bot: string;
  rule: DemosRoutineItem | undefined;
  busy: boolean;
  save: DemosFace["saveRoutine"];
  preview: DemosFace["runRoutine"];
  t: DemosTranslator;
}) {
  const current = draftSchedule(rule?.schedule);
  const [editing, setEditing] = useState(false);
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
  const reviewed = checked && checked.schedule === schedule && checked.prompt === prompt && checked.id === rule?.id;
  const name = t("Event Drafts");
  const langName = (key: string) => (key === "zh-Hans" ? t("Chinese") : key === "en" ? t("English") : t("Thai"));
  const act = async (action: "preview" | "enable" | "pause") => {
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
        schedule: action === "pause" && rule?.schedule ? rule.schedule : schedule,
        prompt: action === "pause" && rule ? rule.prompt : prompt,
      });
      if (!res.ok) {
        setError(outcomeErrorMessage(res, t("Couldn’t save routine. Try again.")));
        return;
      }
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
      } else setEditing(false);
    } finally {
      setPending(false);
    }
  };
  return (
    <section className="dm-brain-section dm-event-drafts" data-event-drafts="">
      <div className="dm-brain-head">
        <span>{name}</span>
        <button
          type="button"
          className="dm-mini-link"
          disabled={disabled}
          onClick={() => {
            if (rule?.enabled) {
              void act("pause");
              return;
            }
            setError("");
            setChecked(undefined);
            if (!editing) {
              setFilter(rule?.prompt === "*" ? "" : (rule?.prompt ?? ""));
              setDelay(current?.delay ?? 30);
              setLanguage(current?.language ?? "zh-Hans");
              setTracks(!!current?.subtitleLanguages.length);
              setLimit(current?.limit ?? 1);
            }
            setEditing(!editing);
          }}
        >
          {rule?.enabled ? t("Pause") : editing ? t("Cancel") : rule ? t("Edit") : t("Set Up")}
        </button>
      </div>
      {rule?.enabled && current ? (
        <div className="dm-drawer-card dm-memory-form">
          <strong>{rule.prompt === "*" ? t("Public Events") : rule.prompt}</strong>
          <span>{[langName(current.language), ...current.subtitleLanguages.map(langName)].join(" · ")} → Post</span>
          <span>{t("After {minutes} min · Up to {limit} drafts", { minutes: current.delay, limit: current.limit })}</span>
        </div>
      ) : editing ? (
        <div className="dm-drawer-card dm-memory-form">
          <input
            type="text"
            className="dm-memory-input"
            aria-label={t("Event title contains")}
            placeholder={t("All public events")}
            value={filter}
            maxLength={100}
            disabled={disabled}
            onChange={(e) => setFilter(e.currentTarget.value)}
          />
          <select
            className="dm-memory-input"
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
            className="dm-memory-input"
            aria-label={t("Article Language")}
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
            className="dm-memory-input"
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
                  ? t("Waiting for recordings and slides")
                  : t("Sample event · {name}", { name: checked.status.slice(6) })}
              </strong>
              <div>{t("New events only. Each revision counts toward the limit and uses your AI budget.")}</div>
            </div>
          ) : null}
          <div className="dm-acts dm-memory-actions">
            <button type="button" className="dm-mini-link" disabled={disabled} onClick={() => void act(reviewed ? "enable" : "preview")}>
              {reviewed ? t("Enable") : t("Preview")}
            </button>
          </div>
        </div>
      ) : null}
      {error ? <div role="alert">{error}</div> : null}
    </section>
  );
}
