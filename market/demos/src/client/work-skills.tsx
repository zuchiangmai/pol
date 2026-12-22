import { Button } from "@pol/ui-kit/button";
import { Sheet } from "@pol/ui-kit/sheet";
import { useEffect, useId, useState } from "react";
import type { DemosRoutineItem, DemosSnapshot } from "../model.ts";
import type { PrivateSkill, SkillBook } from "../work.ts";
import type { DemosProps } from "./shared.ts";

export type SkillsFace = Pick<DemosProps, "go" | "open" | "dispatch" | "toast" | "t" | "runRoutine" | "saveRoutine">;
type Props = { onCatalog?: () => void; snap: DemosSnapshot; props: SkillsFace; api: NonNullable<DemosProps["work"]>; close: () => void };
type Fields = Pick<PrivateSkill, "name" | "steps" | "checks" | "exception" | "example">;
type Screen = "list" | "edit" | "detail" | "review" | "remove";
const empty: Fields = { name: "", steps: "", checks: "", exception: "", example: "" };

function routinePrompt(skill: PrivateSkill) {
  return [
    `${skill.name} · v${skill.revision} [${skill.id}]`,
    "Steps",
    skill.steps,
    "Check",
    skill.checks,
    "If uncertain",
    skill.exception,
    "Report findings and sources privately. Do not edit, publish, or contact anyone.",
  ].join("\n");
}

function routineFor(skill: PrivateSkill | undefined, snap: DemosSnapshot) {
  return skill
    ? snap.routines.find((r) => r.bot === snap.activeBot.id && r.owner === snap.me && r.prompt === routinePrompt(skill))
    : undefined;
}

export function PrivateSkills({ onCatalog, api, props, snap, close }: Props) {
  const { t } = props;
  const prefix = useId();
  const bot = snap.activeBot.id;
  const [book, setBook] = useState<SkillBook | undefined>(() => api.peekSkills?.(snap));
  const [selected, setSelected] = useState<PrivateSkill>();
  const [draft, setDraft] = useState(empty);
  const [screen, setScreen] = useState<Screen>("list");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [subject, setSubject] = useState("");
  const [trigger, setTrigger] = useState("daily");
  const [time, setTime] = useState("09:00");
  const routine = routineFor(selected, snap);
  const zone = routine?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const connected = snap.mode === "agent" && snap.connection === "ready";
  const available = !busy && !snap.busy && connected;
  const prompt = selected ? routinePrompt(selected) : "";
  const load = api.skills;
  useEffect(() => {
    let live = true;
    void load({}).then((result) => {
      if (!live) return;
      if (result.ok) setBook(result.data);
      else setError(result.error.messageKey);
    });
    return () => {
      live = false;
    };
  }, [load]);
  function show(skill?: PrivateSkill, example?: SkillBook["examples"][number]) {
    const found = routineFor(skill, snap);
    setError("");
    setSubject("");
    setSelected(skill);
    setTrigger(found?.eventType ?? "daily");
    setTime(found?.schedule?.replace(/^daily:/, "") ?? "09:00");
    setDraft(
      skill ??
        (example
          ? { name: example.name, steps: example.steps, checks: example.checks, exception: example.exception, example: example.id }
          : empty),
    );
    setScreen(skill ? "detail" : "edit");
  }
  async function change(work: () => Promise<void>) {
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      await work();
    } catch {
      setError(t("Try again."));
    } finally {
      setBusy(false);
    }
  }
  async function open(job: string) {
    const res = await props.open(job);
    if (res.ok) {
      close();
      return;
    }
    setError(res.error.messageKey);
  }
  async function save() {
    const res = await api.saveSkill({
      bot,
      name: draft.name.trim(),
      steps: draft.steps.trim(),
      checks: draft.checks.trim(),
      exception: draft.exception.trim(),
      example: draft.example,
      ...(selected ? { id: selected.id, revision: selected.revision } : {}),
    });
    if (!res.ok) {
      setError(res.error.messageKey);
      return;
    }
    setBook((b) => b && { ...b, items: [res.data, ...b.items.filter((i) => i.id !== res.data.id)] });
    show(res.data);
  }
  async function execute() {
    if (!selected || !subject.trim()) return;
    const res = await props.dispatch({ ask: `${prompt}\n\n${subject.trim()}`, bot, scope: "self", continueBot: false, web: false });
    if (!res.ok) {
      setError(res.error.messageKey);
      return;
    }
    await open(res.data.job);
  }
  async function schedule(mode: "preview" | "enable" | "pause") {
    if (!selected) return;
    const enabled = mode === "enable" || (mode === "preview" && routine?.enabled === true);
    const res = await props.saveRoutine({
      bot,
      ...(routine ? { id: routine.id } : {}),
      name: selected.name,
      prompt,
      enabled,
      ...(trigger === "daily" ? { schedule: `daily:${time}`, timezone: zone } : { eventType: trigger }),
      plugins: ["archive", "events"],
    });
    if (!res.ok) {
      setError(res.error.messageKey);
      return;
    }
    if (mode !== "preview") {
      props.toast(enabled ? t("Routine enabled.") : t("Routine paused."));
      return;
    }
    const trial = await props.runRoutine({ bot, id: res.data.routine.id });
    if (!trial.ok) {
      setError(trial.error.messageKey);
      return;
    }
    if (trial.data.job) {
      await open(trial.data.job);
      return;
    }
    setError(trial.data.reason || t("No matching records."));
  }
  async function confirm() {
    if (!selected) return;
    const args = { bot, id: selected.id, revision: selected.revision, confirmed: true };
    if (screen === "remove") {
      const result = await api.removeSkill(args);
      if (!result.ok) {
        setError(result.error.messageKey);
        return;
      }
      setBook((b) => b && { ...b, items: b.items.filter((i) => i.id !== selected.id) });
      setSelected(undefined);
      setScreen("list");
    } else if (screen === "review") {
      const result = await api.shareSkill(args);
      if (!result.ok) {
        setError(result.error.messageKey);
        return;
      }
      props.toast(t("Shared with city coordinators."));
      close();
      props.go("/board");
    }
  }
  const fields = [
    { id: "name", title: t("Name"), limit: 140 },
    { id: "steps", title: t("Steps and scope"), limit: 3200 },
    { id: "checks", title: t("How to verify the result"), limit: 1700 },
    { id: "exception", title: t("When to stop and ask"), limit: 1700 },
  ] as const;
  const project = snap.learning?.projects.find((p) => p.id === snap.learning?.current);
  const canSave = fields.every((f) => draft[f.id].trim());
  return (
    <Sheet
      open
      title={screen === "review" ? t("Review Copy") : t("My Skills")}
      closeLabel={t("Close")}
      error={error}
      onOpenChange={(v) => {
        if (!v) close();
      }}
      closable={!busy}
    >
      <div className="dm-work">
        {screen !== "list" && (
          <div className="dm-work-row">
            <Button
              disabled={busy}
              variant="ghost"
              onClick={() => {
                setError("");
                if (selected && screen !== "detail") show(selected);
                else setScreen("list");
              }}
            >
              {t("Back")}
            </Button>
          </div>
        )}
        {screen === "list" && (
          <>
            {onCatalog && (
              <button type="button" className="dm-work-item" onClick={onCatalog}>
                <strong>{t("Assistant Skills")}</strong>
                <span>{t("Saved and learned")}</span>
              </button>
            )}
            <div className="dm-work-row">
              <strong>{[snap.activeBot.name, project?.title].filter(Boolean).join(" · ")}</strong>
              <Button disabled={!book || busy} variant="primary" onClick={() => show()}>
                {t("New Skill")}
              </Button>
            </div>
            <p>{t("Save a method privately. You decide when to run it or share a copy.")}</p>
            {book?.items.map((skill) => (
              <button key={skill.id} type="button" className="dm-work-item" onClick={() => show(skill)}>
                <strong>{skill.name}</strong>
                <span>v{skill.revision}</span>
              </button>
            ))}
            {!!book?.examples.length && (
              <>
                <h3>{t("From My Work")}</h3>
                {book.examples.map((example) => (
                  <section key={example.id}>
                    <strong>{example.title}</strong>
                    {example.count >= 2 && <span>{t("Used on {count} items", { count: example.count })}</span>}
                    <div className="dm-work-row">
                      <Button disabled={busy} onClick={() => void change(() => open(example.job))}>
                        {t("View Result")}
                      </Button>
                      <Button disabled={busy} onClick={() => show(undefined, example)}>
                        {t("Create Skill")}
                      </Button>
                      <Button
                        disabled={busy}
                        variant="ghost"
                        onClick={() =>
                          void change(async () => {
                            const result = await api.dismissExample({ id: example.id, bot, confirmed: true });
                            if (result.ok) setBook(result.data);
                            else setError(result.error.messageKey);
                          })
                        }
                      >
                        {t("Dismiss")}
                      </Button>
                    </div>
                  </section>
                ))}
              </>
            )}
          </>
        )}
        {screen === "edit" && (
          <>
            {fields.map((f) => (
              <label key={f.id} htmlFor={prefix + f.id}>
                {f.title}
                {f.id === "name" ? (
                  <input
                    id={prefix + f.id}
                    disabled={busy}
                    value={draft.name}
                    maxLength={f.limit}
                    onChange={(e) => setDraft({ ...draft, name: e.currentTarget.value })}
                  />
                ) : (
                  <textarea
                    id={prefix + f.id}
                    disabled={busy}
                    value={draft[f.id]}
                    maxLength={f.limit}
                    onChange={(e) => setDraft({ ...draft, [f.id]: e.currentTarget.value })}
                  />
                )}
              </label>
            ))}
            {draft.example && (
              <Button variant="ghost" onClick={() => setDraft({ ...draft, example: "" })}>
                {t("Remove Example")}
              </Button>
            )}
            <Button disabled={busy || !canSave} variant="primary" onClick={() => void change(save)}>
              {t("Save Skill")}
            </Button>
          </>
        )}
        {selected && (screen === "detail" || screen === "review") && (
          <>
            {screen === "review" && (
              <p>
                {t(
                  "Only these four fields go to city coordinators. Remove private details before sharing. The city must approve automation separately.",
                )}
              </p>
            )}
            <section>
              {fields.map((f) => (
                <div key={f.id}>
                  <strong>{f.title}</strong>
                  <p>{selected[f.id]}</p>
                </div>
              ))}
            </section>
          </>
        )}
        {screen === "detail" && selected && (
          <>
            <div className="dm-work-row">
              <span>v{selected.revision}</span>
              <Button disabled={busy || routine?.enabled} onClick={() => setScreen("edit")}>
                {t("Edit")}
              </Button>
              <Button disabled={busy || routine?.enabled} onClick={() => setScreen("review")}>
                {t("Share Copy")}
              </Button>
              <Button disabled={busy || routine?.enabled} variant="ghost" onClick={() => setScreen("remove")}>
                {t("Delete")}
              </Button>
            </div>
            <section>
              <label>
                {t("What should I check?")}
                <textarea maxLength={6000} value={subject} onChange={(e) => setSubject(e.currentTarget.value)} />
              </label>
              <Button disabled={!available || !subject.trim()} onClick={() => void change(execute)}>
                {t("Run Once")}
              </Button>
            </section>
            <section>
              <strong>{t("Personal Routine")}</strong>
              {!connected && <p>{t("Connect your assistant to run this method.")}</p>}
              <p>{t("Results go to your private chat. Runs use your assistant allowance.")}</p>
              <label>
                {t("When")}
                <select value={trigger} disabled={busy || routine?.enabled} onChange={(e) => setTrigger(e.currentTarget.value)}>
                  <option value="daily">{t("Every day")}</option>
                  <option value="arc/item">{t("New Archive item")}</option>
                  <option value="ev/event">{t("New event")}</option>
                  <option value="tape/take">{t("New recording")}</option>
                </select>
              </label>
              {trigger === "daily" && (
                <label>
                  {zone}
                  <input type="time" value={time} disabled={busy || routine?.enabled} onChange={(e) => setTime(e.currentTarget.value)} />
                </label>
              )}
              {routine?.enabled && <p>{t("Pause this routine before changing or sharing the method.")}</p>}
              <div className="dm-work-row">
                <Button disabled={!available || (trigger === "daily" && !time)} onClick={() => void change(() => schedule("preview"))}>
                  {t("Test Run")}
                </Button>
                <Button
                  disabled={routine?.enabled ? busy : !available || (trigger === "daily" && !time)}
                  onClick={() => void change(() => schedule(routine?.enabled ? "pause" : "enable"))}
                >
                  {routine?.enabled ? t("Pause") : t("Enable")}
                </Button>
                <LastRun item={routine} title={t("Latest Result")} onOpen={(job) => void change(() => open(job))} />
              </div>
            </section>
          </>
        )}
        {screen === "remove" && <p>{t("Delete this private method? Saved routines and shared copies will remain.")}</p>}
        {(screen === "review" || screen === "remove") && (
          <Button variant="primary" disabled={busy || routine?.enabled} onClick={() => void change(confirm)}>
            {screen === "review" ? t("Share Copy") : t("Delete Skill")}
          </Button>
        )}
      </div>
    </Sheet>
  );
}

function LastRun({ item, title, onOpen }: { item: DemosRoutineItem | undefined; title: string; onOpen: (job: string) => void }) {
  const job = item?.lastJob;
  return job ? (
    <Button variant="ghost" onClick={() => onOpen(job)}>
      {title}
    </Button>
  ) : null;
}
